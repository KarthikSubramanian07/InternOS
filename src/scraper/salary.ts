import { stripHtml } from "./html";

/**
 * Best-effort compensation extractor. Boards that expose structured pay (Ashby,
 * Lever) pass it directly; for the rest we scrape a salary-looking substring out
 * of the posting text, preferring a range or an hourly/yearly rate over a lone
 * amount. Returns "" when nothing salary-like is found.
 */
const SALARY_RE =
  /^\$\s?\d[\d,]*(?:\.\d+)?\s?[kK]?(?:\s?(?:-|–|—|to)\s?\$?\s?\d[\d,]*(?:\.\d+)?\s?[kK]?)?(?:\s?(?:\/|per\b)\s?(?:hr|hour|yr|year|annum|month|mo|wk|week))?/;
/** What marks an amount as funding or revenue rather than pay. */
const TOO_BIG = /^\s?(?:million|billion|trillion|mm?\b|bn?\b)/i;
const RANGE_OR_RATE = /[-–—/]|to|per/;

export function parseSalary(text: string | null | undefined): string {
  if (!text) return "";
  let lone = "";
  for (let i = text.indexOf("$"); i !== -1; i = text.indexOf("$", i + 1)) {
    // Clean just this stretch (the whole posting would cost too much CPU): boards
    // split "$120,000 – $150,000" across several tags.
    const plain = stripHtml(text.slice(i, i + 300)).replace(/\s+/g, " ");
    const amount = plain.match(SALARY_RE)?.[0];
    if (!amount || TOO_BIG.test(plain.slice(amount.length))) continue;
    if (RANGE_OR_RATE.test(amount)) return amount.trim();
    lone ||= amount.trim();
  }
  return lone;
}

/** Format a structured salary range (Lever-style) into a compact string. */
export function formatRange(range?: {
  min?: number;
  max?: number;
  currency?: string;
  interval?: string;
}): string {
  if (!range || (range.min == null && range.max == null)) return "";
  const cur = range.currency === "USD" || !range.currency ? "$" : `${range.currency} `;
  const n = (v?: number) => (v == null ? "" : `${cur}${v.toLocaleString("en-US")}`);
  const span = range.min != null && range.max != null ? `${n(range.min)} - ${n(range.max)}` : n(range.min ?? range.max);
  const per = range.interval ? `/${range.interval.replace(/^per-?/, "")}` : "";
  return `${span}${per}`.trim();
}
