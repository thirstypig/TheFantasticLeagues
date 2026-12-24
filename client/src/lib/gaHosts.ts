// client/src/lib/gaHosts.ts
// Google Analytics loads only on these hostnames. Anywhere else (localhost,
// Railway preview URLs, a LAN IP) it stays off, so dev runs never land in the
// real GA property. client/index.html carries a copy of this list for the
// first page view; ga.test.ts fails if the two ever differ.
export const GA_PRODUCTION_HOSTS: readonly string[] = [
  "thefantasticleagues.com",
  "www.thefantasticleagues.com",
  "app.thefantasticleagues.com",
];

export function isGaProductionHost(hostname: string): boolean {
  return GA_PRODUCTION_HOSTS.includes(hostname.toLowerCase());
}
