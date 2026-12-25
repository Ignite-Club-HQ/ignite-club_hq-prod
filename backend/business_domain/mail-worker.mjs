// Run from a private scheduler once per minute, separately from payments.
import { pathToFileURL } from "node:url";
import { readFile } from "node:fs/promises";
import { createHash } from "node:crypto";
import { Actor, HttpAgent } from "@icp-sdk/core/agent";
import { Ed25519KeyIdentity } from "@icp-sdk/core/identity";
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

async function main(env) {
  const identity = Ed25519KeyIdentity.fromJSON(
    await readFile(env.IGNITE_MAIL_IDENTITY_FILE, "utf8"),
  );
  const agent = await HttpAgent.create({
    identity,
    host: "https://s53an-5aaaa-aaac5-aaaaa-cai.icp.net",
  });
  const actor = Actor.createActor(
    ({ IDL: I }) =>
      I.Service({
        pending_codes: I.Func([], [I.Vec(I.Text)], []),
        issue_code: I.Func([I.Text, I.Text], [I.Text], []),
      }),
    { agent, canisterId: target },
  );
  await deliverPending(actor, env);
}
if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href)
  main(process.env).catch(() => {
    console.error("Marketplace mail worker unavailable");
    process.exitCode = 1;
  });
