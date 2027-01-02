import { P } from "../src/notion/schema";
import type { Env, Profile } from "../src/types";

export const PAGE_ID = "11111111-1111-1111-1111-111111111111";

/** In-memory stand-in for the KV binding; `data` and `ttl` are open for assertions. */
export function fakeKv() {
  const data = new Map<string, string>();
  const ttl: Record<string, number | undefined> = {};
  return {
    data,
    ttl,
    get: async (k: string) => data.get(k) ?? null,
    put: async (k: string, v: string, o?: { expirationTtl?: number }) => {
      data.set(k, v);
      ttl[k] = o?.expirationTtl;
    },
    delete: async (k: string) => void data.delete(k),
  };
}

export function fakeEnv(overrides: Partial<Env> = {}) {
  const kv = fakeKv();
  const profile: Profile = { name: "Ada", resumeText: "python react", targetCategories: [] };
  kv.data.set("profile", JSON.stringify(profile));
  const env = {
    JOBS: kv as unknown as KVNamespace,
    NOTION_TOKEN: "t",
    NOTION_DATABASE_ID: "db",
    GROQ_API_KEY: "g",
    GMAIL_CLIENT_ID: "a",
    GMAIL_CLIENT_SECRET: "b",
    GMAIL_REFRESH_TOKEN: "c",
    WEBHOOK_SECRET: "s3cret",
    INTERNSHIPS_ONLY: "true",
    MAX_AGE_DAYS: "31",
    SIMPLIFY_MIN_DATE: "",
    TRACK_EMAIL_OPENS: "false",
    ...overrides,
  } as Env;
  return { env, kv };
}

export function json(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), { status });
}

export function notionPage(applyChecked = true, id = PAGE_ID) {
  return {
    id,
    properties: {
      [P.company]: { title: [{ plain_text: "Acme" }] },
      [P.role]: { rich_text: [{ plain_text: "SWE Intern" }] },
      [P.apply]: { checkbox: applyChecked },
    },
  };
}

export const DRAFT = {
  resume_bullets: ["Built a thing"],
  cover_letter: "Dear Hiring Team",
  recruiter_email: { subject: "Hello", body: "Hi, see https://ada.dev" },
  matched_keywords: ["python"],
  missing_keywords: ["kubernetes"],
  screening_answers: [{ question: "Why us?", answer: "Because." }],
  star_stories: ["A story"],
};

export const groqReply = (content: unknown) =>
  json({ choices: [{ message: { content: JSON.stringify(content) } }] });
