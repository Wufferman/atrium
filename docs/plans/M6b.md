# M6b: White label

Status: **Done**

Added at the user's request during M6.

## Delivered

- Administrators set, on the new **Branding** page: the name (up to 40 characters), accent colour, sidebar colour,
  a message for the sign-in page, and a logo (PNG, SVG, JPEG or WebP, at most 256 KB). A live preview shows a sidebar,
  a button, a badge and a link before saving; "Back to Atrium's own" restores the defaults.
- The name and logo appear in the sidebar, on the sign-in page and in the browser tab. The server writes the name and
  logo into `index.html` itself, so the tab is right before any script runs.
- Colours are CSS variables. Text colours follow from how light each background is (WCAG luminance), so a light
  sidebar or a light accent stays readable without more settings.
- `GET /api/branding` needs no sign-in (the sign-in page uses it); systems may read it to match the shell
  (CONTRACT.md). The logo is served from Atrium with a sandboxing CSP.
- Stored in a new `settings` table (migration `005-settings`) and audited (`branding.update`, `branding.logo`).
- The demo keeps branding in its own state. The demo's Fathom and archlens now frame those projects' own public demos
  (GitHub Pages, hash routes) instead of stand-in pages, and their sidebar pages point at real routes.

## Deviations

- No settings by environment variable yet: branding is set in the UI. M8 (deployment) can add `ATRIUM_BRAND_*`
  defaults if deployments need them.
- Fonts and dark mode are not configurable; M11 can revisit.
