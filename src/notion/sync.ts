import type { Env, Job } from "../types";
import { hashJob, sleep } from "../util";
import { SeenStore } from "../storage";
import { NotionClient, jobToCreateProperties } from "./client";

export interface SyncResult {
  created: number;
  /** already in the seen-set */
  skipped: number;
  /** new but left for a later run because we hit MAX_NEW_PER_RUN */
  deferred: number;
  failed: number;
}

/** Save the seen-set this often, so a killed run can only repeat a few rows. */
const SAVE_EVERY = 10;

/**
 * Create a Notion row per new job. Dedupe is via the KV seen-set (hash of
 * company+role+location). We only mark a job seen once its row is actually
 * created, so anything deferred by the per-run cap resurfaces next run. Failed
 * attempts count toward the cap too: each one is a request against the budget.
 */
export async function syncJobsToNotion(
  jobs: Job[],
  env: Env,
  seen: SeenStore,
  maxNewOverride?: number,
): Promise<SyncResult> {
  const notion = new NotionClient(env.NOTION_TOKEN);
  const maxNew = maxNewOverride ?? clampInt(env.MAX_NEW_PER_RUN, 20, 1, 950);

  let created = 0;
  let skipped = 0;
  let deferred = 0;
  let failed = 0;

  for (const job of jobs) {
    const h = hashJob(job);
    if (seen.has(h)) {
      skipped++;
      continue;
    }
    if (created + failed >= maxNew) {
      deferred++;
      continue; // leave unseen; next run will pick it up
    }
    try {
      await notion.createPage(env.NOTION_DATABASE_ID, jobToCreateProperties(job));
      seen.add(h);
      created++;
      if (created % SAVE_EVERY === 0) {
        await seen.save().catch((err) => console.warn("seen-set save failed:", (err as Error).message));
      }
    } catch (err) {
      failed++;
      console.error(`notion create failed (${job.company} — ${job.role}): ${(err as Error).message}`);
    }
    await sleep(340); // stay under Notion's ~3 req/s limit
  }

  return { created, skipped, deferred, failed };
}

function clampInt(raw: string | undefined, fallback: number, min: number, max: number): number {
  const n = parseInt(raw ?? "", 10);
  if (!Number.isFinite(n)) return fallback;
  return Math.max(min, Math.min(max, n));
}
