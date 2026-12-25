// Run once in a trusted operator environment. No key material on disk or stdout.
import { Ed25519KeyIdentity } from "@icp-sdk/core/identity";
import { createHash } from "node:crypto";
import { pathToFileURL } from "node:url";

const url = "https://api.supabase.com/v1/projects/yabcfiuntwqjwvschnji/secrets";
const name = "IGNITE_MAIL_IDENTITY_JSON";
export async function provision(token, request = fetch) {
  if (!token) throw Error("Operator token required");
  const headers = { Authorization: "Bearer " + token, "Content-Type": "application/json" };
  const call = async (options = {}) => {
    const res = await request(url, { ...options, headers, redirect: "error", signal: AbortSignal.timeout(15000) });
    if (!res.ok) throw Error("Supabase request failed");
    return res;
  };
  const list = async () => {
    const entries = await (await call()).json();
    if (!Array.isArray(entries) || !entries.every(s => typeof s.name === "string"))
      throw Error("Cannot verify existing configuration");
    return entries;
  };
  const entries = await list();
  if (entries.some(s => [name, "IGNITE_MAIL_RELEASE"].includes(s.name)))
    throw Error("Existing identity or release flag present");
  if (!["RESEND_API_KEY", "ICP_EMAIL_FROM"].every(key => entries.some(s => s.name === key)))
    throw Error("Missing sender settings");
  const value = JSON.stringify(Ed25519KeyIdentity.generate());
  const principal = Ed25519KeyIdentity.fromJSON(value).getPrincipal().toText();
  const digest = createHash("sha256").update(value).digest("hex");
  // Preserve the public binding even when a network timeout makes the write ambiguous.
  console.log("Candidate public mail principal", principal);
  await call({ method: "POST", body: JSON.stringify([{ name, value }]) });
  const saved = await list();
  if (saved.find(s => s.name === name)?.value !== digest || saved.some(s => s.name === "IGNITE_MAIL_RELEASE"))
    throw Error("Unverified storage");
  return principal;
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  try {
    console.log("Verified public mail principal", await provision(process.env.SUPABASE_ACCESS_TOKEN));
  } catch {
    console.error("Provisioning stopped. Check operator access, existing names and the secret digest before retrying.");
    process.exitCode = 1;
  }
}
