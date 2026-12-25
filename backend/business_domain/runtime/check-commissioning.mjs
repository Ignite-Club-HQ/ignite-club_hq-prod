// Anonymous, read-only check while the marketplace must still be closed.
import { Actor, HttpAgent } from "@icp-sdk/core/agent";
import { workerIdl } from "../worker-idl.mjs";
import { pathToFileURL } from "node:url";

const authorities = ["fndr2-iyaaa-aaac5-aaeda-cai", "ggvhz-oaaaa-aaac5-aaejq-cai"];
const base = "https://yabcfiuntwqjwvschnji.supabase.co/functions/v1/ignite-marketplace/";
const idl = ({ IDL: I }) => I.Service({
  deployment_status: I.Func([], [I.Record({
    clubs: I.Vec(I.Principal), identityService: I.Principal, mailConfigured: I.Bool,
  })], ["query"]),
});

export async function check(deployment, ledger, probe) {
  const d = await deployment.deployment_status();
  const mode = await ledger.marketplace_status();
  return {
    identityPinned: d.identityService.toText() === "fyeax-jqaaa-aaac5-aaeaq-cai",
    clubAuthoritiesPinned: d.clubs.length === authorities.length &&
      d.clubs.every((p, i) => p.toText() === authorities[i]),
    mailTransportSelected: d.mailConfigured === true,
    commissioned: mode.production === true,
    closed: mode.open === false && (await ledger.is_live()) === false,
    workerReachable: await probe("check") === 401,
    contactUnavailable: await probe("contact") === 503,
    connectUnavailable: await probe("connect") === 503,
  };
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  try {
    const agent = await HttpAgent.create({
      host: "https://s53an-5aaaa-aaac5-aaaaa-cai.icp.net", retryTimes: 0,
    });
    const options = { agent, canisterId: "cqb7g-hyaaa-aaac5-aaera-cai" };
    const results = await check(Actor.createActor(idl, options),
      Actor.createActor(workerIdl, options), async route => {
        const res = await fetch(base + route, {
          method: "POST", redirect: "error", signal: AbortSignal.timeout(10000),
        });
        return res.status;
      });
    console.log(results);
    if (process.argv[2] === "--before-commission") results.commissioned = !results.commissioned;
    if (!Object.values(results).every(Boolean)) process.exitCode = 1;
  } catch {
    console.error("Unable to verify commissioning state. Keep checkout closed.");
    process.exitCode = 2;
  }
}
