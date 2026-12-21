export const LEGAL_URLS = {
  terms: "https://igniteclubhq.com/terms",
  privacy: "https://igniteclubhq.com/privacy",
  cancellation: "https://igniteclubhq.com/refunds",
  contact: "https://igniteclubhq.com/contact",
  support: "https://igniteclubhq.com/support",
} as const;

/** ICP receipts encode a published UTC calendar date as YYYYMMDD in a nat32. */
export function icpTermsVersionFromRelease(release: string | null): number {
  if (!release || !/^\d{4}-\d{2}-\d{2}$/.test(release)) return 0;
  const date = new Date(release + "T00:00:00.000Z");
  if (Number.isNaN(date.getTime()) || date.toISOString().slice(0, 10) !== release) return 0;
  return Number(release.replace(/-/g, ""));
}
