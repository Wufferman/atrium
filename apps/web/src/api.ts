/** The one way the UI talks to Atrium. In the demo build, requests go to an in-browser backend instead. */
export class ApiError extends Error {
  constructor(
    public status: number,
    message: string,
    public data: Record<string, unknown> = {},
  ) {
    super(message);
  }
}

let csrf = "";
export const setCsrf = (token: string | undefined) => {
  csrf = token ?? "";
};

type Handler = (method: string, path: string, body?: unknown) => Promise<{ status: number; body: unknown }>;
let demo: Handler | undefined;

export const isDemo = import.meta.env.VITE_DEMO === true;

/** Where a system's logo is served: by Atrium, or in the demo by static files. */
export const logoUrl = (id: string) =>
  isDemo
    ? `${import.meta.env.BASE_URL}demo-systems/logos/${encodeURIComponent(id)}.svg`
    : `/api/systems/${encodeURIComponent(id)}/logo`;

async function send<T>(method: string, path: string, body?: unknown): Promise<T> {
  if (isDemo) {
    demo ??= (await import("./demo/backend.js")).handle;
    const r = await demo(method, path, body);
    if (r.status >= 400)
      throw new ApiError(r.status, (r.body as { error?: string }).error ?? "Request failed");
    return r.body as T;
  }
  const res = await fetch(path, {
    method,
    credentials: "same-origin",
    headers: {
      ...(body !== undefined ? { "content-type": "application/json" } : {}),
      ...(method !== "GET" ? { "x-csrf-token": csrf } : {}),
    },
    body: body !== undefined ? JSON.stringify(body) : undefined,
  });
  const json = (await res.json().catch(() => ({}))) as { error?: string };
  if (!res.ok) throw new ApiError(res.status, json.error ?? `Request failed (${res.status})`, json);
  return json as T;
}

export const api = {
  get: <T>(path: string) => send<T>("GET", path),
  post: <T>(path: string, body: unknown = {}) => send<T>("POST", path, body),
  put: <T>(path: string, body: unknown) => send<T>("PUT", path, body),
  del: <T>(path: string) => send<T>("DELETE", path),
};
