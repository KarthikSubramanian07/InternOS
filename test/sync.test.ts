import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { ingestRaw, runScrape } from "../src/cron";
import type { Profile, RawJob } from "../src/types";
import { fakeEnv, json } from "./helpers";

const PROFILE: Profile = { name: "Ada", resumeText: "python", targetCategories: [] };

function jobs(n: number): RawJob[] {
  return Array.from({ length: n }, (_, i) => ({
    company: `Company ${i}`,
    role: "SWE Intern",
    location: "NYC",
    url: `https://x.com/${i}`,
    datePosted: new Date().toISOString().slice(0, 10),
    source: "greenhouse",
  }));
}

/** Fake Notion where `create(n)` answers the n-th row creation. */
function stubNotion(create: (n: number) => Response | Promise<Response>) {
  const calls = { creates: 0 };
  vi.stubGlobal("fetch", async (url: string) => {
    if (url.endsWith("/query")) return json({ results: [] });
    return create(++calls.creates);
  });
  return calls;
}

beforeEach(() => {
  vi.stubGlobal("setTimeout", (fn: () => void) => queueMicrotask(fn)); // skip the pacing waits
  for (const level of ["log", "warn", "error"] as const) vi.spyOn(console, level).mockImplementation(() => {});
});
afterEach(() => {
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

describe("creating rows", () => {
  it("counts failures toward the per-run cap", async () => {
    const calls = stubNotion(() => json({}, 400));
    const { result } = await ingestRaw(fakeEnv({ MAX_NEW_PER_RUN: "20" }).env, jobs(100), PROFILE);
    expect(calls.creates).toBe(20);
    expect(result).toEqual({ created: 0, skipped: 0, deferred: 80, failed: 20 });
  });

  it("remembers rows already created when the run is killed partway", async () => {
    const { env, kv } = fakeEnv({ MAX_NEW_PER_RUN: "40" });
    const calls = stubNotion((n) => (n <= 25 ? json({}) : new Promise(() => {}))); // dies on row 26
    void ingestRaw(env, jobs(40), PROFILE);
    await vi.waitFor(() => expect(calls.creates).toBe(26));
    expect(kv.data.get("seen:jobs")?.split("\n")).toHaveLength(20);
  });

  it("does not create the same rows again on the next run", async () => {
    const { env } = fakeEnv({ MAX_NEW_PER_RUN: "20" });
    const calls = stubNotion(() => json({}));
    await ingestRaw(env, jobs(13), PROFILE);
    const { result } = await ingestRaw(env, jobs(13), PROFILE);
    expect(calls.creates).toBe(13);
    expect(result.skipped).toBe(13);
  });
});

describe("runScrape", () => {
  it("moves past the current boards even if the run dies while fetching them", async () => {
    const { env, kv } = fakeEnv({ BOARD_FETCHES_PER_RUN: "20" });
    const fetched = vi.fn(() => new Promise(() => {}));
    vi.stubGlobal("fetch", fetched);
    void runScrape(env);
    await vi.waitFor(() => expect(fetched).toHaveBeenCalled());
    expect(kv.data.get("cursor:boards")).toBe("20");
  });
});
