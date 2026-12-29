// Called only by the authenticated production sweep, after verifying the platform.
// Each approval binds the exact destination and the authorised club representative.
const portal = "https://igniteclubhq.com/business?portal=club";
export async function processSetups(actor, stripe, accounts, approvals) {
  const approved = new Map(Object.entries(JSON.parse(approvals)));
  let failed = 0;
  const jobs = await actor.payout_requests();
  for (const [serial, club, principal] of jobs) {
    const account = accounts.get(club);
    const grant = approved.get(club);
    try {
      if (!account || grant?.account !== account || grant?.admin !== principal.toText()) {
        await actor.payout_reply(serial, "");
        continue;
      }
      const seller = await stripe.accounts.retrieve(account);
      if (seller.id !== account || seller.metadata?.platform !== "ignite" ||
          seller.metadata?.club_id !== club || seller.deleted || seller.details_submitted !== false) {
        await actor.payout_reply(serial, "");
        continue;
      }
      const link = await stripe.accountLinks.create({
        account, type: "account_onboarding",
        return_url: portal + "&setup=returned",
        refresh_url: portal + "&setup=expired",
      }, {idempotencyKey: "ignite-onboard-" + account + "-" + String(serial)});
      if (!/^https:\/\/connect\.stripe\.com\/setup\/[a-zA-Z0-9_/-]+$/.test(link.url) ||
          !(link.expires_at > Date.now() / 1000 + 60)) throw Error("Invalid Stripe link");
      await actor.payout_reply(serial, link.url);
    } catch { failed++; }
  }
  return failed;
}
