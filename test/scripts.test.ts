import { spawnSync } from "node:child_process";
import { mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { describe, expect, it } from "vitest";

const DB = "a".repeat(32);

/** Run configure-notion.mjs against a fake Notion; returns the writes it made. */
function configure(args: string[], properties: Record<string, { type: string }>, rows: any[], hasMore = false) {
  const dir = mkdtempSync(join(tmpdir(), "internos-test-"));
  const preload = join(dir, "fake.mjs");
  writeFileSync(
    preload,
    `globalThis.fetch = async (url, init = {}) => {
      if (init.method === "PATCH") console.log("PATCH " + init.body);
      const body = url.endsWith("/query")
        ? ${JSON.stringify({ results: rows, has_more: hasMore })}
        : ${JSON.stringify({ properties })};
      return new Response(JSON.stringify(body));
    };`,
  );
  const r = spawnSync(
    process.execPath,
    ["--import", preload, resolve("scripts/configure-notion.mjs"), ...args],
    { cwd: dir, encoding: "utf8", env: { PATH: process.env.PATH, NOTION_TOKEN: "t", NOTION_DATABASE_ID: DB } },
  );
  const patches = r.stdout
    .split("\n")
    .map((l) => l.match(/PATCH (.*)$/)?.[1])
    .filter((l): l is string => !!l)
    .map((l) => JSON.parse(l));
  return { status: r.status, stderr: r.stderr, patches };
}

const LIVE = {
  Company: { type: "title" },
  Status: { type: "select" },
  "Cover Letter Draft": { type: "rich_text" },
  "Apply ✅": { type: "checkbox" },
};

describe("configure-notion", () => {
  it("does nothing without an explicit database, even when .env names one", () => {
    const r = configure([], LIVE, []);
    expect(r.status).toBe(1);
    expect(r.patches).toEqual([]);
  });

  it("keeps existing InternOS columns and only adds the missing ones", () => {
    const r = configure([DB], LIVE, []);
    expect(r.status).toBe(0);
    const touched = r.patches.flatMap((p) => Object.keys(p.properties ?? {}));
    for (const name of Object.keys(LIVE)) expect(touched).not.toContain(name);
    expect(touched).toContain("STAR Stories");
  });

  it("stops before removing a column that holds data, unless forced", () => {
    const props = { Name: { type: "title" }, Notes: { type: "rich_text" } };
    const rows = [{ properties: { Notes: { type: "rich_text", rich_text: [{ plain_text: "mine" }] } } }];
    const stopped = configure([DB], props, rows);
    expect(stopped.status).toBe(1);
    expect(stopped.patches).toEqual([]);
    expect(stopped.stderr).toContain("Notes");
    expect(configure([DB], props, [], true).patches).toEqual([]);
    expect(configure([DB, "--force"], props, rows).patches[0].properties.Notes).toBeNull();
  });

  it("still sets up a blank database that has Notion's default columns and empty rows", () => {
    const r = configure([DB], { Name: { type: "title" }, Tags: { type: "multi_select" } }, [
      { properties: { Tags: { type: "multi_select", multi_select: [] } } },
    ]);
    expect(r.status).toBe(0);
    expect(r.patches[0].properties).toEqual({ Name: { name: "Company" }, Tags: null });
  });
});
