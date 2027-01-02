import type { Env } from "./types";
import { NotionClient } from "./notion/client";
import { P } from "./notion/schema";
import { draftWithGuard } from "./webhook/handler";
import { sleep } from "./util";

// Cloudflare's free plan allows 50 outgoing requests per run. A draft takes up to 9
// (read row, 2-4 Groq calls, save, Gmail token, Gmail draft, save link), so the worst
// case here is 2 queries + 10 archives + 4 x 9 = 48. The rest wait for the next poll.
const MAX_DISMISS_PER_POLL = 10;
const MAX_DRAFTS_PER_POLL = 4;

/**
 * Poll fallback for drafting — makes the Notion "Send webhook" automation
 * OPTIONAL (that action can require a paid Notion plan). A frequent cron finds
 * rows where Apply ✅ is checked but the Resume Draft is still empty, and drafts
 * them. Idempotent: once drafts are written the row no longer matches the filter.
 */
export async function pollPendingDrafts(env: Env): Promise<string> {
  if (!env.NOTION_TOKEN || !env.NOTION_DATABASE_ID) {
    return "poll skipped: Notion not configured";
  }
  const notion = new NotionClient(env.NOTION_TOKEN);

  // 1) Remove rows the user dismissed (Dismiss ❌ checked) — archive to trash.
  let dismissed = 0;
  try {
    const dq = await notion.queryDatabase(
      env.NOTION_DATABASE_ID,
      { property: P.dismiss, checkbox: { equals: true } },
      MAX_DISMISS_PER_POLL,
    );
    for (const page of dq.results ?? []) {
      try {
        await notion.archivePage(page.id);
        dismissed++;
        await sleep(340); // pace under Notion's ~3 req/s limit
      } catch (err) {
        console.warn("archive failed:", (err as Error).message);
      }
    }
  } catch (err) {
    console.warn("dismiss query failed:", (err as Error).message);
  }

  // 2) Draft rows where Apply ✅ is checked but the Resume Draft is still empty.
  let drafted = 0;
  let skipped = 0;
  let failed = 0;
  let pending = 0;
  try {
    const result = await notion.queryDatabase(
      env.NOTION_DATABASE_ID,
      {
        and: [
          { property: P.apply, checkbox: { equals: true } },
          { property: P.resumeDraft, rich_text: { is_empty: true } },
        ],
      },
      25, // more than the cap, so rows that are skipped don't hold up the others
    );
    const pages: any[] = result.results ?? [];
    pending = pages.length;
    for (const page of pages) {
      if (drafted + failed >= MAX_DRAFTS_PER_POLL) break;
      const outcome = await draftWithGuard(env, page.id);
      if (outcome === "drafted") drafted++;
      else if (outcome === "skipped") skipped++;
      else failed++;
    }
  } catch (err) {
    console.error("poll draft query failed:", (err as Error).message);
  }

  const summary = `poll: dismissed=${dismissed}, pending=${pending} → drafted=${drafted}, skipped=${skipped}, failed=${failed}`;
  console.log(summary);
  return summary;
}
