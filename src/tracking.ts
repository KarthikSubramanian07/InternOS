import type { Env } from "./types";
import { NotionClient, val } from "./notion/client";
import { P } from "./notion/schema";
import { timingSafeEqual } from "./util";

// 1x1 transparent GIF.
const PIXEL = Uint8Array.from([
  0x47, 0x49, 0x46, 0x38, 0x39, 0x61, 0x01, 0x00, 0x01, 0x00, 0x80, 0x00, 0x00, 0xff, 0xff, 0xff,
  0x00, 0x00, 0x00, 0x21, 0xf9, 0x04, 0x01, 0x00, 0x00, 0x00, 0x00, 0x2c, 0x00, 0x00, 0x00, 0x00,
  0x01, 0x00, 0x01, 0x00, 0x00, 0x02, 0x02, 0x44, 0x01, 0x00, 0x3b,
]);

function pixelResponse(): Response {
  return new Response(PIXEL, {
    headers: {
      "content-type": "image/gif",
      "cache-control": "no-store, no-cache, must-revalidate, private",
      "content-length": String(PIXEL.length),
    },
  });
}

const UUID = /[0-9a-f]{8}-?[0-9a-f]{4}-?[0-9a-f]{4}-?[0-9a-f]{4}-?[0-9a-f]{12}/i;

/**
 * Signature for a tracking URL, so the public /t/ routes only act on links this
 * Worker put in an email. `target` is the wrapped link, or "" for the open pixel.
 */
export async function signTracking(secret: string, pageId: string, target = ""): Promise<string> {
  const enc = new TextEncoder();
  const key = await crypto.subtle.importKey("raw", enc.encode(secret), { name: "HMAC", hash: "SHA-256" }, false, ["sign"]);
  const mac = await crypto.subtle.sign("HMAC", key, enc.encode(`track|${pageId}|${target}`));
  return [...new Uint8Array(mac).slice(0, 16)].map((b) => b.toString(16).padStart(2, "0")).join("");
}

async function isSigned(sig: string, env: Env, pageId: string, target = ""): Promise<boolean> {
  return !!env.WEBHOOK_SECRET && timingSafeEqual(sig, await signTracking(env.WEBHOOK_SECRET, pageId, target));
}

/** GET /t/o/{pageId}?s=<sig>: record an email open, then return the tracking pixel. */
export async function handleOpen(pageId: string, sig: string, env: Env, ctx: ExecutionContext): Promise<Response> {
  const record = env.TRACK_EMAIL_OPENS === "true" && UUID.test(pageId) && (await isSigned(sig, env, pageId));
  if (record) ctx.waitUntil(recordOpen(pageId, env).catch((e) => console.warn("open track:", (e as Error).message)));
  return pixelResponse();
}

/**
 * GET /t/c/{pageId}?u=<url>&s=<sig>: record a click, then redirect to the real link.
 * Signed links keep redirecting after tracking is switched off, so links in mail
 * that was already sent don't break; they just stop being counted.
 */
export async function handleClick(
  pageId: string,
  target: string,
  sig: string,
  env: Env,
  ctx: ExecutionContext,
): Promise<Response> {
  // Only allow http(s) redirects — never javascript:/data:/etc.
  if (!isSafeRedirectTarget(target)) return new Response("bad target", { status: 400 });
  if (!(await isSigned(sig, env, pageId, target))) return new Response("Not found", { status: 404 });
  if (env.TRACK_EMAIL_OPENS === "true" && UUID.test(pageId)) {
    ctx.waitUntil(bump(env, `clicks:${pageId}`).catch(() => {}));
  }
  return Response.redirect(new URL(target).toString(), 302);
}

export function isSafeRedirectTarget(target: string): boolean {
  try {
    const u = new URL(target);
    return u.protocol === "http:" || u.protocol === "https:";
  } catch {
    return false;
  }
}

async function recordOpen(pageId: string, env: Env): Promise<void> {
  const count = await bump(env, `opens:${pageId}`);
  const notion = new NotionClient(env.NOTION_TOKEN);
  await notion.updatePage(pageId, {
    [P.opened]: val.checkbox(true),
    [P.openCount]: val.number(count),
    [P.lastOpened]: val.date(new Date().toISOString().slice(0, 10)),
  });
}

async function bump(env: Env, key: string): Promise<number> {
  const current = parseInt((await env.JOBS.get(key)) ?? "0", 10) || 0;
  const next = current + 1;
  await env.JOBS.put(key, String(next));
  return next;
}
