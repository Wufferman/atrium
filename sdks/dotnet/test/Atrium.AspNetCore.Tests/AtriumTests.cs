using System.Net;
using System.Net.Http.Headers;
using System.Net.Http.Json;
using System.Security.Cryptography;
using System.Text;
using System.Text.Json.Nodes;
using Microsoft.AspNetCore.Authorization;
using Microsoft.AspNetCore.Builder;
using Microsoft.AspNetCore.Http;
using Microsoft.AspNetCore.TestHost;
using Microsoft.Extensions.DependencyInjection;

namespace Atrium.Tests;

public class ProtocolTests
{
    // Computed by @atrium/contract (TypeScript): the two must agree byte for byte.
    private const string Token = "atr_con_0123456789abcdefghijklmnopqrstuvwxyzABCD";

    [Fact]
    public void MatchesTheTypeScriptContract()
    {
        var hash = AtriumProtocol.ConnectTokenHash(Token);
        Assert.Equal("9142bc9372e6acffb2da70bd8620594710735e034ed7c71c9ac3011cad8f4b59", hash);
        Assert.Equal("https://atrium.example.com/base", AtriumProtocol.NormalizeAtriumUrl(new Uri("https://Atrium.Example.com:443/Base/")));
        Assert.Equal("EofyrjcE8WySyHE8mXrVNlTqvPwVxso4HS8znjRBruY",
            AtriumProtocol.ConfirmProof(hash, new Uri("https://atrium.example.com/"), "shop", "abcdefghijklmnop1234"));
        Assert.Equal("atr_cs_0tarcAaKTMBzwq08jhMlVX6OCCNWRxozKgLPqOHocWI",
            AtriumProtocol.ClientSecretFromConnectToken(hash, new Uri("https://atrium.example.com")));
    }

    [Fact]
    public void ReadsSettings()
    {
        Assert.False(AtriumSettings.From(_ => null).Enabled);
        Assert.Throws<AtriumConfigurationException>(() => AtriumSettings.From(n => n == "ATRIUM_URL" ? "http://atrium.example.com" : null));
        Assert.True(AtriumSettings.From(n => n == "ATRIUM_URL" ? "http://atrium.localhost:4000" : null).Enabled);

        var s = AtriumSettings.From(n => n switch { "ATRIUM_URL" => "https://atrium.example.com", "ATRIUM_CONNECT_TOKEN" => Token, _ => null });
        Assert.Equal("atr_cs_0tarcAaKTMBzwq08jhMlVX6OCCNWRxozKgLPqOHocWI", s.ClientSecret);
        Assert.True(s.ClientSecretDerived);
        Assert.Equal("https://atrium.example.com/oidc", s.OidcIssuer);
        Assert.Equal("'self' https://atrium.example.com", s.FrameAncestors);

        var set = AtriumSettings.From(n => n switch { "ATRIUM_URL" => "https://atrium.example.com", "ATRIUM_CONNECT_TOKEN" => Token, "ATRIUM_CLIENT_SECRET" => "mine", _ => null });
        Assert.Equal("mine", set.ClientSecret);
        Assert.False(set.ClientSecretDerived);
    }

    [Fact]
    public void ExpandsHrefs()
    {
        var u = AtriumService.ExpandHref("https://host.example.com/archlens/", "/api/items/{id}?x=1",
            new Dictionary<string, string?> { ["id"] = "a b", ["q"] = "ü", ["skip"] = null });
        Assert.Equal("https://host.example.com/archlens/api/items/a%20b?x=1&q=%C3%BC", u.AbsoluteUri);
    }
}

public sealed class EndpointTests : IAsyncLifetime
{
    private const string AtriumUrl = "https://atrium.example.com";
    private const string Token = "atr_con_0123456789abcdefghijklmnopqrstuvwxyzABCD";
    private readonly RSA _rsa = RSA.Create(2048);
    private readonly RSA _other = RSA.Create(2048);
    private readonly List<AtriumEvent> _events = [];
    private WebApplication _app = null!;
    private HttpClient _http = null!;

    public async Task InitializeAsync()
    {
        var builder = WebApplication.CreateBuilder();
        builder.WebHost.UseTestServer();
        builder.Services.AddAtrium(o =>
        {
            o.Settings = AtriumSettings.From(n => n switch { "ATRIUM_URL" => AtriumUrl, "ATRIUM_CONNECT_TOKEN" => Token, _ => null });
            o.RegisterOnStart = false;
            o.Jwks = new JsonObject { ["keys"] = new JsonArray(Jwk(_rsa, "rsa-1")) };
            o.Manifest = new
            {
                atrium = 1,
                id = "shop",
                name = "Shop",
                version = "1.0.0",
                baseUrl = "https://shop.example.com",
                health = "/healthz",
                tokenSigning = new[] { "ML-DSA-65", "RS256" },
                provides = new[] { new { capability = "search@1", href = "/api/search?q={q}" } },
                events = new { subscribes = new[] { "fathom.cve.matched@1" } },
            };
            o.OnEvent = (e, _, _) =>
            {
                if (e.Subject == "fail") throw new InvalidOperationException("boom");
                _events.Add(e);
                return Task.CompletedTask;
            };
        });
        builder.Services.AddAuthorization(o => o.AddPolicy("search", p => p.RequireAtrium("search@1")));
        _app = builder.Build();
        _app.UseAuthentication();
        _app.UseAuthorization();
        _app.MapAtrium();
        _app.MapGet("/api/search", (string q, AtriumToken who) => new { q, caller = who.Caller, person = who.Person?.Email })
            .RequireAtrium("search@1");
        _app.MapGet("/api/policy", (HttpContext ctx) => new { roles = ctx.User.FindAll(System.Security.Claims.ClaimTypes.Role).Select(c => c.Value) })
            .RequireAuthorization("search");
        await _app.StartAsync();
        _http = _app.GetTestClient();
    }

    public async Task DisposeAsync() => await _app.DisposeAsync();

    private static JsonObject Jwk(RSA rsa, string kid)
    {
        var p = rsa.ExportParameters(false);
        return new JsonObject
        {
            ["kty"] = "RSA", ["alg"] = "RS256", ["use"] = "sig", ["kid"] = kid,
            ["n"] = AtriumProtocol.Base64Url(p.Modulus), ["e"] = AtriumProtocol.Base64Url(p.Exponent),
        };
    }

    private static string Jwt(RSA rsa, string typ, JsonObject claims, string kid = "rsa-1")
    {
        var header = new JsonObject { ["alg"] = "RS256", ["typ"] = typ, ["kid"] = kid };
        var now = DateTimeOffset.UtcNow.ToUnixTimeSeconds();
        claims["iss"] ??= AtriumUrl + "/oidc";
        claims["aud"] ??= "shop";
        claims["iat"] = now;
        claims["exp"] ??= now + 300;
        var signing = AtriumProtocol.Base64Url(Encoding.UTF8.GetBytes(header.ToJsonString())) + "." +
                      AtriumProtocol.Base64Url(Encoding.UTF8.GetBytes(claims.ToJsonString()));
        var sig = rsa.SignData(Encoding.ASCII.GetBytes(signing), HashAlgorithmName.SHA256, RSASignaturePadding.Pkcs1);
        return signing + "." + AtriumProtocol.Base64Url(sig);
    }

    private static JsonObject Capability(string scope = "search", JsonObject? extra = null)
    {
        var c = new JsonObject { ["sub"] = "kiosk", ["client_id"] = "kiosk", ["cap"] = "search@1", ["scope"] = scope };
        foreach (var (k, v) in extra ?? []) c[k] = v?.DeepClone();
        return c;
    }

    private async Task<HttpResponseMessage> Get(string path, string? token)
    {
        using var req = new HttpRequestMessage(HttpMethod.Get, path);
        if (token is not null) req.Headers.Authorization = new AuthenticationHeaderValue("Bearer", token);
        return await _http.SendAsync(req);
    }

    [Fact]
    public async Task ServesTheManifest()
    {
        var m = await _http.GetFromJsonAsync<JsonObject>("/.well-known/atrium.json");
        Assert.Equal("shop", m!["id"]!.GetValue<string>());
        // ML-DSA-65 is served only where this runtime can verify it.
        var signing = m["tokenSigning"]!.AsArray().Select(a => a!.GetValue<string>()).ToArray();
        Assert.Equal(AtriumAlgorithms.MlDsaSupported ? ["ML-DSA-65", "RS256"] : new[] { "RS256" }, signing);
    }

    [Fact]
    public async Task AnswersTheConnectChallenge()
    {
        var nonce = "n0nce-n0nce-n0nce-1234";
        var ok = await _http.PostAsJsonAsync("/.well-known/atrium-confirm", new { atrium = AtriumUrl + "/", system = "shop", nonce });
        Assert.Equal(HttpStatusCode.OK, ok.StatusCode);
        var proof = (await ok.Content.ReadFromJsonAsync<JsonObject>())!["proof"]!.GetValue<string>();
        Assert.Equal(AtriumProtocol.ConfirmProof(AtriumProtocol.ConnectTokenHash(Token), new Uri(AtriumUrl), "shop", nonce), proof);

        var other = await _http.PostAsJsonAsync("/.well-known/atrium-confirm", new { atrium = "https://evil.example.com", system = "shop", nonce });
        Assert.Equal(HttpStatusCode.Forbidden, other.StatusCode);
        var wrong = await _http.PostAsJsonAsync("/.well-known/atrium-confirm", new { atrium = AtriumUrl, system = "fathom", nonce });
        Assert.Equal(HttpStatusCode.BadRequest, wrong.StatusCode);
        var bad = await _http.PostAsync("/.well-known/atrium-confirm", new StringContent("not json"));
        Assert.Equal(HttpStatusCode.BadRequest, bad.StatusCode);
    }

    [Fact]
    public async Task RequiresAtriumsTokenWithTheCapabilitysScope()
    {
        Assert.Equal(HttpStatusCode.Unauthorized, (await Get("/api/search?q=x", null)).StatusCode);

        var ok = await Get("/api/search?q=x", Jwt(_rsa, "at+jwt", Capability()));
        Assert.Equal(HttpStatusCode.OK, ok.StatusCode);
        var body = (await ok.Content.ReadFromJsonAsync<JsonObject>())!;
        Assert.Equal("kiosk", body["caller"]!.GetValue<string>());

        // On behalf of a person: their e-mail and roles come along.
        var person = Capability(extra: new JsonObject { ["sub"] = "p1", ["act"] = new JsonObject { ["sub"] = "kiosk" }, ["email"] = "a@example.com", ["roles"] = new JsonArray("viewer") });
        Assert.Equal("a@example.com", (await (await Get("/api/search?q=x", Jwt(_rsa, "at+jwt", person))).Content.ReadFromJsonAsync<JsonObject>())!["person"]!.GetValue<string>());

        // Refused: another scope, another audience, another issuer, expired, another key, another type, tampered.
        var refused = new[]
        {
            Jwt(_rsa, "at+jwt", Capability("audit:read")),
            Jwt(_rsa, "at+jwt", Capability(extra: new JsonObject { ["aud"] = "fathom" })),
            Jwt(_rsa, "at+jwt", Capability(extra: new JsonObject { ["iss"] = "https://evil.example.com/oidc" })),
            Jwt(_rsa, "at+jwt", Capability(extra: new JsonObject { ["exp"] = DateTimeOffset.UtcNow.AddMinutes(-5).ToUnixTimeSeconds() })),
            Jwt(_other, "at+jwt", Capability()),
            Jwt(_rsa, "atrium-event+jwt", Capability()),
            Jwt(_rsa, "at+jwt", Capability())[..^4] + "AAAA",
            "not-a-jwt",
        };
        foreach (var token in refused)
        {
            var res = await Get("/api/search?q=x", token);
            Assert.Equal(HttpStatusCode.Unauthorized, res.StatusCode);
            Assert.Contains("invalid_token", res.Headers.WwwAuthenticate.ToString());
        }
    }

    [Fact]
    public async Task WorksAsAnAuthorizationPolicy()
    {
        Assert.Equal(HttpStatusCode.Unauthorized, (await Get("/api/policy", null)).StatusCode);
        var person = Capability(extra: new JsonObject { ["sub"] = "p1", ["act"] = new JsonObject { ["sub"] = "kiosk" }, ["roles"] = new JsonArray("viewer", "editor") });
        var ok = await Get("/api/policy", Jwt(_rsa, "at+jwt", person));
        Assert.Equal(HttpStatusCode.OK, ok.StatusCode);
        Assert.Equal(["viewer", "editor"], (await ok.Content.ReadFromJsonAsync<JsonObject>())!["roles"]!.AsArray().Select(r => r!.GetValue<string>()));
        Assert.Equal(HttpStatusCode.Forbidden, (await Get("/api/policy", Jwt(_rsa, "at+jwt", Capability("audit:read")))).StatusCode);
    }

    private HttpRequestMessage Event(string body, string? signedBody = null, string id = "e1", string type = "fathom.cve.matched@1")
    {
        var sha = AtriumProtocol.Base64Url(SHA256.HashData(Encoding.UTF8.GetBytes(signedBody ?? body)));
        var jwt = Jwt(_rsa, "atrium-event+jwt", new JsonObject { ["sub"] = "fathom", ["body_sha256"] = sha, ["event_id"] = id, ["event_type"] = type });
        var req = new HttpRequestMessage(HttpMethod.Post, "/api/atrium/events") { Content = new StringContent(body, Encoding.UTF8, "application/json") };
        req.Headers.Authorization = new AuthenticationHeaderValue("Bearer", jwt);
        return req;
    }

    [Fact]
    public async Task ReceivesSignedEventsOnly()
    {
        const string body = """{"specversion":"1.0","id":"e1","type":"fathom.cve.matched@1","source":"https://atrium.example.com/systems/fathom","time":"2026-12-24T00:00:00Z","datacontenttype":"application/json","data":{"cve":"CVE-2026-1"}}""";
        Assert.Equal(HttpStatusCode.OK, (await _http.SendAsync(Event(body))).StatusCode);
        var e = Assert.Single(_events);
        Assert.Equal("fathom", e.Sender);
        Assert.Equal("CVE-2026-1", e.Data!["cve"]!.GetValue<string>());

        // A changed body, an unsigned one, or one whose id does not match the signature is refused.
        Assert.Equal(HttpStatusCode.Unauthorized, (await _http.SendAsync(Event(body.Replace("CVE-2026-1", "CVE-2026-2"), body))).StatusCode);
        Assert.Equal(HttpStatusCode.Unauthorized, (await _http.PostAsync("/api/atrium/events", new StringContent(body))).StatusCode);
        Assert.Equal(HttpStatusCode.Unauthorized, (await _http.SendAsync(Event(body, id: "e2"))).StatusCode);
        Assert.Single(_events);

        // A handler that fails answers 500, so Atrium retries.
        var failing = body.Replace("\"time\"", "\"subject\":\"fail\",\"time\"");
        Assert.Equal(HttpStatusCode.InternalServerError, (await _http.SendAsync(Event(failing))).StatusCode);
    }
}

public class InertTests
{
    [Fact]
    public async Task DoesNothingWithoutAtriumUrl()
    {
        var builder = WebApplication.CreateBuilder();
        builder.WebHost.UseTestServer();
        builder.Services.AddAtrium(o =>
        {
            o.Settings = AtriumSettings.From(_ => null);
            o.Manifest = new { atrium = 1, id = "shop", name = "Shop", version = "1", baseUrl = "https://shop.example.com" };
        });
        await using var app = builder.Build();
        app.MapAtrium();
        app.MapGet("/api/search", () => "ok").RequireAtrium("search@1");
        await app.StartAsync();
        var http = app.GetTestClient();
        Assert.Equal(HttpStatusCode.NotFound, (await http.GetAsync("/.well-known/atrium.json")).StatusCode);
        Assert.Equal(HttpStatusCode.Unauthorized, (await http.GetAsync("/api/search")).StatusCode);
        var atrium = app.Services.GetRequiredService<AtriumService>();
        Assert.Null(await atrium.EmitAsync("shop.order.placed@1"));
        Assert.Equal("skipped", (await atrium.RegisterAsync()).Outcome);
    }
}
