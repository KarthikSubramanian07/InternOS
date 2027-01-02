import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { P } from "../src/notion/schema";
import { pollPendingDrafts } from "../src/poll";
import { draftWithGuard, handleWebhook } from "../src/webhook/handler";
import { DRAFT, PAGE_ID, fakeEnv, groqReply, json, notionPage } from "./helpers";

const GUARD = `drafted:${PAGE_ID}`;

/** Fake Notion + Groq + Gmail. Counts calls; `failWrite` decides which Notion writes fail. */
function stubServices(opts: { apply?: boolean; pending?: any[]; dismissed?: any[]; flakyGroq?: boolean; failWrite?: (props: any) => boolean } = {}) {
  const calls = { total: 0, groq: 0, gmail: 0, writes: [] as any[] };
  vi.stubGlobal("fetch", async (url: string, init: any) => {
    calls.total++;
    if (url.endsWith("/query")) {
      const rows = init.body.includes(P.apply) ? (opts.pending ?? [notionPage()]) : (opts.dismissed ?? []);
      return json({ results: rows.slice(0, JSON.parse(init.body).page_size) });
    }
    if (url.includes("groq.com")) {
      calls.groq++;
      if (opts.flakyGroq && calls.groq % 2) return groqReply({}); // forces the retry
      return groqReply(DRAFT);
    }
    if (url.includes("oauth2")) return json({ access_token: "x" });
    if (url.includes("/drafts")) {
      calls.gmail++;
      return json({});
    }
    if (init.method === "PATCH") {
      const props = JSON.parse(init.body).properties;
      if (opts.failWrite?.(props)) return json({ message: "no such property" }, 400);
      calls.writes.push(props);
      return json({});
    }
    return json(notionPage(opts.apply ?? true));
  });
  return calls;
}

beforeEach(() => {
  for (const level of ["log", "warn", "error"] as const) vi.spyOn(console, level).mockImplementation(() => {});
});
afterEach(() => {
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

describe("drafting a row", () => {
  it("makes no Gmail draft while the Notion write keeps failing", async () => {
    const { env } = fakeEnv();
    const calls = stubServices({ failWrite: () => true });
    for (let i = 0; i < 6; i++) await pollPendingDrafts(env);
    expect(calls.groq).toBeGreaterThan(0);
    expect(calls.gmail).toBe(0);
  });

  it("saves the drafts and then the Gmail link", async () => {
    const { env, kv } = fakeEnv();
    const calls = stubServices();
    expect(await draftWithGuard(env, PAGE_ID)).toBe("drafted");
    expect(calls.gmail).toBe(1);
    expect(calls.writes[0][P.coverLetterDraft].rich_text[0].text.content).toBe(DRAFT.cover_letter);
    expect(calls.writes.at(-1)[P.gmailDraftLink].url).toContain("mail.google.com");
    expect(kv.ttl[GUARD]).toBe(86400);
    expect(await draftWithGuard(env, PAGE_ID)).toBe("skipped");
  });

  it("does not redraft when only saving the Gmail link fails", async () => {
    const { env } = fakeEnv();
    const calls = stubServices({ failWrite: (p) => P.gmailDraftLink in p && !(P.resumeDraft in p) });
    expect(await draftWithGuard(env, PAGE_ID)).toBe("drafted");
    expect(await draftWithGuard(env, PAGE_ID)).toBe("skipped");
    expect(calls.gmail).toBe(1);
  });
});

describe("the drafted guard", () => {
  it("does not block a row that was seen while Apply was unchecked", async () => {
    const { env } = fakeEnv();
    stubServices({ apply: false });
    expect(await draftWithGuard(env, PAGE_ID)).toBe("skipped");
    stubServices({ apply: true });
    expect(await draftWithGuard(env, PAGE_ID)).toBe("drafted");
  });

  it("is only a few minutes long until the draft is finished", async () => {
    const { env, kv } = fakeEnv();
    vi.stubGlobal("fetch", () => new Promise(() => {})); // the run dies here
    void draftWithGuard(env, PAGE_ID);
    await vi.waitFor(() => expect(kv.data.has(GUARD)).toBe(true));
    expect(kv.ttl[GUARD]).toBeLessThanOrEqual(600);
  });

  it("is cleared by a webhook saying Apply was unticked", async () => {
    const { env, kv } = fakeEnv();
    const calls = stubServices();
    kv.data.set(GUARD, "1");
    const body = { data: { id: PAGE_ID, properties: { [P.apply]: { type: "checkbox", checkbox: false } } } };
    const req = new Request("https://w.dev/webhook?token=s3cret", { method: "POST", body: JSON.stringify(body) });
    const res = await handleWebhook(req, env, { waitUntil: () => {} } as any);
    expect(res.status).toBe(200);
    expect(kv.data.has(GUARD)).toBe(false);
    expect(calls.total).toBe(0);
  });
});

describe("pollPendingDrafts", () => {
  const ids = (n: number) => Array.from({ length: n }, (_, i) => PAGE_ID.slice(0, -2) + String(10 + i));

  it("stays within Cloudflare's 50 requests in the worst case", async () => {
    const { env } = fakeEnv();
    vi.stubGlobal("setTimeout", (fn: () => void) => queueMicrotask(fn)); // skip the pacing waits
    const rows = ids(30).map((id) => notionPage(true, id));
    const calls = stubServices({ pending: rows, dismissed: rows, flakyGroq: true });
    await pollPendingDrafts(env);
    expect(calls.total).toBeLessThanOrEqual(50);
    expect(calls.gmail).toBeGreaterThan(0);
  });

  it("gets past rows that are already done", async () => {
    const { env, kv } = fakeEnv();
    const all = ids(10);
    for (const id of all.slice(0, 8)) kv.data.set(`drafted:${id}`, "1");
    const calls = stubServices({ pending: all.map((id) => notionPage(true, id)) });
    await pollPendingDrafts(env);
    expect(calls.gmail).toBe(2);
  });
});
