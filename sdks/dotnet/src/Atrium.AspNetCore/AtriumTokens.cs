using System.Security.Cryptography;
using System.Text;
using System.Text.Json;
using System.Net.Http.Json;
using System.Text.Json.Nodes;

namespace Atrium;

/// <summary>What a system learns from a valid Atrium token.</summary>
public sealed record AtriumToken
{
    /// <summary>The calling system, or the person when the call is on someone's behalf.</summary>
    public required string Subject { get; init; }
    /// <summary>The calling system.</summary>
    public required string Caller { get; init; }
    /// <summary>The capability the token is for (empty for MCP).</summary>
    public required string Capability { get; init; }
    /// <summary>The token's scopes, space-separated.</summary>
    public required string Scope { get; init; }
    /// <summary>Set when the call is on behalf of a person: their roles in this (the providing) system.</summary>
    public AtriumPerson? Person { get; init; }

    /// <summary>Minimal APIs: a parameter of this type receives the token that <c>RequireAtrium</c> checked.</summary>
    public static ValueTask<AtriumToken?> BindAsync(Microsoft.AspNetCore.Http.HttpContext context) =>
        ValueTask.FromResult(context.Features.Get<AtriumToken>());
}

/// <summary>The person a call is made for, with their roles in this system.</summary>
public sealed record AtriumPerson(string Id, string? Email, IReadOnlyList<string> Roles);

/// <summary>An event as Atrium delivers it: CloudEvents 1.0, structured JSON.</summary>
public sealed record AtriumEvent
{
    /// <summary>Unique per event: deliveries can repeat, so handle each id once.</summary>
    public required string Id { get; init; }
    /// <summary>Such as fathom.cve.matched@1.</summary>
    public required string Type { get; init; }
    /// <summary><c>&lt;ATRIUM_URL&gt;/systems/&lt;id&gt;</c> of the sending system.</summary>
    public required string Source { get; init; }
    /// <summary>The sending system's id.</summary>
    public required string Sender { get; init; }
    /// <summary>What the event is about, if the sender said.</summary>
    public string? Subject { get; init; }
    /// <summary>When it happened (RFC 3339).</summary>
    public string? Time { get; init; }
    /// <summary>The event's data.</summary>
    public JsonNode? Data { get; init; }
    /// <summary>The data as a type of your own.</summary>
    public T? DataAs<T>(JsonSerializerOptions? options = null) =>
        Data is null ? default : Data.Deserialize<T>(options ?? AtriumService.Json);
}

/// <summary>A token or event signature is missing or invalid: answer 401.</summary>
public sealed class AtriumTokenException(string message) : Exception(message);

/// <summary>The algorithms Atrium signs with for systems.</summary>
public static class AtriumAlgorithms
{
    /// <summary>ML-DSA-65 (FIPS 204): quantum safe.</summary>
    public const string MlDsa65 = "ML-DSA-65";
    /// <summary>RSA with SHA-256.</summary>
    public const string Rs256 = "RS256";

    /// <summary>
    /// True when this runtime can verify ML-DSA-65: .NET 10 or later, on a platform whose cryptography has it
    /// (OpenSSL 3.5 or later on Linux, a recent Windows).
    /// </summary>
    public static bool MlDsaSupported
    {
        get
        {
#if NET10_0_OR_GREATER
#pragma warning disable SYSLIB5006
            return MLDsa.IsSupported;
#pragma warning restore SYSLIB5006
#else
            return false;
#endif
        }
    }
}

/// <summary>Checks Atrium's JWTs: signature (Atrium's keys), issuer, audience, type, lifetime and scope.</summary>
internal sealed class AtriumJwt(AtriumSettings settings, AtriumKeys keys, TimeProvider clock)
{
    private static readonly TimeSpan Skew = TimeSpan.FromSeconds(30);

    public async Task<JsonObject> VerifyAsync(
        string token, string audience, string type, IReadOnlyCollection<string> algorithms, CancellationToken ct)
    {
        var issuer = settings.OidcIssuer ?? throw new AtriumTokenException("Atrium is not configured (ATRIUM_URL)");
        var parts = token.Split('.');
        if (parts.Length != 3) throw new AtriumTokenException("the token is not a JWT");
        JsonObject header, payload;
        byte[] signature;
        try
        {
            header = JsonNode.Parse(AtriumProtocol.FromBase64Url(parts[0]))!.AsObject();
            payload = JsonNode.Parse(AtriumProtocol.FromBase64Url(parts[1]))!.AsObject();
            signature = AtriumProtocol.FromBase64Url(parts[2]);
        }
        catch (Exception e) when (e is FormatException or JsonException or InvalidOperationException or NullReferenceException)
        {
            throw new AtriumTokenException("the token is not a JWT");
        }

        var alg = header["alg"]?.GetValue<string>() ?? "";
        if (!algorithms.Contains(alg))
            throw new AtriumTokenException($"the token is signed with {alg}; this system accepts {string.Join(", ", algorithms)}");
        var typ = header["typ"]?.GetValue<string>() ?? "";
        if (!string.Equals(typ, type, StringComparison.OrdinalIgnoreCase) &&
            !string.Equals(typ, "application/" + type, StringComparison.OrdinalIgnoreCase))
            throw new AtriumTokenException($"the token's type is \"{typ}\", not \"{type}\"");

        var key = await keys.FindAsync(alg, header["kid"]?.GetValue<string>(), ct)
            ?? throw new AtriumTokenException("the token's key is not one of Atrium's");
        if (!key.Verify(Encoding.ASCII.GetBytes(parts[0] + "." + parts[1]), signature))
            throw new AtriumTokenException("the token's signature is invalid");

        if (payload["iss"]?.GetValue<string>() != issuer)
            throw new AtriumTokenException($"the token is not from this Atrium ({issuer})");
        var aud = payload["aud"];
        var audiences = aud is JsonArray a ? a.Select(x => x?.GetValue<string>()) : [aud?.GetValue<string>()];
        if (!audiences.Contains(audience)) throw new AtriumTokenException($"the token is not for \"{audience}\"");
        var now = clock.GetUtcNow();
        if (payload["exp"] is not JsonValue exp || DateTimeOffset.FromUnixTimeSeconds(exp.GetValue<long>()) + Skew < now)
            throw new AtriumTokenException("the token has expired");
        if (payload["nbf"] is JsonValue nbf && DateTimeOffset.FromUnixTimeSeconds(nbf.GetValue<long>()) - Skew > now)
            throw new AtriumTokenException("the token is not valid yet");
        return payload;
    }
}

/// <summary>Atrium's public keys: its JWKS for systems, and, for RS256 from an older Atrium, the OIDC provider's.</summary>
internal sealed class AtriumKeys(AtriumSettings settings, HttpClient http, TimeProvider clock)
{
    private readonly SemaphoreSlim _lock = new(1, 1);
    private List<AtriumKey> _keys = [];
    private DateTimeOffset _fetched = DateTimeOffset.MinValue;

    /// <summary>For tests: fixed keys instead of fetching them.</summary>
    internal JsonObject? Fixed { get; init; }

    public async Task<AtriumKey?> FindAsync(string alg, string? kid, CancellationToken ct)
    {
        var hit = Pick(_keys, alg, kid);
        if (hit is not null) return hit;
        await _lock.WaitAsync(ct);
        try
        {
            hit = Pick(_keys, alg, kid);
            // An unknown key: fetch again, at most every 30 seconds (Atrium may have rotated its keys).
            if (hit is null && clock.GetUtcNow() - _fetched > TimeSpan.FromSeconds(30))
            {
                _keys = await LoadAsync(ct);
                _fetched = clock.GetUtcNow();
                hit = Pick(_keys, alg, kid);
            }
            return hit;
        }
        finally { _lock.Release(); }
    }

    private static AtriumKey? Pick(List<AtriumKey> keys, string alg, string? kid) =>
        keys.FirstOrDefault(k => k.Alg == alg && (kid is null || k.Kid == kid));

    private async Task<List<AtriumKey>> LoadAsync(CancellationToken ct)
    {
        if (Fixed is not null) return Parse(Fixed);
        var keys = new List<AtriumKey>();
        foreach (var path in new[] { AtriumProtocol.JwksPath, "/oidc/jwks" })
        {
            try
            {
                var json = await http.GetFromJsonAsync<JsonObject>(new Uri(settings.Url!, path), ct);
                if (json is not null) keys.AddRange(Parse(json));
            }
            catch (Exception e) when (e is HttpRequestException or JsonException or TaskCanceledException)
            {
                // The OIDC keys are only a fallback, for an Atrium older than atrium-jwks.json.
            }
            if (keys.Count > 0) break;
        }
        return keys;
    }

    internal static List<AtriumKey> Parse(JsonObject jwks)
    {
        var keys = new List<AtriumKey>();
        foreach (var node in jwks["keys"]?.AsArray() ?? [])
        {
            if (node is not JsonObject jwk) continue;
            var kty = jwk["kty"]?.GetValue<string>();
            var alg = jwk["alg"]?.GetValue<string>() ?? (kty == "RSA" ? AtriumAlgorithms.Rs256 : null);
            var kid = jwk["kid"]?.GetValue<string>();
            if (kty == "RSA" && alg == AtriumAlgorithms.Rs256)
            {
                var rsa = RSA.Create();
                rsa.ImportParameters(new RSAParameters
                {
                    Modulus = AtriumProtocol.FromBase64Url(jwk["n"]!.GetValue<string>()),
                    Exponent = AtriumProtocol.FromBase64Url(jwk["e"]!.GetValue<string>()),
                });
                keys.Add(new AtriumKey(alg, kid, (data, sig) =>
                    rsa.VerifyData(data, sig, HashAlgorithmName.SHA256, RSASignaturePadding.Pkcs1)));
            }
#if NET10_0_OR_GREATER
#pragma warning disable SYSLIB5006
            else if (kty == "AKP" && alg == AtriumAlgorithms.MlDsa65 && MLDsa.IsSupported)
            {
                var mldsa = MLDsa.ImportMLDsaPublicKey(MLDsaAlgorithm.MLDsa65, AtriumProtocol.FromBase64Url(jwk["pub"]!.GetValue<string>()));
                keys.Add(new AtriumKey(alg, kid, (data, sig) => mldsa.VerifyData(data, sig)));
            }
#pragma warning restore SYSLIB5006
#endif
        }
        return keys;
    }
}

internal sealed record AtriumKey(string Alg, string? Kid, Func<byte[], byte[], bool> Verify);
