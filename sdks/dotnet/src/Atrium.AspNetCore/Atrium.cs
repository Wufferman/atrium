using System.Net.Http.Headers;
using System.Net.Http.Json;
using System.Reflection;
using System.Security.Cryptography;
using System.Text;
using System.Text.Json;
using System.Text.Json.Nodes;
using Microsoft.Extensions.Logging;

namespace Atrium;

/// <summary>What <c>AddAtrium</c> is configured with.</summary>
public sealed class AtriumOptions
{
    /// <summary>
    /// The system's manifest (docs/CONTRACT.md in the Atrium repository): an anonymous object, a record of your own (names
    /// are written camelCase) or a <see cref="JsonObject"/>.
    /// </summary>
    public object? Manifest { get; set; }
    /// <summary>Defaults to <see cref="AtriumSettings.FromEnvironment"/> (or the app's configuration).</summary>
    public AtriumSettings? Settings { get; set; }
    /// <summary>
    /// Handles an event the system subscribes to, after its signature is checked. Return once it is handled; throw to
    /// have Atrium retry. Deliveries can repeat: handle each <c>Id</c> once.
    /// </summary>
    public Func<AtriumEvent, IServiceProvider, CancellationToken, Task>? OnEvent { get; set; }
    /// <summary>Register with Atrium once the app has started (needs ATRIUM_CONNECT_TOKEN). Default true.</summary>
    public bool RegisterOnStart { get; set; } = true;
    /// <summary>For tests: Atrium's keys (a JWKS) instead of fetching them.</summary>
    public JsonObject? Jwks { get; set; }
}

/// <summary>
/// The whole integration, as a singleton. With ATRIUM_URL unset, <see cref="Enabled"/> is false and every part is
/// inert: Atrium's endpoints answer nothing, <see cref="EmitAsync"/> and <see cref="NotifyAsync"/> do nothing, and
/// <see cref="AuthorizeAsync"/> refuses, so the system behaves exactly as before.
/// </summary>
public sealed class AtriumService
{
    private readonly AtriumOptions _options;
    private readonly AtriumJwt _jwt;
    private readonly HttpClient _http;
    private readonly ILogger _log;
    private readonly TimeProvider _clock;
    private readonly Dictionary<string, (string Token, ProviderInfo Provider, DateTimeOffset Until)> _tokens = [];
    private bool _warned;

    /// <summary>Use <c>services.AddAtrium(...)</c>; this is for wiring by hand.</summary>
    public AtriumService(AtriumOptions options, HttpClient http, ILogger<AtriumService> log, TimeProvider? clock = null)
    {
        _options = options;
        _http = http;
        _log = log;
        _clock = clock ?? TimeProvider.System;
        Settings = options.Settings ?? AtriumSettings.FromEnvironment();
        Manifest = BuildManifest(options.Manifest ?? throw new AtriumConfigurationException("AddAtrium needs a Manifest"));
        Id = Manifest["id"]?.GetValue<string>() ?? throw new AtriumConfigurationException("the manifest needs an \"id\"");
        var baseUrl = Manifest["baseUrl"]?.GetValue<string>();
        if (!Uri.TryCreate(baseUrl, UriKind.Absolute, out var b))
            throw new AtriumConfigurationException(
                $"the manifest's \"baseUrl\" must be the URL people reach the system at, such as https://shop.example.com (it is \"{baseUrl}\")");
        BaseUrl = b;
        var signing = Manifest["tokenSigning"]?.AsArray().Select(x => x!.GetValue<string>()).ToArray();
        TokenSigning = signing ?? [AtriumAlgorithms.MlDsa65];
        _jwt = new AtriumJwt(Settings, new AtriumKeys(Settings, http, _clock) { Fixed = options.Jwks }, _clock);
        var subscribes = Manifest["events"]?["subscribes"]?.AsArray().Count > 0;
        EventsPath = options.OnEvent is not null && subscribes
            ? Local(Manifest["events"]?["endpoint"]?.GetValue<string>() ?? "/api/atrium/events")
            : null;
        if (options.OnEvent is not null && EventsPath is null)
            _log.LogWarning("[atrium] OnEvent is given, but the manifest subscribes to no events");
    }

    /// <summary>True when ATRIUM_URL is set.</summary>
    public bool Enabled => Settings.Enabled;
    /// <summary>The settings in use.</summary>
    public AtriumSettings Settings { get; }
    /// <summary>The manifest as served at /.well-known/atrium.json.</summary>
    public JsonObject Manifest { get; }
    /// <summary>The system's id.</summary>
    public string Id { get; }
    /// <summary>The system's base URL.</summary>
    public Uri BaseUrl { get; }
    /// <summary>The algorithms Atrium's tokens for this system may be signed with.</summary>
    public IReadOnlyList<string> TokenSigning { get; }
    /// <summary>The <c>frame-ancestors</c> sources for the system's pages: <c>'self'</c> and Atrium's origin.</summary>
    public string FrameAncestors => Settings.FrameAncestors;
    internal string? EventsPath { get; }
    internal AtriumOptions Options => _options;

    /// <summary>
    /// The manifest, with ML-DSA-65 left out of tokenSigning on a runtime that cannot verify it (when another algorithm
    /// is listed): otherwise Atrium would sign tokens the system refuses.
    /// </summary>
    private JsonObject BuildManifest(object manifest)
    {
        var node = manifest as JsonObject ?? JsonSerializer.SerializeToNode(manifest, Json)?.AsObject()
            ?? throw new AtriumConfigurationException("the manifest is empty");
        node = node.DeepClone().AsObject();
        var listed = node["tokenSigning"] is JsonArray;
        var signing = listed ? node["tokenSigning"]!.AsArray().Select(a => a!.GetValue<string>()).ToArray() : [AtriumAlgorithms.MlDsa65];
        // Only with the integration on: without ATRIUM_URL the system must start exactly as before.
        if (Settings.Enabled && signing.Contains(AtriumAlgorithms.MlDsa65) && !AtriumAlgorithms.MlDsaSupported)
        {
            var rest = signing.Where(a => a != AtriumAlgorithms.MlDsa65).ToArray();
            if (rest.Length == 0)
                throw new AtriumConfigurationException(
                    $"tokenSigning: ML-DSA-65{(listed ? "" : " (the default)")} needs .NET 10 from Microsoft on a platform that has it " +
                    "(OpenSSL 3.5 or later on Linux, such as the aspnet:10.0-alpine image): use one, or set tokenSigning = new[] { \"RS256\" } " +
                    "(not quantum safe) until you can");
            _log.LogWarning("[atrium] ML-DSA-65 is not available here (.NET 10 with OpenSSL 3.5 or later on Linux); tokenSigning is {Rest} until then",
                string.Join(", ", rest));
            node["tokenSigning"] = new JsonArray(rest.Select(r => (JsonNode)r!).ToArray());
        }
        return node;
    }

    internal static readonly JsonSerializerOptions Json = new(JsonSerializerDefaults.Web)
    {
        DefaultIgnoreCondition = System.Text.Json.Serialization.JsonIgnoreCondition.WhenWritingNull,
    };

    /// <summary>A path from the manifest, relative to the base URL: the system serves it from its own root.</summary>
    internal string Local(string href)
    {
        var basePath = BaseUrl.AbsolutePath.TrimEnd('/');
        var path = new Uri(new Uri(BaseUrl.ToString().TrimEnd('/') + "/"), href).AbsolutePath;
        return basePath.Length > 0 && path.StartsWith(basePath, StringComparison.Ordinal)
            ? (path[basePath.Length..] is { Length: > 0 } p ? p : "/")
            : path;
    }

    /// <summary>
    /// Checks a bearer token from Atrium for this system. Pass the Authorization header and the capability the endpoint
    /// provides (its scope comes from the manifest or the registry), a scope such as <c>mcp</c>, or nothing to accept
    /// any of this system's tokens. Throws <see cref="AtriumTokenException"/>: answer 401 then.
    /// </summary>
    public async Task<AtriumToken> AuthorizeAsync(string? authorization, string? capabilityOrScope = null, CancellationToken ct = default)
    {
        if (!Enabled) throw new AtriumTokenException("Atrium is not configured (ATRIUM_URL)");
        var token = authorization is { } h && h.StartsWith("Bearer ", StringComparison.OrdinalIgnoreCase) ? h[7..].Trim() : null;
        if (string.IsNullOrEmpty(token)) throw new AtriumTokenException("a bearer token from Atrium is required");
        var scope = ScopeOf(capabilityOrScope);
        var payload = await _jwt.VerifyAsync(token, Id, "at+jwt", Accepted, ct);
        var scopes = payload["scope"]?.GetValue<string>() ?? "";
        if (scope is not null && !scopes.Split(' ').Contains(scope))
            throw new AtriumTokenException($"the token's scope is \"{scopes}\", not \"{scope}\"");
        var act = payload["act"]?["sub"]?.GetValue<string>();
        return new AtriumToken
        {
            Subject = payload["sub"]?.GetValue<string>() ?? "",
            Caller = payload["client_id"]?.GetValue<string>() ?? "",
            Capability = payload["cap"]?.GetValue<string>() ?? "",
            Scope = scopes,
            Person = act is null ? null : new AtriumPerson(
                payload["sub"]?.GetValue<string>() ?? "",
                payload["email"]?.GetValue<string>(),
                payload["roles"]?.AsArray().Select(r => r!.GetValue<string>()).ToArray() ?? []),
        };
    }

    /// <summary>The scope for a capability (from the manifest's provides, then the registry), or the scope given.</summary>
    internal string? ScopeOf(string? capabilityOrScope)
    {
        if (capabilityOrScope is null || !capabilityOrScope.Contains('@')) return capabilityOrScope;
        var provided = Manifest["provides"]?.AsArray()
            .FirstOrDefault(p => p?["capability"]?.GetValue<string>() == capabilityOrScope);
        return provided?["scope"]?.GetValue<string>() ?? Registry.Scope(capabilityOrScope)
            ?? throw new InvalidOperationException(
                $"{capabilityOrScope} is not in the manifest's \"provides\" or the registry: give it a \"scope\" in the manifest");
    }

    private string[] Accepted => TokenSigning.Where(a => a != AtriumAlgorithms.MlDsa65 || AtriumAlgorithms.MlDsaSupported).ToArray();

    /// <summary>
    /// Verifies an event delivered to the events endpoint: the Authorization header must hold Atrium's signature for this
    /// system over the exact body received. <c>MapAtrium</c> does this for you when <c>OnEvent</c> is set.
    /// </summary>
    public async Task<AtriumEvent> VerifyEventAsync(string? authorization, byte[] body, CancellationToken ct = default)
    {
        if (!Enabled) throw new AtriumTokenException("Atrium is not configured (ATRIUM_URL)");
        var token = authorization is { } h && h.StartsWith("Bearer ", StringComparison.Ordinal) ? h[7..] : null;
        if (string.IsNullOrEmpty(token)) throw new AtriumTokenException("an Atrium event signature (Authorization: Bearer) is required");
        var payload = await _jwt.VerifyAsync(token, Id, "atrium-event+jwt", Accepted, ct);
        if (AtriumProtocol.Base64Url(SHA256.HashData(body)) != payload["body_sha256"]?.GetValue<string>())
            throw new AtriumTokenException("the body does not match the signature");
        JsonObject e;
        try { e = JsonNode.Parse(body)!.AsObject(); }
        catch (Exception x) when (x is JsonException or InvalidOperationException) { throw new AtriumTokenException("the event is not JSON"); }
        var id = e["id"]?.GetValue<string>();
        var type = e["type"]?.GetValue<string>();
        if (id is null || id != payload["event_id"]?.GetValue<string>() || type != payload["event_type"]?.GetValue<string>())
            throw new AtriumTokenException("the event does not match the signature");
        return new AtriumEvent
        {
            Id = id,
            Type = type!,
            Source = e["source"]?.GetValue<string>() ?? "",
            Sender = payload["sub"]?.GetValue<string>() ?? "",
            Subject = e["subject"]?.GetValue<string>(),
            Time = e["time"]?.GetValue<string>(),
            Data = e["data"]?.DeepClone(),
        };
    }

    /// <summary>The answer to Atrium's connect challenge: (status, JSON body).</summary>
    internal (int Status, object Body) Confirm(JsonObject? challenge)
    {
        if (!Enabled || Settings.ConnectToken is null) return (404, new { error = "this system is not connected to an Atrium" });
        var atrium = challenge?["atrium"] as JsonValue;
        var system = challenge?["system"] as JsonValue;
        var nonce = challenge?["nonce"] as JsonValue;
        if (atrium is null || system is null || nonce is null ||
            !atrium.TryGetValue<string>(out var a) || !system.TryGetValue<string>(out var s) || !nonce.TryGetValue<string>(out var n))
            return (400, new { error = "expected { atrium, system, nonce }" });
        if (n.Length is < 16 or > 200) return (400, new { error = "nonce must be 16 to 200 characters" });
        if (!Uri.TryCreate(a, UriKind.Absolute, out var au) ||
            AtriumProtocol.NormalizeAtriumUrl(au) != AtriumProtocol.NormalizeAtriumUrl(Settings.Url!))
            return (403, new { error = "this system belongs to another Atrium" });
        if (s != Id) return (400, new { error = $"this is \"{Id}\", not \"{s}\"" });
        return (200, new { proof = AtriumProtocol.ConfirmProof(AtriumProtocol.ConnectTokenHash(Settings.ConnectToken), au, s, n) });
    }

    // ---------------------------------------------------------------------------------------------------------------
    // Calling Atrium: registration, events, notifications and other systems' capabilities.

    /// <summary>Asks Atrium to read this system's manifest. Never throws: the outcome is logged and returned.</summary>
    public async Task<RegistrationResult> RegisterAsync(CancellationToken ct = default)
    {
        if (!Enabled || Settings.ConnectToken is null) return new RegistrationResult("skipped");
        if (Settings.ClientSecretDerived) _log.LogInformation("[atrium] the client secret follows from the connect token");
        try
        {
            using var req = new HttpRequestMessage(HttpMethod.Post, new Uri(Settings.Url!, "/api/register"))
            {
                Content = JsonContent.Create(new { url = Manifest["baseUrl"]!.GetValue<string>() }),
            };
            req.Headers.Authorization = new AuthenticationHeaderValue("Bearer", Settings.ConnectToken);
            using var cts = CancellationTokenSource.CreateLinkedTokenSource(ct);
            cts.CancelAfter(TimeSpan.FromSeconds(15));
            using var res = await _http.SendAsync(req, cts.Token);
            var body = await ReadJson(res, cts.Token);
            if (!res.IsSuccessStatusCode)
            {
                var error = $"registration of \"{Id}\" failed ({(int)res.StatusCode}): {body?["error"]?.GetValue<string>() ?? "no details"}";
                _log.LogWarning("[atrium] {Error}", error);
                return new RegistrationResult("failed", Error: error);
            }
            var status = body?["status"]?.GetValue<string>();
            var needsApproval = body?["needsApproval"]?.GetValue<bool>() ?? false;
            _log.LogInformation(needsApproval
                ? "[atrium] registered \"{Id}\"; an Atrium admin must approve it before it is used"
                : "[atrium] registered \"{Id}\" ({Status})", Id, status);
            return new RegistrationResult("registered", status, needsApproval);
        }
        catch (Exception e) when (e is HttpRequestException or TaskCanceledException or JsonException)
        {
            var error = $"could not reach Atrium at {Settings.Origin}: {e.Message}";
            _log.LogWarning("[atrium] {Error}", error);
            return new RegistrationResult("failed", Error: error);
        }
    }

    /// <summary>The active systems that provide a capability.</summary>
    public async Task<IReadOnlyList<ProviderInfo>> ProvidersAsync(string capability, CancellationToken ct = default)
    {
        using var req = new HttpRequestMessage(HttpMethod.Get,
            new Uri(Settings.Url!, $"/api/broker/providers?capability={Uri.EscapeDataString(capability)}"));
        req.Headers.Authorization = Basic();
        using var res = await _http.SendAsync(req, ct);
        await EnsureOk(res, ct);
        return (await res.Content.ReadFromJsonAsync<ProvidersBody>(Json, ct))!.Providers;
    }

    /// <summary>Calls a capability this system lists under <c>requires</c>: finds the provider, gets a token, sends the request.</summary>
    public async Task<HttpResponseMessage> CallAsync(string capability, CapabilityCall? call = null, CancellationToken ct = default)
    {
        call ??= new CapabilityCall();
        var (token, provider) = await TokenAsync(capability, call.Provider, call.OnBehalfOf, ct);
        var req = call.Request ?? new HttpRequestMessage(HttpMethod.Get, (Uri?)null);
        req.RequestUri = ExpandHref(provider.BaseUrl, provider.Href, call.Params ?? new Dictionary<string, string?>());
        req.Headers.Accept.Add(new MediaTypeWithQualityHeaderValue("application/json"));
        req.Headers.Authorization = new AuthenticationHeaderValue("Bearer", token);
        return await _http.SendAsync(req, ct);
    }

    /// <summary>A token for a capability (cached until shortly before it expires; never cached for a person).</summary>
    public async Task<(string Token, ProviderInfo Provider)> TokenAsync(
        string capability, string? provider = null, string? onBehalfOf = null, CancellationToken ct = default)
    {
        var key = $"{capability} {provider}";
        lock (_tokens)
            if (onBehalfOf is null && _tokens.TryGetValue(key, out var hit) && hit.Until > _clock.GetUtcNow())
                return (hit.Token, hit.Provider);
        var body = new JsonObject { ["capability"] = capability };
        if (provider is not null) body["provider"] = provider;
        if (onBehalfOf is not null)
        {
            body["grant_type"] = "urn:ietf:params:oauth:grant-type:token-exchange";
            body["subject_token"] = onBehalfOf;
        }
        using var req = new HttpRequestMessage(HttpMethod.Post, new Uri(Settings.Url!, "/api/broker/token")) { Content = JsonContent.Create(body) };
        req.Headers.Authorization = Basic();
        using var res = await _http.SendAsync(req, ct);
        await EnsureOk(res, ct);
        var t = (await res.Content.ReadFromJsonAsync<TokenBody>(Json, ct))!;
        if (onBehalfOf is null)
            lock (_tokens) _tokens[key] = (t.AccessToken, t.Provider, _clock.GetUtcNow().AddSeconds(t.ExpiresIn - 30));
        return (t.AccessToken, t.Provider);
    }

    /// <summary>Sends an event listed under events.emits. Never throws: a failure is logged and returns null.</summary>
    public Task<JsonObject?> EmitAsync(string type, object? data = null, string? subject = null, string? id = null, CancellationToken ct = default) =>
        Quietly($"send {type}", "/api/events", new { type, data, subject, id }, ct);

    /// <summary>Asks Atrium to notify people (notify@1, under requires). Never throws: a failure is logged and returns null.</summary>
    public Task<JsonObject?> NotifyAsync(AtriumNotification notification, CancellationToken ct = default) =>
        Quietly("send a notification", "/api/capabilities/notify", notification, ct);

    private async Task<JsonObject?> Quietly(string what, string path, object body, CancellationToken ct)
    {
        if (!Enabled) return null;
        if (Settings.ClientSecret is null)
        {
            if (!_warned) _log.LogWarning("[atrium] cannot {What}: set ATRIUM_CONNECT_TOKEN (or ATRIUM_CLIENT_SECRET)", what);
            _warned = true;
            return null;
        }
        try
        {
            using var req = new HttpRequestMessage(HttpMethod.Post, new Uri(Settings.Url!, path)) { Content = JsonContent.Create(body, options: Json) };
            req.Headers.Authorization = Basic();
            using var res = await _http.SendAsync(req, ct);
            await EnsureOk(res, ct);
            return await ReadJson(res, ct);
        }
        catch (Exception e) when (e is HttpRequestException or TaskCanceledException or JsonException)
        {
            _log.LogWarning("[atrium] could not {What}: {Message}", what, e.Message);
            return null;
        }
    }

    private AuthenticationHeaderValue Basic()
    {
        if (!Enabled || Settings.ClientSecret is null)
            throw new InvalidOperationException("Atrium capabilities need ATRIUM_URL and ATRIUM_CONNECT_TOKEN (or ATRIUM_CLIENT_SECRET)");
        var raw = $"{Uri.EscapeDataString(Id)}:{Uri.EscapeDataString(Settings.ClientSecret)}";
        return new AuthenticationHeaderValue("Basic", Convert.ToBase64String(Encoding.UTF8.GetBytes(raw)));
    }

    private static async Task EnsureOk(HttpResponseMessage res, CancellationToken ct)
    {
        if (res.IsSuccessStatusCode) return;
        var body = await ReadJson(res, ct);
        throw new HttpRequestException($"Atrium broker ({(int)res.StatusCode}): {body?["error"]?.GetValue<string>() ?? "no details"}", null, res.StatusCode);
    }

    private static async Task<JsonObject?> ReadJson(HttpResponseMessage res, CancellationToken ct)
    {
        try { return JsonNode.Parse(await res.Content.ReadAsStringAsync(ct)) as JsonObject; }
        catch (JsonException) { return null; }
    }

    /// <summary>Fills {placeholders} in a provider's href (percent-encoded); other parameters become the query.</summary>
    public static Uri ExpandHref(string baseUrl, string href, IReadOnlyDictionary<string, string?> parameters)
    {
        var used = new HashSet<string>();
        var path = System.Text.RegularExpressions.Regex.Replace(href, @"\{([a-zA-Z][a-zA-Z0-9_]*)\}", m =>
        {
            var name = m.Groups[1].Value;
            if (!parameters.TryGetValue(name, out var value) || value is null)
                throw new ArgumentException($"Missing value for {{{name}}} in {href}");
            used.Add(name);
            return Uri.EscapeDataString(value);
        });
        var b = new Uri(baseUrl);
        var url = new UriBuilder(b.GetLeftPart(UriPartial.Authority) + b.AbsolutePath.TrimEnd('/') + (path.StartsWith('/') ? path : "/" + path));
        var query = new StringBuilder(url.Query.TrimStart('?'));
        foreach (var (name, value) in parameters)
        {
            if (value is null || used.Contains(name)) continue;
            if (query.Length > 0) query.Append('&');
            query.Append(Uri.EscapeDataString(name)).Append('=').Append(Uri.EscapeDataString(value));
        }
        url.Query = query.ToString();
        return url.Uri;
    }

    private sealed record ProvidersBody(List<ProviderInfo> Providers);
    private sealed record TokenBody(
        [property: System.Text.Json.Serialization.JsonPropertyName("access_token")] string AccessToken,
        [property: System.Text.Json.Serialization.JsonPropertyName("expires_in")] int ExpiresIn,
        ProviderInfo Provider);
}

/// <summary>What registering with Atrium did: registered, skipped (not configured) or failed.</summary>
public sealed record RegistrationResult(string Outcome, string? Status = null, bool NeedsApproval = false, string? Error = null);

/// <summary>A system that provides a capability.</summary>
public sealed record ProviderInfo(string Id, string Name, string BaseUrl, string Href, string Scope);

/// <summary>How to call a capability.</summary>
public sealed record CapabilityCall
{
    /// <summary>Which provider to use when several provide the capability.</summary>
    public string? Provider { get; init; }
    /// <summary>Parameters: they fill {placeholders} in the provider's href; the rest become query parameters.</summary>
    public IReadOnlyDictionary<string, string?>? Params { get; init; }
    /// <summary>Call on behalf of a person: their Atrium access token from signing in (RFC 8693 token exchange).</summary>
    public string? OnBehalfOf { get; init; }
    /// <summary>The request to send (method, body); its URL and Authorization are set for you. Defaults to GET.</summary>
    public HttpRequestMessage? Request { get; init; }
}

/// <summary>A notification for Atrium to deliver (notify@1).</summary>
public sealed record AtriumNotification
{
    /// <summary>A short title.</summary>
    public required string Title { get; init; }
    /// <summary>info, low, medium, high or critical.</summary>
    public required string Severity { get; init; }
    /// <summary>More detail.</summary>
    public string? Body { get; init; }
    /// <summary>A path in this system, or a URL under its base URL.</summary>
    public string? Link { get; init; }
    /// <summary>Who to notify; leave out for the system's admins.</summary>
    public AtriumAudience? Audience { get; init; }
    /// <summary>Notifications with the same key within 24 hours are sent once.</summary>
    public string? DedupeKey { get; init; }
}

/// <summary>Who a notification is for: people with these roles in this system, or these people.</summary>
public sealed record AtriumAudience(IReadOnlyList<string>? Roles = null, IReadOnlyList<string>? Users = null);

/// <summary>The capability registry of @atrium/contract, embedded: each capability's scope.</summary>
internal static class Registry
{
    private static readonly Lazy<Dictionary<string, string>> Scopes = new(() =>
    {
        var asm = typeof(Registry).Assembly;
        var map = new Dictionary<string, string>();
        foreach (var name in asm.GetManifestResourceNames().Where(n => n.StartsWith("capabilities/", StringComparison.Ordinal)))
        {
            using var s = asm.GetManifestResourceStream(name)!;
            var cap = JsonNode.Parse(s)!;
            if (cap["scope"]?.GetValue<string>() is { } scope) map[name["capabilities/".Length..^".json".Length]] = scope;
        }
        return map;
    });

    public static string? Scope(string capability) => Scopes.Value.GetValueOrDefault(capability);
}
