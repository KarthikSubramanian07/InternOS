import schema from "../../config/notion-schema.json";

/** Canonical property names, shared with scripts/setup-notion.mjs via the JSON. */
export const P = schema.properties;

/** Map a raw source string ("greenhouse" | "github:owner/repo" | ...) to a Source select value. */
export function platformLabel(source: string): string {
  if (source.startsWith("github")) return "GitHub";
  if (source === "greenhouse") return "Greenhouse";
  if (source === "lever") return "Lever";
  if (source === "ashby") return "Ashby";
  return source;
}
