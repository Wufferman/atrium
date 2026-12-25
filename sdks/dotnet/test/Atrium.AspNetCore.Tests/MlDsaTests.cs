using System.Net;
using System.Net.Http.Headers;
using System.Security.Cryptography;
using System.Text;
using System.Text.Json.Nodes;
using Microsoft.AspNetCore.Builder;
using Microsoft.AspNetCore.TestHost;

namespace Atrium.Tests;

/// <summary>
/// Quantum-safe tokens. Runs where the platform has ML-DSA (.NET 10 with OpenSSL 3.5 or later on Linux); elsewhere it
/// checks that a manifest asking for ML-DSA-65 alone is refused at start-up.
/// </summary>
public class MlDsaTests
{
    private const string AtriumUrl = "https://atrium.example.com";

    private static WebApplication App(JsonObject jwks)
    {
        var builder = WebApplication.CreateBuilder();
        builder.WebHost.UseTestServer();
        builder.Services.AddAtrium(o =>
        {
            o.Settings = AtriumSettings.From(n => n == "ATRIUM_URL" ? AtriumUrl : null);
            o.RegisterOnStart = false;
            o.Jwks = jwks;
            o.Manifest = new { atrium = 1, id = "shop", name = "Shop", version = "1", baseUrl = "https://shop.example.com", tokenSigning = new[] { "ML-DSA-65" } };
        });
        var app = builder.Build();
        app.MapGet("/api/search", () => "found").RequireAtrium("search@1");
        return app;
    }

    private static string Jwt(string alg, Func<byte[], byte[]> sign)
    {
        var now = DateTimeOffset.UtcNow.ToUnixTimeSeconds();
        var header = new JsonObject { ["alg"] = alg, ["typ"] = "at+jwt", ["kid"] = alg == "RS256" ? "rsa" : "pq" };
        var claims = new JsonObject { ["iss"] = AtriumUrl + "/oidc", ["aud"] = "shop", ["sub"] = "kiosk", ["client_id"] = "kiosk", ["cap"] = "search@1", ["scope"] = "search", ["exp"] = now + 300 };
        var input = AtriumProtocol.Base64Url(Encoding.UTF8.GetBytes(header.ToJsonString())) + "." + AtriumProtocol.Base64Url(Encoding.UTF8.GetBytes(claims.ToJsonString()));
        return input + "." + AtriumProtocol.Base64Url(sign(Encoding.ASCII.GetBytes(input)));
    }

    [Fact]
    public async Task AcceptsMlDsa65AndRefusesRs256WhenTheManifestSaysSo()
    {
        // ATRIUM_EXPECT_MLDSA=1 makes sure this run really checks ML-DSA rather than the fallback.
        if (Environment.GetEnvironmentVariable("ATRIUM_EXPECT_MLDSA") == "1")
            Assert.True(AtriumAlgorithms.MlDsaSupported, "ML-DSA is not available: .NET 10 and OpenSSL 3.5 or later are needed");
        if (!AtriumAlgorithms.MlDsaSupported)
        {
            Assert.Throws<AtriumConfigurationException>(() => App(new JsonObject { ["keys"] = new JsonArray() }).Services.GetService(typeof(AtriumService)));
            return;
        }
        using var pq = MLDsa.GenerateKey(MLDsaAlgorithm.MLDsa65);
        using var rsa = RSA.Create(2048);
        var p = rsa.ExportParameters(false);
        var jwks = new JsonObject
        {
            ["keys"] = new JsonArray(
                new JsonObject { ["kty"] = "AKP", ["alg"] = "ML-DSA-65", ["kid"] = "pq", ["pub"] = AtriumProtocol.Base64Url(pq.ExportMLDsaPublicKey()) },
                new JsonObject { ["kty"] = "RSA", ["alg"] = "RS256", ["kid"] = "rsa", ["n"] = AtriumProtocol.Base64Url(p.Modulus), ["e"] = AtriumProtocol.Base64Url(p.Exponent) }),
        };
        await using var app = App(jwks);
        await app.StartAsync();
        var http = app.GetTestClient();

        async Task<HttpStatusCode> Call(string token)
        {
            using var req = new HttpRequestMessage(HttpMethod.Get, "/api/search");
            req.Headers.Authorization = new AuthenticationHeaderValue("Bearer", token);
            return (await http.SendAsync(req)).StatusCode;
        }

        Assert.Equal(HttpStatusCode.OK, await Call(Jwt("ML-DSA-65", d => pq.SignData(d))));
        Assert.Equal(HttpStatusCode.Unauthorized, await Call(Jwt("ML-DSA-65", d => { var s = pq.SignData(d); s[10] ^= 1; return s; })));
        // The manifest lists ML-DSA-65 alone, so an RS256 token is refused even with a valid signature.
        Assert.Equal(HttpStatusCode.Unauthorized, await Call(Jwt("RS256", d => rsa.SignData(d, HashAlgorithmName.SHA256, RSASignaturePadding.Pkcs1))));
    }

    [Fact]
    public void DefaultsToMlDsa65()
    {
        AtriumService Make(string? url) => new(new AtriumOptions
        {
            Settings = AtriumSettings.From(n => n == "ATRIUM_URL" ? url : null),
            Manifest = new { atrium = 1, id = "shop", name = "Shop", version = "1", baseUrl = "https://shop.example.com" },
        }, new HttpClient(), Microsoft.Extensions.Logging.Abstractions.NullLogger<AtriumService>.Instance);

        // Without ATRIUM_URL the system starts whatever its runtime.
        Assert.False(Make(null).Enabled);
        if (AtriumAlgorithms.MlDsaSupported)
            Assert.Equal(["ML-DSA-65"], Make(AtriumUrl).TokenSigning);
        else
            Assert.Contains("(the default)", Assert.Throws<AtriumConfigurationException>(() => Make(AtriumUrl)).Message);
    }
}
