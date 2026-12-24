// client/src/lib/ga.ts
// Google Analytics 4 — one property for www and the app (G-5FS3SKCH55).
// index.html loads gtag.js and sends `config` (no automatic page view); this module
// reuses that setup and sends the redacted page views and identity calls.
import { redactUrl } from "./redactUrl";
import { isGaProductionHost } from "./gaHosts";

/** Same property as index.html and the www site, so one journey spans both domains. */
export const GA_MEASUREMENT_ID = "G-5FS3SKCH55";

declare global {
  interface Window {
    dataLayer: unknown[];
    gtag: (...args: unknown[]) => void;
  }
}

let initialized = false;

export function initGA() {
  if (initialized || typeof window === "undefined") return;
  // Only production hosts report; local dev and preview URLs never do.
  if (!isGaProductionHost(window.location.hostname)) return;
  initialized = true;

  // index.html already loaded gtag.js and configured the property: reuse it.
  // (Replacing window.gtag here is what broke tracking before 2026-12-24.)
  if (typeof window.gtag === "function") return;

  // Fallback if the inline snippet did not run: the same setup as index.html.
  const script = document.createElement("script");
  script.async = true;
  script.src = `https://www.googletagmanager.com/gtag/js?id=${GA_MEASUREMENT_ID}`;
  document.head.appendChild(script);

  window.dataLayer = window.dataLayer || [];
  // gtag.js only acts on `arguments` objects; a plain array (e.g. rest args) is
  // silently ignored, so every later call would be lost.
  window.gtag = function gtag() {
    // eslint-disable-next-line prefer-rest-params
    window.dataLayer.push(arguments);
  };
  window.gtag("js", new Date());
  window.gtag("config", GA_MEASUREMENT_ID, { send_page_view: false });
}

/** Config fields for a repeat `config`: no page view, redacted location. */
function quietConfig() {
  return { send_page_view: false, page_location: redactUrl(window.location.href) };
}

/** Identify the logged-in user. Call on login / session restore. */
export function identifyUser(user: {
  id: string;
  email: string;
  name?: string | null;
  isAdmin: boolean;
}) {
  if (!initialized) return;
  // A repeated `config` resets page_location to the raw URL and logs a page view
  // unless told otherwise: pass both, so invite tokens never reach GA.
  window.gtag("config", GA_MEASUREMENT_ID, { user_id: user.id, ...quietConfig() });
  window.gtag("set", "user_properties", { is_admin: user.isAdmin });
}

/** Reset identity on logout. */
export function resetUser() {
  if (!initialized) return;
  window.gtag("config", GA_MEASUREMENT_ID, { user_id: null, ...quietConfig() });
}

/** Track a custom event. */
export function track(event: string, properties?: Record<string, unknown>) {
  if (!initialized) return;
  window.gtag("event", event, properties);
}

/** Fire a page_view — call on every route change. */
export function trackPageview() {
  if (!initialized) return;
  // Later automatic events (scroll, engagement) take page_location from `set`,
  // so they carry the redacted address too, not the raw URL.
  window.gtag("set", { page_location: redactUrl(window.location.href) });
  window.gtag("event", "page_view", {
    page_path: redactUrl(window.location.pathname + window.location.search),
    page_location: redactUrl(window.location.href),
    page_title: document.title,
  });
}
