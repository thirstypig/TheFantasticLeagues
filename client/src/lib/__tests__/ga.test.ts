import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";
import { GA_PRODUCTION_HOSTS, isGaProductionHost } from "../gaHosts";

const indexHtml = readFileSync(resolve(__dirname, "../../../index.html"), "utf8");

describe("isGaProductionHost", () => {
  it("allows the three production hostnames", () => {
    expect(isGaProductionHost("thefantasticleagues.com")).toBe(true);
    expect(isGaProductionHost("www.thefantasticleagues.com")).toBe(true);
    expect(isGaProductionHost("app.thefantasticleagues.com")).toBe(true);
    expect(isGaProductionHost("APP.TheFantasticLeagues.com")).toBe(true);
  });

  it("refuses local dev, previews and look-alikes", () => {
    for (const host of [
      "localhost",
      "127.0.0.1",
      "192.168.1.20",
      "",
      "fbst-production.up.railway.app",
      "staging.thefantasticleagues.com",
      "thefantasticleagues.com.evil.example",
      "evilthefantasticleagues.com",
    ]) {
      expect(isGaProductionHost(host), host).toBe(false);
    }
  });
});

describe("index.html GA gate", () => {
  const block = /<script>\s*([\s\S]*?GA_PRODUCTION_HOSTS[\s\S]*?)<\/script>/.exec(indexHtml)![1];

  it("uses the same host list as gaHosts.ts", () => {
    const list = /var GA_PRODUCTION_HOSTS = (\[[^\]]*\]);/.exec(block)![1];
    expect(JSON.parse(list.replace(/'/g, '"'))).toEqual([...GA_PRODUCTION_HOSTS]);
  });

  it("has no gtag.js tag outside the gate", () => {
    expect(indexHtml).not.toMatch(/<script[^>]*src="https:\/\/www\.googletagmanager\.com/);
  });

  // Run the real inline script against a fake page and see whether GA loads.
  function runInlineScript(hostname: string) {
    const appended: { src: string }[] = [];
    const fakeWindow: Record<string, unknown> = {};
    const fakeDocument = {
      createElement: () => ({ async: false, src: "" }),
      head: { appendChild: (el: { src: string }) => appended.push(el) },
    };
    const fakeLocation = { hostname, pathname: "/", hash: "", href: `https://${hostname}/` };
    // eslint-disable-next-line @typescript-eslint/no-implied-eval
    new Function("window", "document", "location", `with (window) { ${block} }`)(
      fakeWindow,
      fakeDocument,
      fakeLocation,
    );
    return { appended, fakeWindow };
  }

  it("loads nothing on localhost", () => {
    const { appended, fakeWindow } = runInlineScript("localhost");
    expect(appended).toHaveLength(0);
    expect(fakeWindow.dataLayer).toBeUndefined();
  });

  it("loads gtag.js and sends config on the app's production host", () => {
    const { appended, fakeWindow } = runInlineScript("app.thefantasticleagues.com");
    expect(appended.map((s) => s.src)).toEqual(["https://www.googletagmanager.com/gtag/js?id=G-5FS3SKCH55"]);
    const commands = (fakeWindow.dataLayer as IArguments[]).map((a) => Array.from(a)[0]);
    expect(commands).toEqual(["js", "config"]);
    const config = Array.from((fakeWindow.dataLayer as IArguments[])[1]);
    expect(config[2]).toMatchObject({ send_page_view: false });
  });
});

describe("initGA and the tracking calls", () => {
  afterEach(() => {
    vi.resetModules();
    vi.doUnmock("../gaHosts");
    document.head.querySelectorAll('script[src*="googletagmanager"]').forEach((s) => s.remove());
    delete (window as Partial<Window>).gtag;
    delete (window as Partial<Window>).dataLayer;
  });

  const onProductionHost = () => vi.doMock("../gaHosts", () => ({ isGaProductionHost: () => true }));
  const commands = () => (window.dataLayer as IArguments[]).map((a) => Array.from(a));

  it("does nothing on localhost", async () => {
    expect(window.location.hostname).toBe("localhost");
    const ga = await import("../ga");
    ga.initGA();
    ga.trackPageview();
    expect(document.head.querySelector('script[src*="googletagmanager"]')).toBeNull();
    expect(window.dataLayer).toBeUndefined();
  });

  it("reuses index.html's gtag instead of replacing it or loading a second tag", async () => {
    onProductionHost();
    const inlineGtag = vi.fn();
    window.gtag = inlineGtag;
    const ga = await import("../ga");
    ga.initGA();
    expect(window.gtag).toBe(inlineGtag);
    expect(document.head.querySelector('script[src*="googletagmanager"]')).toBeNull();
    ga.trackPageview();
    expect(inlineGtag).toHaveBeenCalledWith("event", "page_view", expect.objectContaining({ page_path: "/" }));
  });

  it("fallback loads the shared property and pushes arguments objects gtag.js can read", async () => {
    onProductionHost();
    const ga = await import("../ga");
    expect(ga.GA_MEASUREMENT_ID).toBe("G-5FS3SKCH55");
    ga.initGA();
    expect(document.head.querySelector('script[src*="googletagmanager"]')?.getAttribute("src")).toBe(
      "https://www.googletagmanager.com/gtag/js?id=G-5FS3SKCH55",
    );
    ga.trackPageview();
    // The old shim pushed plain arrays, which gtag.js ignores: every call after load was lost.
    for (const entry of window.dataLayer) {
      expect(Array.isArray(entry)).toBe(false);
      expect(Object.prototype.toString.call(entry)).toBe("[object Arguments]");
    }
    expect(commands().map((c) => c[0])).toEqual(["js", "config", "set", "event"]);
    expect(commands()[1]).toEqual(["config", "G-5FS3SKCH55", { send_page_view: false }]);
  });

  it("never sends an invite token: page views, later events and identity calls all carry the redacted URL", async () => {
    onProductionHost();
    window.history.pushState({}, "", "/squares/join/SECRET123");
    try {
      const ga = await import("../ga");
      ga.initGA();
      ga.trackPageview();
      ga.identifyUser({ id: "u1", email: "a@b.c", isAdmin: false });
      ga.resetUser();
      expect(JSON.stringify(commands())).not.toContain("SECRET123");
      const set = commands().find((c) => c[0] === "set");
      expect(set?.[1]).toEqual({ page_location: expect.stringContaining("/squares/join/") });
      for (const c of commands().filter((c) => c[0] === "config").slice(1)) {
        expect(c[2]).toHaveProperty("page_location");
      }
    } finally {
      window.history.pushState({}, "", "/");
    }
  });

  it("identity calls never log an extra page view", async () => {
    onProductionHost();
    const ga = await import("../ga");
    ga.initGA();
    ga.identifyUser({ id: "u1", email: "a@b.c", isAdmin: false });
    ga.resetUser();
    const configs = commands().filter((c) => c[0] === "config");
    for (const c of configs) expect(c[2]).toMatchObject({ send_page_view: false });
  });
});

describe("index.html sends no automatic page view", () => {
  it("configures the property with send_page_view: false (GATracker sends redacted ones)", () => {
    expect(indexHtml).toMatch(/var gaConfig = \{ send_page_view: false,/);
  });
});
