#!/usr/bin/env node
/**
 * Configure an EXISTING (user-created) Notion database into the InternOS schema.
 * Use this when you want a standalone, top-level database: create a blank
 * full-page database in Notion, share it with your integration, then run:
 *
 *   node scripts/configure-notion.mjs <DATABASE_URL_or_ID>
 *
 * It renames the title column to "Company", removes default columns, and adds
 * the missing InternOS columns in a human-intuitive order (colored selects,
 * checkboxes), one at a time so the column order is deterministic.
 *
 * Columns that already match the InternOS schema are left alone, so running it
 * on a live tracker only adds what is missing. If a column it would remove holds
 * data, it stops; pass --force to delete those columns anyway.
 */
import { loadEnv, must } from "./_env.mjs";
import { P, orderedColumns, ICON, DESCRIPTION, notionHeaders } from "./_notion-schema.mjs";

const env = loadEnv();
const token = must(env, "NOTION_TOKEN", "Create an integration at notion.so/my-integrations");
const args = process.argv.slice(2);
const force = args.includes("--force");
const arg = (args.find((a) => a !== "--force") ?? "").trim();
// Accept both a plain 32-hex id and a dashed 8-4-4-4-12 UUID (from a URL or the API).
const idMatch = arg.match(/[0-9a-f]{8}-?[0-9a-f]{4}-?[0-9a-f]{4}-?[0-9a-f]{4}-?[0-9a-f]{12}/i);
if (!idMatch) {
  console.error("\n✖ Pass the database URL or id:\n   node scripts/configure-notion.mjs <DATABASE_URL_or_ID>\n");
  if (env.NOTION_DATABASE_ID) console.error("  (NOTION_DATABASE_ID is not used here, so a live tracker is never changed by accident.)\n");
  process.exit(1);
}
const id = idMatch[0].replace(/-/g, "");
const H = notionHeaders(token);

async function patch(body, label) {
  const res = await fetch(`https://api.notion.com/v1/databases/${id}`, { method: "PATCH", headers: H, body: JSON.stringify(body) });
  const j = await res.json();
  if (!res.ok) {
    console.error(`\n✖ ${label} failed:`, JSON.stringify(j).slice(0, 300));
    if (j.code === "object_not_found") console.error("  → Share the database with your integration: ••• → Connections → add it.\n");
    process.exit(1);
  }
  return j;
}

// Read current schema.
const res = await fetch(`https://api.notion.com/v1/databases/${id}`, { headers: H });
const db = await res.json();
if (!res.ok) {
  console.error("\n✖ Cannot read database:", JSON.stringify(db).slice(0, 200));
  if (db.code === "object_not_found") console.error("  → Share it with your integration first (••• → Connections).\n");
  process.exit(1);
}
const titleName = Object.entries(db.properties).find(([, p]) => p.type === "title")?.[0];

const columns = orderedColumns();
const ours = new Map(columns.map(([name, def]) => [name, Object.keys(def)[0]]));
const isOurs = (name) => ours.has(name) && db.properties[name]?.type === ours.get(name);
const toRemove = Object.entries(db.properties)
  .filter(([name, p]) => p.type !== "title" && !isOurs(name))
  .map(([name]) => name);

if (toRemove.length && !force) {
  const withData = await columnsWithData(toRemove);
  if (withData.length) {
    console.error(`\n✖ Stopped, nothing was changed. These columns are not part of InternOS and may hold data: ${withData.join(", ")}`);
    console.error("  Use a blank database, or add --force to delete those columns and everything in them.\n");
    process.exit(1);
  }
}

// 1) Rename title → Company, and delete the other (default) columns.
const reset = {};
if (titleName && titleName !== P.company) reset[titleName] = { name: P.company };
for (const name of toRemove) reset[name] = null;
if (Object.keys(reset).length) await patch({ properties: reset }, "reset defaults");

// 2) Add our columns one at a time, in intuitive order (shared with setup-notion).
for (const [name, def] of columns) {
  if (isOurs(name)) continue;
  await patch({ properties: { [name]: def } }, `add ${name}`);
  process.stdout.write(".");
}

// 3) Icon + description.
await patch({ icon: ICON, description: DESCRIPTION }, "icon+description");

console.log("\n\n✅ Configured database", id);
console.log("Now point the Worker at it:\n   wrangler secret put NOTION_DATABASE_ID   # paste:", id, "\n");

/** Which of `names` hold a value in any row. More than 100 rows counts as all of them. */
async function columnsWithData(names) {
  const r = await fetch(`https://api.notion.com/v1/databases/${id}/query`, { method: "POST", headers: H, body: JSON.stringify({ page_size: 100 }) });
  const body = await r.json();
  if (!r.ok) {
    console.error("\n✖ Cannot read the database rows:", JSON.stringify(body).slice(0, 200), "\n");
    process.exit(1);
  }
  if (body.has_more) return names;
  return names.filter((name) => body.results.some((row) => hasValue(row.properties?.[name])));
}

function hasValue(prop) {
  const v = prop?.[prop.type];
  return Array.isArray(v) ? v.length > 0 : v != null && v !== false && v !== "";
}
