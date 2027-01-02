import { afterEach, describe, expect, it, vi } from "vitest";
import { createGmailDraft } from "../src/gmail/drafts";
import worker from "../src/index";
import { isSafeRedirectTarget } from "../src/tracking";
import { PAGE_ID, fakeEnv, json } from "./helpers";

describe("isSafeRedirectTarget", () => {
  it("allows http and https", () => {
    expect(isSafeRedirectTarget("https://example.com/apply")).toBe(true);
    expect(isSafeRedirectTarget("http://example.com")).toBe(true);
  });

  it("rejects dangerous schemes", () => {
    expect(isSafeRedirectTarget("javascript:alert(1)")).toBe(false);
    expect(isSafeRedirectTarget("data:text/html,hi")).toBe(false);
    expect(isSafeRedirectTarget("file:///etc/passwd")).toBe(false);
  });

  it("rejects malformed URLs", () => {
    expect(isSafeRedirectTarget("not a url")).toBe(false);
    expect(isSafeRedirectTarget("")).toBe(false);
  });
});

describe("public tracking routes", () => {
  afterEach(() => vi.unstubAllGlobals());

  const LINK = "https://ada.dev/work?a=1&b=2";

  /** Stage a tracked draft and pull the pixel and link URLs out of its HTML. */
  async function trackedUrls() {
    let raw = "";
    vi.stubGlobal("fetch", async (url: string, init: any) => {
      if (url.includes("/drafts")) raw = JSON.parse(init.body).message.raw;
      return json({ access_token: "x" });
    });
    await createGmailDraft(
      fakeEnv().env,
      { subject: "Hi", body: `My work: ${LINK}` },
      { pageId: PAGE_ID, baseUrl: "https://w.dev", secret: "s3cret" },
    );
    const html = Buffer.from(raw, "base64url").toString().replace(/&amp;/g, "&");
    return { pixel: html.match(/<img src="([^"]+)"/)![1], link: html.match(/<a href="([^"]+)"/)![1] };
  }

  /** Visit a URL; `writes` counts everything stored in KV or sent to Notion. */
  async function visit(url: string, tracking: "true" | "false") {
    const { env, kv } = fakeEnv({ TRACK_EMAIL_OPENS: tracking });
    const before = kv.data.size;
    let notion = 0;
    vi.stubGlobal("fetch", async () => {
      notion++;
      return json({});
    });
    const pending: Promise<unknown>[] = [];
    const ctx = { waitUntil: (p: Promise<unknown>) => pending.push(p) } as unknown as ExecutionContext;
    const res = await worker.fetch(new Request(url), env, ctx);
    await Promise.all(pending);
    return { status: res.status, location: res.headers.get("location"), writes: kv.data.size - before + notion };
  }

  it("counts and redirects links from a real draft", async () => {
    const { pixel, link } = await trackedUrls();
    expect(await visit(link, "true")).toEqual({ status: 302, location: LINK, writes: 1 });
    expect(await visit(pixel, "true")).toEqual({ status: 200, location: null, writes: 2 });
  });

  it("keeps redirecting sent links, without counting, once tracking is off", async () => {
    const { pixel, link } = await trackedUrls();
    expect(await visit(link, "false")).toEqual({ status: 302, location: LINK, writes: 0 });
    expect(await visit(pixel, "false")).toEqual({ status: 200, location: null, writes: 0 });
  });

  it("does not redirect or record anything for made-up links", async () => {
    const { link } = await trackedUrls();
    const swapped = new URL(link);
    swapped.searchParams.set("u", "https://evil.example/login");
    for (const tracking of ["true", "false"] as const) {
      for (const url of [swapped.href, `https://w.dev/t/c/${PAGE_ID}?u=https://evil.example/login`]) {
        expect(await visit(url, tracking)).toEqual({ status: 404, location: null, writes: 0 });
      }
      expect(await visit(`https://w.dev/t/o/${PAGE_ID}`, tracking)).toMatchObject({ status: 200, writes: 0 });
    }
  });
});
