import { awaitingDetails, refreshDestinations } from "./platform.mjs";

// Only run after platform and production checks. A misconfigured onboarding
// queue must not stop reconciliation of existing payments.
export async function sweepMarketplace(actor, stripe, accounts, worker, raw) {
  let approvals;
  let malformed = false;
  if (raw) {
    try {
      const records = JSON.parse(raw);
      if (!records || typeof records !== "object" || Array.isArray(records)) throw Error();
      const entries = Object.entries(records);
      if (entries.some(([club, grant]) => !accounts.has(club) ||
          grant?.account !== accounts.get(club) || typeof grant.admin !== "string" ||
          !grant.admin.trim() || grant.admin.trim() !== grant.admin)) throw Error();
      approvals = new Map(entries);
    } catch { malformed = true; }
  }
  const offline = await refreshDestinations(actor, stripe, accounts, approvals);
  const failed = await worker.sweep();
  if (malformed) return 503;
  if (approvals && await processSetups(actor, stripe, accounts, approvals)) return 503;
  return offline || failed.length ? 503 : 204;
}

// Called only by the authenticated production sweep, after verifying the platform.
// Each approval binds the exact destination and the authorised club representative.
const portal = "https://igniteclubhq.com/business?portal=club";
export async function processSetups(actor, stripe, accounts, approved) {
  let failed = 0;
  const jobs = await actor.payout_requests();
  for (const [serial, club, principal] of jobs) {
    const account = accounts.get(club);
    const grant = approved.get(club);
    try {
      if (!account || grant?.account !== account || grant?.admin !== principal.toText()) {
        await actor.payout_reply(serial, "", 0n);
        continue;
      }
      const seller = await stripe.accounts.retrieve(account);
      if (!awaitingDetails(seller, account, club)) {
        await actor.payout_reply(serial, "", 0n);
        continue;
      }
      const link = await stripe.accountLinks.create({
        account, type: "account_onboarding",
        return_url: portal + "&setup=returned",
        refresh_url: portal + "&setup=expired",
      }, {idempotencyKey: "ignite-onboard-" + account + "-" + String(serial)});
      if (!/^https:\/\/connect\.stripe\.com\/setup\/[a-zA-Z0-9_/-]+$/.test(link.url) ||
          !Number.isSafeInteger(link.expires_at) || !(link.expires_at > Date.now() / 1000 + 60)) throw Error("Invalid Stripe link");
      await actor.payout_reply(serial, link.url, BigInt(link.expires_at));
    } catch { failed++; }
  }
  return failed;
}
