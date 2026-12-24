using System.Security.Claims;
using System.Text.Encodings.Web;
using System.Text.Json.Nodes;
using Microsoft.AspNetCore.Authentication;
using Microsoft.AspNetCore.Authorization;
using Microsoft.AspNetCore.Builder;
using Microsoft.AspNetCore.Http;
using Microsoft.AspNetCore.Routing;
using Microsoft.Extensions.Configuration;
using Microsoft.Extensions.DependencyInjection;
using Microsoft.Extensions.DependencyInjection.Extensions;
using Microsoft.Extensions.Hosting;
using Microsoft.Extensions.Logging;
using Microsoft.Extensions.Options;

namespace Atrium;

/// <summary>
/// Atrium in an ASP.NET Core app:
/// <code>
/// builder.Services.AddAtrium(o =&gt; o.Manifest = new { atrium = 1, id = "shop", ... });
/// var app = builder.Build();
/// app.MapAtrium();                                                   // manifest, connect challenge, events
/// app.MapGet("/api/search", (string q, AtriumToken who) =&gt; ...).RequireAtrium("search@1");
/// </code>
/// </summary>
public static class AtriumServiceCollectionExtensions
{
    /// <summary>
    /// Adds <see cref="AtriumService"/> as a singleton, registration at start-up, and the "Atrium" authentication scheme.
    /// Settings come from configuration (environment variables included): ATRIUM_URL, ATRIUM_CONNECT_TOKEN and,
    /// optionally, ATRIUM_CLIENT_SECRET.
    /// </summary>
    public static IServiceCollection AddAtrium(this IServiceCollection services, Action<AtriumOptions> configure)
    {
        services.AddHttpClient(nameof(AtriumService));
        services.TryAddSingleton(TimeProvider.System);
        services.AddSingleton(sp =>
        {
            var options = new AtriumOptions();
            configure(options);
            var config = sp.GetService<IConfiguration>();
            options.Settings ??= config is null ? AtriumSettings.FromEnvironment() : AtriumSettings.From(name => config[name]);
            return new AtriumService(options, sp.GetRequiredService<IHttpClientFactory>().CreateClient(nameof(AtriumService)),
                sp.GetRequiredService<ILogger<AtriumService>>(), sp.GetRequiredService<TimeProvider>());
        });
        services.AddHostedService<AtriumRegistration>();
        services.AddAuthentication().AddScheme<AuthenticationSchemeOptions, AtriumAuthenticationHandler>(AtriumDefaults.Scheme, null);
        services.AddSingleton<IAuthorizationHandler, AtriumScopeHandler>();
        return services;
    }
}

/// <summary>Names used by the integration.</summary>
public static class AtriumDefaults
{
    /// <summary>The authentication scheme that accepts Atrium's bearer tokens.</summary>
    public const string Scheme = "Atrium";
    /// <summary>Claim type of each scope the token carries.</summary>
    public const string ScopeClaim = "scope";
    /// <summary>Claim type of the calling system.</summary>
    public const string CallerClaim = "atrium:caller";
}

/// <summary>Atrium's endpoints, and requiring Atrium's token on your own.</summary>
public static class AtriumEndpointExtensions
{
    private const int MaxBody = 1_000_000;

    /// <summary>
    /// Serves the manifest, answers Atrium's connect challenge, and receives events when <c>OnEvent</c> is set. Nothing is
    /// mapped while ATRIUM_URL is unset.
    /// </summary>
    public static IEndpointRouteBuilder MapAtrium(this IEndpointRouteBuilder endpoints)
    {
        var atrium = endpoints.ServiceProvider.GetRequiredService<AtriumService>();
        if (!atrium.Enabled) return endpoints;

        endpoints.MapMethods(AtriumProtocol.ManifestPath, ["GET", "HEAD"], (HttpContext ctx) =>
        {
            ctx.Response.Headers.CacheControl = "public, max-age=300";
            ctx.Response.Headers.XContentTypeOptions = "nosniff";
            return Results.Text(atrium.Manifest.ToJsonString(), "application/json; charset=utf-8");
        }).AllowAnonymous().ExcludeFromDescription();

        endpoints.MapPost(AtriumProtocol.ConfirmPath, async (HttpContext ctx) =>
        {
            JsonObject? challenge = null;
            try { challenge = await JsonNode.ParseAsync(ctx.Request.Body, cancellationToken: ctx.RequestAborted) as JsonObject; }
            catch (System.Text.Json.JsonException) { /* answered as a bad challenge */ }
            var (status, body) = atrium.Confirm(challenge);
            ctx.Response.Headers.CacheControl = "no-store";
            return Results.Json(body, statusCode: status);
        }).AllowAnonymous().ExcludeFromDescription();

        if (atrium.EventsPath is { } path)
        {
            endpoints.MapPost(path, async (HttpContext ctx) =>
            {
                using var buffer = new MemoryStream();
                await ctx.Request.Body.CopyToAsync(buffer, ctx.RequestAborted);
                if (buffer.Length > MaxBody) return Results.Json(new { error = "the body is too large" }, statusCode: 413);
                AtriumEvent e;
                try { e = await atrium.VerifyEventAsync(ctx.Request.Headers.Authorization, buffer.ToArray(), ctx.RequestAborted); }
                catch (AtriumTokenException x) { return Unauthorized(ctx, x.Message); }
                try { await atrium.Options.OnEvent!(e, ctx.RequestServices, ctx.RequestAborted); }
                catch (Exception x) when (x is not OperationCanceledException)
                {
                    ctx.RequestServices.GetRequiredService<ILogger<AtriumService>>()
                        .LogWarning(x, "[atrium] handling {Type} ({Id}) failed; Atrium will retry", e.Type, e.Id);
                    return Results.Json(new { error = "the event could not be handled; retry later" }, statusCode: 500);
                }
                return Results.Json(new { ok = true });
            }).AllowAnonymous().ExcludeFromDescription();
        }
        return endpoints;
    }

    /// <summary>
    /// Only Atrium's token for this system, with the capability's scope (or the scope given), may call the endpoint;
    /// anything else gets 401. A parameter of type <see cref="AtriumToken"/> receives the checked token.
    /// </summary>
    public static TBuilder RequireAtrium<TBuilder>(this TBuilder builder, string? capabilityOrScope = null)
        where TBuilder : IEndpointConventionBuilder =>
        builder.AddEndpointFilter(async (ctx, next) =>
        {
            var atrium = ctx.HttpContext.RequestServices.GetRequiredService<AtriumService>();
            try
            {
                var who = await atrium.AuthorizeAsync(ctx.HttpContext.Request.Headers.Authorization, capabilityOrScope, ctx.HttpContext.RequestAborted);
                ctx.HttpContext.Features.Set(who);
            }
            catch (AtriumTokenException x) { return Unauthorized(ctx.HttpContext, x.Message); }
            return await next(ctx);
        });

    /// <summary>
    /// For authorization policies (controllers, the MCP SDK): the "Atrium" scheme, and the capability's scope (or the scope
    /// given). <c>options.AddPolicy("search", p =&gt; p.RequireAtrium("search@1"))</c>.
    /// </summary>
    public static AuthorizationPolicyBuilder RequireAtrium(this AuthorizationPolicyBuilder policy, string? capabilityOrScope = null) =>
        policy.AddAuthenticationSchemes(AtriumDefaults.Scheme).RequireAuthenticatedUser()
            .AddRequirements(new AtriumScopeRequirement(capabilityOrScope));

    private static IResult Unauthorized(HttpContext ctx, string message)
    {
        ctx.Response.Headers.WWWAuthenticate = "Bearer error=\"invalid_token\"";
        return Results.Json(new { error = message }, statusCode: 401);
    }
}

/// <summary>Accepts Atrium's bearer tokens for this system: claims for the caller, each scope and the person's roles.</summary>
public sealed class AtriumAuthenticationHandler(
    IOptionsMonitor<AuthenticationSchemeOptions> options, ILoggerFactory logger, UrlEncoder encoder, AtriumService atrium)
    : AuthenticationHandler<AuthenticationSchemeOptions>(options, logger, encoder)
{
    /// <inheritdoc />
    protected override async Task<AuthenticateResult> HandleAuthenticateAsync()
    {
        string? header = Request.Headers.Authorization;
        if (!atrium.Enabled || header is null || !header.StartsWith("Bearer ", StringComparison.OrdinalIgnoreCase))
            return AuthenticateResult.NoResult();
        AtriumToken who;
        try { who = await atrium.AuthorizeAsync(header, null, Context.RequestAborted); }
        catch (AtriumTokenException x) { return AuthenticateResult.Fail(x.Message); }
        Context.Features.Set(who);
        var claims = new List<Claim>
        {
            new(ClaimTypes.NameIdentifier, who.Subject),
            new(AtriumDefaults.CallerClaim, who.Caller),
        };
        claims.AddRange(who.Scope.Split(' ', StringSplitOptions.RemoveEmptyEntries).Select(s => new Claim(AtriumDefaults.ScopeClaim, s)));
        if (who.Person is { } p)
        {
            if (p.Email is not null) claims.Add(new Claim(ClaimTypes.Email, p.Email));
            claims.AddRange(p.Roles.Select(r => new Claim(ClaimTypes.Role, r)));
        }
        var principal = new ClaimsPrincipal(new ClaimsIdentity(claims, AtriumDefaults.Scheme, ClaimTypes.NameIdentifier, ClaimTypes.Role));
        return AuthenticateResult.Success(new AuthenticationTicket(principal, AtriumDefaults.Scheme));
    }

    /// <inheritdoc />
    protected override Task HandleChallengeAsync(AuthenticationProperties properties)
    {
        Response.StatusCode = 401;
        Response.Headers.WWWAuthenticate = "Bearer error=\"invalid_token\"";
        return Task.CompletedTask;
    }
}

/// <summary>The token must carry the scope of a capability (or a scope).</summary>
public sealed record AtriumScopeRequirement(string? CapabilityOrScope) : IAuthorizationRequirement;

internal sealed class AtriumScopeHandler(AtriumService atrium) : AuthorizationHandler<AtriumScopeRequirement>
{
    protected override Task HandleRequirementAsync(AuthorizationHandlerContext context, AtriumScopeRequirement requirement)
    {
        var scope = atrium.ScopeOf(requirement.CapabilityOrScope);
        if (context.User.Identity?.AuthenticationType == AtriumDefaults.Scheme &&
            (scope is null || context.User.HasClaim(AtriumDefaults.ScopeClaim, scope)))
            context.Succeed(requirement);
        return Task.CompletedTask;
    }
}

/// <summary>Registers with Atrium once the app has started, so Atrium can reach it. Never stops the app.</summary>
internal sealed class AtriumRegistration(AtriumService atrium, IHostApplicationLifetime lifetime) : IHostedService
{
    public Task StartAsync(CancellationToken cancellationToken)
    {
        if (atrium.Enabled && atrium.Options.RegisterOnStart)
            lifetime.ApplicationStarted.Register(() => _ = atrium.RegisterAsync(lifetime.ApplicationStopping));
        return Task.CompletedTask;
    }

    public Task StopAsync(CancellationToken cancellationToken) => Task.CompletedTask;
}
