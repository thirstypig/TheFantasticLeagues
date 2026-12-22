// Keeps secrets in URLs out of analytics.
//
// - An invite link lets anyone who has it join: a league (/join/<code>) or a
//   Football Squares board (/squares/join/<token>). The code never leaves the
//   browser in a page URL.
// - The part after "#" can hold sign-in tokens when someone returns from an email
//   link, and the app never uses it for routing, so it is always dropped.
//
// index.html repeats both rules inline for the first GA page view, which fires
// before this module loads: keep the two patterns the same.

const INVITE = /(\/(?:squares\/)?join\/)[^/?#]+/g;

/** A URL or path with invite tokens masked and the "#…" part removed; any other string as is. */
export function redactUrl(value: string): string {
  if (!/^(https?:\/\/|\/)/i.test(value)) return value;
  return value.split("#")[0].replace(INVITE, "$1:token");
}

/** The same, for every string in a flat bag of event properties. */
export function redactUrlProps<T extends Record<string, unknown> | undefined>(props: T): T {
  if (!props) return props;
  const out: Record<string, unknown> = {};
  for (const [k, v] of Object.entries(props)) out[k] = typeof v === "string" ? redactUrl(v) : v;
  return out as T;
}
