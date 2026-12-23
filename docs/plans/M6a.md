# M6a: System logos and clearer roles

Status: **Done**

Added at the user's request during M6.

## Delivered

- **Logos:** `GET /api/systems/:id/logo` serves each active system's logo from Atrium's own origin: the manifest's
  `icon` (a path, or an https URL on the system's origin), else the best icon the start page links to (SVG, then
  apple-touch-icon, then any), else `favicon.ico`. Atrium fetches only from the system's own origin, at most 256 KB,
  image types only, with at most 3 same-origin redirects, and caches the result (also "no logo") for 6 hours or until
  the manifest changes. SVGs are served with a sandboxing CSP and `nosniff`. Without a logo, the coloured initial stays.
- **People:** the grid with one column per system, which became unreadable beyond two or three systems, is replaced by
  a searchable list (filter by system, or by people with no roles) showing each person's systems as small logos, and a
  panel for the selected person with their roles grouped by system as toggles, using the roles' labels.
- The demo has its own drawn logos for the sample systems and more sample people.

## Deviations

- An icon name (such as `hand`) is not a logo; those systems keep the initial. An icon library can come with M11.
