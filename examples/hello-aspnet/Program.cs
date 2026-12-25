// The smallest ASP.NET Core system that joins Atrium. Configure it with environment variables:
//
//   PUBLIC_URL=https://hello-aspnet.example.com   the URL people reach it at
//   ATRIUM_URL=https://atrium.example.com         turns the integration on
//   ATRIUM_CONNECT_TOKEN=atr_con_…                from Atrium; the only secret it needs
//
// It provides search@1, calls hello.greeting@1 (from examples/hello-system) and receives hello.greeted@1 events.
using System.Text.Json.Nodes;
using Atrium;

var builder = WebApplication.CreateBuilder(args);
var publicUrl = builder.Configuration["PUBLIC_URL"] ?? "http://localhost:5100";
JsonObject? lastEvent = null;

builder.Services.AddAtrium(o =>
{
    o.Manifest = new
    {
        atrium = 1,
        id = "hello-aspnet",
        name = "Hello from ASP.NET",
        version = "0.2.0",
        description = "An ASP.NET Core example system.",
        baseUrl = publicUrl,
        health = "/healthz",
        ui = new { nav = new[] { new { label = "Home", path = "/" } } },
        // ML-DSA-65 (quantum safe) is the default; RS256 as well only because CI runs Ubuntu's OpenSSL 3.0, which lacks it.
        tokenSigning = new[] { "ML-DSA-65", "RS256" },
        provides = new[] { new { capability = "search@1", href = "/api/atrium/search?q={q}" } },
        requires = new[] { new { capability = "hello.greeting@1", optional = true } },
        events = new { subscribes = new[] { "hello.greeted@1" } },
    };
    o.OnEvent = (e, _, _) =>
    {
        lastEvent = new JsonObject { ["type"] = e.Type, ["sender"] = e.Sender, ["data"] = e.Data?.DeepClone() };
        return Task.CompletedTask;
    };
});

var app = builder.Build();
var atrium = app.Services.GetRequiredService<AtriumService>();

app.MapAtrium();
app.MapGet("/healthz", () => Results.Ok(new { ok = true }));

// A page Atrium shows in its frame: only Atrium (and this system) may frame it.
app.MapGet("/", (HttpContext ctx) =>
{
    ctx.Response.Headers.ContentSecurityPolicy = $"frame-ancestors {atrium.FrameAncestors}";
    return Results.Content("<!doctype html><title>Hello from ASP.NET</title><h1>Hello from ASP.NET</h1>", "text/html");
});

// search@1: Atrium calls it on behalf of a person, with a token only Atrium can sign.
string[] names = ["Ada", "Grace", "Linus", "Barbara"];
app.MapGet("/api/atrium/search", (string? q, AtriumToken who) => new
{
    results = names.Where(n => n.Contains(q ?? "", StringComparison.OrdinalIgnoreCase))
        .Select(n => new { title = $"{n}, from ASP.NET", url = $"/?name={Uri.EscapeDataString(n)}", type = "person" }),
}).RequireAtrium("search@1");

// Calls another system's capability through Atrium: no URL or key of the other system is stored here.
app.MapGet("/api/greeting", async (string? name) =>
{
    using var res = await atrium.CallAsync("hello.greeting@1", new CapabilityCall { Params = new Dictionary<string, string?> { ["name"] = name ?? "ASP.NET" } });
    return Results.Content(await res.Content.ReadAsStringAsync(), "application/json", statusCode: (int)res.StatusCode);
});

app.MapGet("/api/last-event", () => lastEvent is null ? Results.NoContent() : Results.Ok(lastEvent));

app.Run();
