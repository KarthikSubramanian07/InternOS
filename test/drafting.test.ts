import { afterEach, describe, it, expect, vi } from "vitest";
import { stripDashes } from "../src/util";
import { draftApplication, sanitize } from "../src/drafting/groq";
import { DRAFT, fakeEnv, groqReply } from "./helpers";

const JOB = { company: "Acme", role: "SWE Intern", location: "", url: "", category: "", description: "", applyChecked: true };
const PROFILE = { name: "Ada", resumeText: "python", targetCategories: [] };

/** Answer successive Groq calls with `replies`; returns the prompts that were sent. */
function stubGroq(...replies: unknown[]): string[] {
  const prompts: string[] = [];
  vi.stubGlobal("fetch", async (_url: string, init: any) => {
    prompts.push(JSON.parse(init.body).messages.map((m: any) => m.content).join("\n"));
    return groqReply(replies[prompts.length - 1]);
  });
  return prompts;
}
afterEach(() => vi.unstubAllGlobals());

describe("draftApplication", () => {
  it("applies the reviewer's rewrites without losing what the reviewer did not return", async () => {
    stubGroq(DRAFT, { cover_letter: "Better letter", recruiter_email: { body: "Better body" } });
    const out = await draftApplication(fakeEnv().env, JOB, PROFILE);
    expect(out).toEqual({
      ...DRAFT,
      cover_letter: "Better letter",
      recruiter_email: { subject: DRAFT.recruiter_email.subject, body: "Better body" },
    });
  });

  it("ignores interview answers the reviewer makes up, since it never saw the originals", async () => {
    stubGroq(DRAFT, { ...DRAFT, star_stories: ["Invented"], missing_keywords: [] });
    const out = await draftApplication(fakeEnv().env, JOB, PROFILE);
    expect(out.star_stories).toEqual(DRAFT.star_stories);
    expect(out.missing_keywords).toEqual(DRAFT.missing_keywords);
  });
});

describe("writing preferences", () => {
  it("passes the profile's tone and remote preference to both passes", async () => {
    const prompts = stubGroq(DRAFT, DRAFT);
    await draftApplication(fakeEnv().env, JOB, { ...PROFILE, tone: "dry and brief", remotePreference: "hybrid" });
    expect(prompts).toHaveLength(2);
    for (const p of prompts) {
      expect(p).toContain("dry and brief");
      expect(p).toContain("hybrid");
    }
  });
});

describe("stripDashes", () => {
  it("replaces a spaced em-dash with a comma", () => {
    expect(stripDashes("I built X — it cut latency")).toBe("I built X, it cut latency");
  });
  it("replaces an unspaced en-dash (range) with a hyphen", () => {
    expect(stripDashes("3–5 bullets")).toBe("3-5 bullets");
  });
  it("leaves clean text unchanged", () => {
    expect(stripDashes("Plain sentence, no dashes.")).toBe("Plain sentence, no dashes.");
  });
});

describe("sanitize (drafting output guarantee)", () => {
  it("strips em/en dashes from every field", () => {
    const out = sanitize({
      resume_bullets: ["Built X — shipped it", "Led Y – the team"],
      cover_letter: "I am writing — because I care",
      recruiter_email: { subject: "Intern — SWE", body: "Hello — I'd love to chat" },
      matched_keywords: ["react — hooks"],
      missing_keywords: [],
      screening_answers: [{ question: "Why — us?", answer: "Because — X" }],
      star_stories: ["Did X — got Y"],
    });
    const all = [...out.resume_bullets, out.cover_letter, out.recruiter_email.subject, out.recruiter_email.body].join(" ");
    expect(all).not.toMatch(/[—–]/);
    expect(out.resume_bullets[0]).toBe("Built X, shipped it");
  });
});
