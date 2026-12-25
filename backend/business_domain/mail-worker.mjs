// Run from a private scheduler once per minute, separately from payments.
import { pathToFileURL } from "node:url";
import { readFile } from "node:fs/promises";

import { Actor, HttpAgent } from "@icp-sdk/core/agent";
import { Ed25519KeyIdentity } from "@icp-sdk/core/identity";

import { deliverPending } from "./mail-delivery.mjs";
export { deliverPending };
const target = "cqb7g-hyaaa-aaac5-aaera-cai";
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
