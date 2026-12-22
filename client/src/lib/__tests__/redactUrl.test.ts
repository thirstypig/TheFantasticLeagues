import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";
import { redactUrl, redactUrlProps } from "../redactUrl";

describe("redactUrl", () => {
  it("masks a squares invite token in full URLs and in paths", () => {
    expect(redactUrl("https://app.thefantasticleagues.com/squares/join/djkhKbDyLHXc22G7mexoNA")).toBe(
      "https://app.thefantasticleagues.com/squares/join/:token",
    );
    expect(redactUrl("/squares/join/abc123?x=1")).toBe("/squares/join/:token?x=1");
  });

  it("masks a league invite code too", () => {
    expect(redactUrl("https://app.thefantasticleagues.com/join/OGBA-7XK2")).toBe(
      "https://app.thefantasticleagues.com/join/:token",
    );
    expect(redactUrl("/join/OGBA-7XK2")).toBe("/join/:token");
  });

  it("drops everything after # (sign-in tokens come back there)", () => {
    expect(redactUrl("https://app.example/squares/join/abc#access_token=secret&refresh_token=r")).toBe(
      "https://app.example/squares/join/:token",
    );
    expect(redactUrl("https://app.example/teams/DOY#access_token=secret")).toBe("https://app.example/teams/DOY");
  });

  it("leaves other URLs and non-URL strings alone", () => {
    expect(redactUrl("https://app.example/squares/12")).toBe("https://app.example/squares/12");
    expect(redactUrl("/squares/new?step=settings")).toBe("/squares/new?step=settings");
    expect(redactUrl("pick #3 of the draft")).toBe("pick #3 of the draft");
  });

  it("redactUrlProps rewrites every string and keeps the rest", () => {
    expect(redactUrlProps({ $current_url: "https://a.b/squares/join/t#x", n: 3, ok: true })).toEqual({
      $current_url: "https://a.b/squares/join/:token",
      n: 3,
      ok: true,
    });
    expect(redactUrlProps(undefined)).toBeUndefined();
  });

  it("index.html uses the same rules for the first GA page view", () => {
    const html = readFileSync(resolve(__dirname, "../../../index.html"), "utf8");
    const src = readFileSync(resolve(__dirname, "../redactUrl.ts"), "utf8");
    const pattern = /const INVITE = (\/.*\/g);/.exec(src)![1];
    expect(html).toContain(`.split('#')[0].replace(${pattern}, '$1:token')`);
    // Runs on any page with a "#" part (sign-in returns) and on any invite path.
    expect(html).toContain("if (location.hash || /\\/join\\//.test(location.pathname))");
  });
});

describe("PostHog before_send", () => {
  afterEach(() => {
    vi.unstubAllEnvs();
    vi.resetModules();
    vi.doUnmock("posthog-js");
  });

  it("is installed and scrubs properties, $set and $set_once", async () => {
    const init = vi.fn();
    vi.doMock("posthog-js", () => ({ default: { init } }));
    vi.stubEnv("VITE_POSTHOG_KEY", "phc_test");
    const { initPostHog } = await import("../posthog");
    initPostHog();
    await vi.waitFor(() => expect(init).toHaveBeenCalled());

    const beforeSend = init.mock.calls[0][1].before_send;
    const out = beforeSend({
      uuid: "u",
      event: "$pageleave",
      properties: { $current_url: "https://a.b/squares/join/tok#access_token=s", $pathname: "/squares/join/tok" },
      $set: { $current_url: "https://a.b/squares/join/tok" },
      $set_once: { $initial_current_url: "https://a.b/squares/join/tok", $initial_pathname: "/squares/join/tok" },
    });
    expect(out.properties).toEqual({ $current_url: "https://a.b/squares/join/:token", $pathname: "/squares/join/:token" });
    expect(out.$set).toEqual({ $current_url: "https://a.b/squares/join/:token" });
    expect(out.$set_once).toEqual({
      $initial_current_url: "https://a.b/squares/join/:token",
      $initial_pathname: "/squares/join/:token",
    });
    expect(beforeSend(null)).toBeNull();
  });
});
