using System.Net;
using System.Security.Cryptography;
using System.Text;

namespace Atrium;

/// <summary>
/// The standard settings: <c>ATRIUM_URL</c>, <c>ATRIUM_CONNECT_TOKEN</c> and, optionally, <c>ATRIUM_CLIENT_SECRET</c>.
/// Without <c>ATRIUM_URL</c>, <see cref="Enabled"/> is false and the integration does nothing.
/// </summary>
public sealed record AtriumSettings
{
    /// <summary>True when ATRIUM_URL is set.</summary>
    public bool Enabled { get; init; }
    /// <summary>Atrium's URL.</summary>
    public Uri? Url { get; init; }
    /// <summary>Atrium's origin, such as https://atrium.example.com.</summary>
    public string? Origin { get; init; }
    /// <summary>The connect token from Atrium. Never sent anywhere: it only answers Atrium's challenge.</summary>
    public string? ConnectToken { get; init; }
    /// <summary>The system's client secret: ATRIUM_CLIENT_SECRET, or else the one that follows from the connect token.</summary>
    public string? ClientSecret { get; init; }
    /// <summary>True when <see cref="ClientSecret"/> follows from the connect token.</summary>
    public bool ClientSecretDerived { get; init; }

    /// <summary>The OpenID Connect issuer for signing people in through Atrium: <c>&lt;ATRIUM_URL origin&gt;/oidc</c>.</summary>
    public string? OidcIssuer => Url is null ? null : new Uri(Url, "/oidc").ToString();

    /// <summary>The <c>frame-ancestors</c> sources for the system's pages: <c>'self'</c> and, when enabled, Atrium's origin.</summary>
    public string FrameAncestors => Origin is null ? "'self'" : $"'self' {Origin}";

    /// <summary>Reads the settings from environment variables.</summary>
    public static AtriumSettings FromEnvironment() =>
        From(name => Environment.GetEnvironmentVariable(name));

    /// <summary>
    /// Reads the settings through a lookup, such as <c>name =&gt; configuration[name]</c>. An invalid ATRIUM_URL throws, so
    /// a typo is found at start-up rather than as a silent "off".
    /// </summary>
    public static AtriumSettings From(Func<string, string?> get)
    {
        var raw = get("ATRIUM_URL")?.Trim();
        if (string.IsNullOrEmpty(raw)) return new AtriumSettings { Enabled = false };
        if (!Uri.TryCreate(raw, UriKind.Absolute, out var url) || (url.Scheme != "https" && url.Scheme != "http"))
            throw new AtriumConfigurationException($"ATRIUM_URL is not a URL: {raw}");
        if (url.Scheme != "https" && !IsLocal(url))
            throw new AtriumConfigurationException(
                "ATRIUM_URL must use https (http is accepted only for localhost and *.localhost)");
        var connectToken = Blank(get("ATRIUM_CONNECT_TOKEN"));
        var set = Blank(get("ATRIUM_CLIENT_SECRET"));
        var derived = set is null && connectToken is not null
            ? AtriumProtocol.ClientSecretFromConnectToken(AtriumProtocol.ConnectTokenHash(connectToken), url)
            : null;
        return new AtriumSettings
        {
            Enabled = true,
            Url = url,
            Origin = url.GetLeftPart(UriPartial.Authority),
            ConnectToken = connectToken,
            ClientSecret = set ?? derived,
            ClientSecretDerived = derived is not null,
        };
    }

    private static string? Blank(string? value) => string.IsNullOrWhiteSpace(value) ? null : value.Trim();

    /// <summary>localhost, *.localhost and loopback addresses: the only places plain http is accepted.</summary>
    internal static bool IsLocal(Uri url) =>
        url.Host == "localhost" || url.Host.EndsWith(".localhost", StringComparison.Ordinal) ||
        (IPAddress.TryParse(url.Host.Trim('[', ']'), out var ip) && IPAddress.IsLoopback(ip));
}

/// <summary>The settings are wrong; the message says which and how to fix it.</summary>
public sealed class AtriumConfigurationException(string message) : Exception(message);

/// <summary>
/// The connect protocol, the same as @atrium/contract's: how a system proves it holds the connect token, and the client
/// secret that follows from it.
/// </summary>
public static class AtriumProtocol
{
    /// <summary>Where the manifest is served, relative to the system's base URL.</summary>
    public const string ManifestPath = "/.well-known/atrium.json";
    /// <summary>Where a system answers Atrium's challenge (POST).</summary>
    public const string ConfirmPath = "/.well-known/atrium-confirm";
    /// <summary>Where Atrium publishes the keys it signs tokens and events for systems with.</summary>
    public const string JwksPath = "/.well-known/atrium-jwks.json";

    /// <summary>Origin and path, lower case, without a trailing /: how Atrium URLs compare.</summary>
    public static string NormalizeAtriumUrl(Uri url)
    {
        var origin = url.GetLeftPart(UriPartial.Authority);
        return (origin + url.AbsolutePath.TrimEnd('/')).ToLowerInvariant();
    }

    /// <summary>SHA-256 of a connect token, hex: what Atrium stores, and the key of the proof.</summary>
    public static string ConnectTokenHash(string token) =>
        Convert.ToHexString(SHA256.HashData(Encoding.UTF8.GetBytes(token))).ToLowerInvariant();

    /// <summary>
    /// The answer to a challenge: base64url HMAC-SHA256, keyed with the token's SHA-256 (hex), over
    /// <c>atrium-confirm/1</c>, the normalized Atrium URL, the system id and the nonce, one per line.
    /// </summary>
    public static string ConfirmProof(string tokenHash, Uri atrium, string system, string nonce) =>
        Base64Url(Hmac(tokenHash, string.Join('\n', "atrium-confirm/1", NormalizeAtriumUrl(atrium), system, nonce)));

    /// <summary>
    /// The client secret that follows from a connect token: <c>atr_cs_</c> + base64url HMAC-SHA256, keyed with the
    /// token's SHA-256 (hex), over <c>atrium-client-secret/1</c> and the normalized Atrium URL, one per line.
    /// </summary>
    public static string ClientSecretFromConnectToken(string tokenHash, Uri atrium) =>
        "atr_cs_" + Base64Url(Hmac(tokenHash, string.Join('\n', "atrium-client-secret/1", NormalizeAtriumUrl(atrium))));

    private static byte[] Hmac(string keyText, string message) =>
        HMACSHA256.HashData(Encoding.UTF8.GetBytes(keyText), Encoding.UTF8.GetBytes(message));

    internal static string Base64Url(ReadOnlySpan<byte> bytes) =>
        Convert.ToBase64String(bytes).TrimEnd('=').Replace('+', '-').Replace('/', '_');

    internal static byte[] FromBase64Url(string text)
    {
        var s = text.Replace('-', '+').Replace('_', '/');
        return Convert.FromBase64String(s.PadRight(s.Length + (4 - s.Length % 4) % 4, '='));
    }
}
