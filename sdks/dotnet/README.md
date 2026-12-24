# Atrium.AspNetCore

Integrate an ASP.NET Core system with [Atrium](https://github.com/wufferman/atrium), in a few lines. It does for .NET
what `createAtrium` in `@atrium/sdk` does for Node:

- serves the manifest at `/.well-known/atrium.json` and answers Atrium's connect challenge;
- registers with Atrium when the app starts;
- checks Atrium's tokens in your capability endpoints, and the signature on each event Atrium delivers (ML-DSA-65,
  which is quantum safe, or RS256);
- calls other systems' capabilities through Atrium, and sends events and notifications;
- does nothing at all while `ATRIUM_URL` is unset.

.NET 8 and .NET 10. No dependencies beyond ASP.NET Core.

## Install

```bash
dotnet add package Atrium.AspNetCore
```

Before it is on NuGet, download `Atrium.AspNetCore.<version>.nupkg` from a
[release](https://github.com/wufferman/atrium/releases) into a folder and add it as a source
(`dotnet nuget add source ./packages`).

## Use

```csharp
using Atrium;

var builder = WebApplication.CreateBuilder(args);
builder.Services.AddAtrium(o =>
{
    o.Manifest = new
    {
        atrium = 1,
        id = "shop",                                  // permanent: it prefixes your names
        name = "Shop",
        version = "1.4.0",
        baseUrl = builder.Configuration["PUBLIC_URL"], // where people reach the system
        health = "/healthz",
        ui = new { nav = new[] { new { label = "Orders", path = "/orders" } } },
        tokenSigning = new[] { "ML-DSA-65", "RS256" }, // quantum-safe where the runtime can verify it
        provides = new[] { new { capability = "search@1", href = "/api/search?q={q}" } },
        events = new { subscribes = new[] { "fathom.cve.matched@1" } },
    };
    o.OnEvent = async (e, services, ct) => { /* e.Type, e.Sender, e.DataAs<T>(); throw to have Atrium retry */ };
});

var app = builder.Build();
app.MapAtrium(); // the manifest, the connect challenge and, with OnEvent, the events endpoint

// Only Atrium's token for this system, with search@1's scope, gets through; anything else gets 401.
app.MapGet("/api/search", (string q, AtriumToken who) => Search(q, who.Person?.Roles))
   .RequireAtrium("search@1");

app.Run();
```

The manifest is the one in Atrium's [contract](https://github.com/wufferman/atrium/blob/main/docs/CONTRACT.md):
anonymous objects, records of your own (written camelCase) or a `JsonObject`.

Then give the system two settings, from Atrium's Connect tokens page:

```sh
ATRIUM_URL=https://atrium.example.com
ATRIUM_CONNECT_TOKEN=atr_con_…   # keep it like a password; it is never sent anywhere
```

The client secret, for sign-in, events, notifications and capabilities, follows from the connect token. Approve the
system in Atrium and press **Run the check** on its page.

### Pages inside Atrium

Let Atrium, and only Atrium, frame your pages:

```csharp
var atrium = app.Services.GetRequiredService<AtriumService>();
app.Use(async (ctx, next) =>
{
    ctx.Response.Headers.ContentSecurityPolicy = $"frame-ancestors {atrium.FrameAncestors}";
    await next();
});
```

### Controllers and authorization policies

`AddAtrium` also adds an authentication scheme, `Atrium`, for Atrium's bearer tokens. A person's roles in this system
become role claims, each scope a `scope` claim:

```csharp
builder.Services.AddAuthorization(o => o.AddPolicy("search", p => p.RequireAtrium("search@1")));

[Authorize(Policy = "search")]
public IActionResult Search(string q) => Ok(/* User.IsInRole("editor") ... */);
```

### MCP

With the official [MCP C# SDK](https://github.com/modelcontextprotocol/csharp-sdk), Atrium's gateway reaches your
tools with a token whose scope is `mcp`, on behalf of a person:

```csharp
builder.Services.AddMcpServer().WithHttpTransport().WithToolsFromAssembly();
builder.Services.AddAuthorization(o => o.AddPolicy("atrium-mcp", p => p.RequireAtrium("mcp")));
// ...
app.MapMcp("/mcp").RequireAuthorization("atrium-mcp");
```

List it in the manifest as `mcp = new { url = "/mcp" }`. Inside a tool, the person is the `ClaimsPrincipal` of the
request (their e-mail and their roles in this system).

### Calling other systems

List what the system uses under `requires`; Atrium says who provides it and gives a short-lived token:

```csharp
using var res = await atrium.CallAsync("inventory.sbom@1");
await atrium.EmitAsync("shop.order.placed@1", new { order = 42 }, subject: "42");   // never throws
await atrium.NotifyAsync(new AtriumNotification { Title = "Stock is low", Severity = "medium" });
```

### Signing people in through Atrium

Atrium is an OpenID Connect provider. With `Microsoft.AspNetCore.Authentication.OpenIdConnect`:

```csharp
var settings = AtriumSettings.From(name => builder.Configuration[name]);
builder.Services.AddAuthentication(o => { o.DefaultScheme = "Cookies"; o.DefaultChallengeScheme = "oidc"; })
    .AddCookie("Cookies")
    .AddOpenIdConnect("oidc", o =>
    {
        o.Authority = settings.OidcIssuer;    // <ATRIUM_URL>/oidc
        o.ClientId = "shop";                  // the system's id
        o.ClientSecret = settings.ClientSecret; // follows from the connect token
        o.ResponseType = "code";
        foreach (var s in new[] { "email", "profile", "roles" }) o.Scope.Add(s);
        o.TokenValidationParameters.RoleClaimType = "roles";
        o.CallbackPath = "/oidc/callback";    // in the manifest: auth = new { oidc = new { redirectUris = new[] { "/oidc/callback" } } }
    });
```

## Quantum safety

Atrium signs the tokens and events it sends the system with the first algorithm in `tokenSigning` it can sign with.
ML-DSA-65 (FIPS 204) needs .NET 10 from Microsoft and OpenSSL 3.5 or later on Linux, such as the
`mcr.microsoft.com/dotnet/aspnet:10.0-alpine` image (Windows: a recent Windows with ML-DSA). Where the runtime
cannot verify it, `AddAtrium` leaves ML-DSA-65 out of the manifest it serves, with a warning in the log, so Atrium
signs RS256 there; a manifest that lists ML-DSA-65 alone fails at start-up instead. `AtriumAlgorithms.MlDsaSupported`
says which applies. Linux distributions' own .NET builds may not have ML-DSA even with OpenSSL 3.5.

## Develop

```bash
dotnet test sdks/dotnet
```

[`examples/hello-aspnet`](../../examples/hello-aspnet) is a complete system; Atrium's server tests run it next to
the Node example and have them call each other through Atrium.
