import { createHash } from "node:crypto";
import { deliverBusinessCode } from "./delivery.mjs";
const target = "cqb7g-hyaaa-aaac5-aaera-cai";
export async function deliverPending(actor, env, transport = fetch) {
  if (
    env.IGNITE_MAIL_RELEASE !== target ||
    !env.RESEND_API_KEY ||
    !env.ICP_EMAIL_FROM
  )
    throw Error("Mail configuration incomplete");
  const ids = await actor.pending_codes();
  let failures = 0;
  for (const id of ids.slice(0, 20)) {
    try {
      await deliverBusinessCode(id, actor, async ({ to, subject, text }) => {
        const response = await transport("https://api.resend.com/emails", {
          method: "POST",
          redirect: "error",
          signal: AbortSignal.timeout(10000),
          headers: {
            Authorization: "Bearer " + env.RESEND_API_KEY,
            "Content-Type": "application/json",
            "Idempotency-Key": createHash("sha256")
              .update(target + text)
              .digest("hex"),
          },
          body: JSON.stringify({
            from: env.ICP_EMAIL_FROM,
            to: [to],
            subject,
            text,
          }),
        });
        if (!response.ok || !(await response.json()).id)
          throw Error("Unconfirmed delivery");
      });
    } catch {
      failures++;
    }
  }
  if (failures)
    throw Error(
      "Check mail delivery. Owners can request a new code after five minutes.",
    );
}
