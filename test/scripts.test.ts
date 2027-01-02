import { spawnSync } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, writeFileSync } from "node:fs";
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

/** Run upload-profile.mjs with a stand-in for npx that records what it was given. */
function upload(profile: unknown, exitCode = 0) {
  const dir = mkdtempSync(join(tmpdir(), "internos-test-"));
  const file = join(dir, "profile.json");
  writeFileSync(file, JSON.stringify(profile));
  mkdirSync(join(dir, "bin"));
  writeFileSync(
    join(dir, "bin", "npx"),
    `#!/bin/sh
while [ "$1" != "--path" ]; do shift; done
echo "$2" > "${dir}/path"
cp "$2" "${dir}/uploaded"
exit ${exitCode}
`,
    { mode: 0o755 },
  );
  const r = spawnSync(process.execPath, [resolve("scripts/upload-profile.mjs"), file], {
    encoding: "utf8",
    env: { PATH: `${join(dir, "bin")}:${process.env.PATH}` },
  });
  const read = (name: string) => (existsSync(join(dir, name)) ? readFileSync(join(dir, name), "utf8").trim() : null);
  return { status: r.status, stderr: r.stderr, tempFile: read("path"), uploaded: read("uploaded") };
}

describe("upload-profile", () => {
  const PROFILE = { name: "Ada", resumeText: "python", targetCategories: ["SWE"] };

  it("accepts an empty targetCategories list but not a missing one", () => {
    const all = { ...PROFILE, targetCategories: [] };
    expect(JSON.parse(upload(all).uploaded!)).toEqual(all);
    expect(upload({ ...PROFILE, targetCategories: undefined }).uploaded).toBeNull();
  });

  it("warns about locations that are not in the config", () => {
    const { stderr } = upload({ ...PROFILE, locations: ["Remote", "New York", "Atlantis"] });
    expect(stderr).toContain("locations not found in locations.json: Atlantis\n");
  });

  it.each([0, 1])("leaves no copy of the resume behind when the upload exits with %i", (code) => {
    const r = upload(PROFILE, code);
    expect(r.status).toBe(code);
    expect(r.tempFile).toBeTruthy();
    expect(existsSync(r.tempFile!)).toBe(false);
  });
});
