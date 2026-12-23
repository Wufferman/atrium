import { useEffect, useState } from "react";
import { api } from "./api.js";

export interface Branding {
  name: string;
  accent: string;
  sidebar: string;
  loginMessage: string;
  logo: string | null;
}

export const DEFAULT_BRANDING: Branding = {
  name: "Atrium",
  accent: "#3b5bdb",
  sidebar: "#141a2a",
  loginMessage: "",
  logo: null,
};

/** Relative luminance (WCAG) of #rrggbb. */
function luminance(hex: string): number {
  const [r, g, b] = [1, 3, 5].map((i) => {
    const c = parseInt(hex.slice(i, i + 2), 16) / 255;
    return c <= 0.03928 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4;
  });
  return 0.2126 * r! + 0.7152 * g! + 0.0722 * b!;
}
const isLight = (hex: string) => luminance(hex) > 0.4;

/** The CSS variables a branding sets; text colours follow from how light each background is. */
export function brandingVars(b: Branding): Record<string, string> {
  const lightSidebar = isLight(b.sidebar);
  return {
    "--accent": b.accent,
    "--accent-soft": `color-mix(in srgb, ${b.accent} 9%, white)`,
    "--accent-text": isLight(b.accent) ? "#1b1f27" : "#ffffff",
    "--sidebar": b.sidebar,
    "--sidebar-strong": lightSidebar ? "#11151f" : "#ffffff",
    "--sidebar-text": lightSidebar ? "#3a4252" : "#c5cbe0",
    "--sidebar-faint": lightSidebar ? "#7a8396" : "#6f7894",
  };
}

let current = DEFAULT_BRANDING;
const listeners = new Set<(b: Branding) => void>();

export function setBranding(b: Branding) {
  current = b;
  for (const [k, v] of Object.entries(brandingVars(b))) document.documentElement.style.setProperty(k, v);
  document.title = b.name;
  const icon = document.querySelector<HTMLLinkElement>('link[rel="icon"]');
  if (icon && b.logo) {
    icon.href = b.logo;
    icon.removeAttribute("type");
  }
  listeners.forEach((l) => l(b));
}

export async function loadBranding() {
  setBranding(await api.get<Branding>("/api/branding").catch(() => DEFAULT_BRANDING));
}

export function useBranding(): Branding {
  const [b, setB] = useState(current);
  useEffect(() => {
    listeners.add(setB);
    return () => void listeners.delete(setB);
  }, []);
  return b;
}

/** The organisation's mark: its logo, or Atrium's house in the accent colour. */
export function BrandMark({ branding }: { branding?: Branding }) {
  const b = branding ?? current;
  if (b.logo) return <img className="brand-logo" src={b.logo} alt="" />;
  return (
    <svg className="brand-mark" viewBox="0 0 32 32" aria-hidden>
      <rect width="32" height="32" rx="8" fill={b.accent} />
      <path d="M8 24V13l8-6 8 6v11h-5v-7h-6v7z" fill={isLight(b.accent) ? "#1b1f27" : "#fff"} />
    </svg>
  );
}

export function Brand() {
  const b = useBranding();
  return (
    <div className="brand">
      <BrandMark branding={b} /> {b.name}
    </div>
  );
}
