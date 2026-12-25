import { Ed25519KeyIdentity } from "@icp-sdk/core/identity";
import { pathToFileURL } from "node:url";

const project = "yabcfiuntwqjwvschnji";
const name = "IGNITE_MARKETPLACE_IDENTITY_JSON";
import inventory from "./edge-inventory.json" with { type: "json" };

export function verifyInventory(expected, actual) {
  const active = actual.filter(row => row.status === "ACTIVE");
  const bySlug = new Map(active.map(row => [row.slug, row]));
  if (!expected.length || active.length !== expected.length ||
      bySlug.size !== active.length || new Set(expected.map(r => r.slug)).size !== expected.length ||
      !expected.every(row => {
        const current = bySlug.get(row.slug);
        return current && /^[a-f0-9]{64}$/.test(row.ezbr_sha256) &&
          current.ezbr_sha256 === row.ezbr_sha256 && current.version === row.version &&
          typeof row.verify_jwt === "boolean" && current.verify_jwt === row.verify_jwt;
      })) throw Error("Incomplete or changed Edge inventory");
}

export async function provision(env, send = fetch, expected = inventory) {
  if (env.PROD_REF !== project || !env.SUPABASE_ACCESS_TOKEN ||
      env.GITHUB_REF !== "refs/heads/prod" || env.GITHUB_EVENT_NAME !== "workflow_dispatch")
    throw Error("Wrong environment");
  const request = async body => {
    const response = await send("https://api.supabase.com/v1/projects/" + project + "/secrets", {
      method: body ? "POST" : "GET", redirect: "error",
      signal: AbortSignal.timeout(15000),
      headers: { Authorization: "Bearer " + env.SUPABASE_ACCESS_TOKEN,
        "Content-Type": "application/json" },
      body,
    });
    if (!response.ok) throw Error("Management request failed");
    if (body) return;
    const rows = await response.json();
    if (!Array.isArray(rows) || !rows.every(r => typeof r.name === "string"))
      throw Error("Invalid secret list");
    return new Set(rows.map(r => r.name));
  };
  const before = await request();
  if (before.has(name) || before.has("IGNITE_MARKETPLACE_RELEASE") ||
      !before.has("STRIPE_SECRET_KEY")) throw Error("Unsafe secret state");
  const functions = await send("https://api.supabase.com/v1/projects/" + project + "/functions", {
    method: "GET", redirect: "error", signal: AbortSignal.timeout(15000),
    headers: { Authorization: "Bearer " + env.SUPABASE_ACCESS_TOKEN },
  });
  if (!functions.ok) throw Error("Cannot check Edge inventory");
  verifyInventory(expected, await functions.json());
  const identity = Ed25519KeyIdentity.generate();
  const value = JSON.stringify(identity);
  const principal = Ed25519KeyIdentity.fromJSON(value).getPrincipal().toText();
  if (principal !== identity.getPrincipal().toText()) throw Error("Identity mismatch");
  // Report the public ID before writing so an ambiguous response can be investigated.
  console.log("Candidate public principal", principal);
  await request(JSON.stringify([{ name, value }]));
  if (!(await request()).has(name)) throw Error("Secret not listed");
  return principal;
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  try {
    await provision(process.env);
    console.log("Secret listed. Verify signing authority before commissioning.");
  } catch {
    console.error("Provisioning incomplete. Check secret names before any retry.");
    process.exitCode = 1;
  }
}
