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
  });
});

describe("initGA", () => {
  afterEach(() => {
    vi.unstubAllEnvs();
    vi.resetModules();
    vi.doUnmock("../gaHosts");
    document.head.querySelectorAll('script[src*="googletagmanager"]').forEach((s) => s.remove());
  });

  it("does nothing on localhost even with a measurement ID set", async () => {
    vi.stubEnv("VITE_GA_MEASUREMENT_ID", "G-TEST000000");
    expect(window.location.hostname).toBe("localhost");
    const { initGA } = await import("../ga");
    initGA();
    expect(document.head.querySelector('script[src*="googletagmanager"]')).toBeNull();
  });

  it("loads gtag.js when the host is a production host", async () => {
    vi.stubEnv("VITE_GA_MEASUREMENT_ID", "G-TEST000000");
    vi.doMock("../gaHosts", () => ({ isGaProductionHost: () => true }));
    const { initGA } = await import("../ga");
    initGA();
    expect(document.head.querySelector('script[src*="googletagmanager"]')?.getAttribute("src")).toBe(
      "https://www.googletagmanager.com/gtag/js?id=G-TEST000000",
    );
  });
});
