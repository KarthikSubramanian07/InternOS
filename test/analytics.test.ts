import { afterEach, describe, expect, it, vi } from "vitest";
import { computeStats } from "../src/analytics";
import { fakeEnv, json } from "./helpers";

/** Fake a tracker with `total` rows, served 100 at a time. */
function stubRows(total: number) {
  vi.stubGlobal("fetch", async (_url: string, init: any) => {
    const start = Number(JSON.parse(init.body).start_cursor ?? 0);
    const end = Math.min(start + 100, total);
    return json({
      results: Array(end - start).fill({ properties: {} }),
      has_more: end < total,
      next_cursor: String(end),
    });
  });
}
afterEach(() => vi.unstubAllGlobals());

describe("computeStats", () => {
  it("counts every row of a tracker with more than 600", async () => {
    stubRows(1550);
    expect(await computeStats(fakeEnv().env)).toMatchObject({ total: 1550, truncated: false });
  });

  it("says so when there are more rows than it can count", async () => {
    stubRows(9000);
    expect((await computeStats(fakeEnv().env)).truncated).toBe(true);
  });
});
