import { createHash } from "node:crypto";
import { Actor, HttpAgent } from "@icp-sdk/core/agent";

const target = "cqb7g-hyaaa-aaac5-aaera-cai";
const host = "https://s53an-5aaaa-aaac5-aaaaa-cai.icp.net";
const idl = ({ IDL: I }) => I.Service({
  contact_delivery: I.Func([I.Text], [I.Opt(I.Record({
    id: I.Text, address: I.Text, code: I.Text,
  }))], ["query"]),
});

async function resolveTicket(ticket) {
  const agent = await HttpAgent.create({ host, verifyQuerySignatures: true, retryTimes: 0 });
  return Actor.createActor(idl, { agent, canisterId: target }).contact_delivery(ticket);
}

// Never accept an address, code, message or actor location from the HTTP caller.
export async function contact(req, get, resolve = resolveTicket, send = fetch) {
  if (get("SUPABASE_URL") !== "https://yabcfiuntwqjwvschnji.supabase.co" ||
      get("IGNITE_MAIL_RELEASE") !== target ||
      !get("RESEND_API_KEY") || !get("ICP_EMAIL_FROM")) return 503;
  if (!req.body || req.headers.get("content-type") !== "text/plain") return 400;
  const buf = new Uint8Array(32);
  let n = 0;
  for await (const chunk of req.body) {
    if (n + chunk.length > 32) return 400;
    buf.set(chunk, n);
    n += chunk.length;
  }
  const ticket = new TextDecoder().decode(buf);
  if (!/^[a-f0-9]{32}$/.test(ticket)) return 400;
  const [job] = await resolve(ticket);
  if (!job) return 403;
  const { id, address, code } = job;
  if (!/^[1-9][0-9]{0,2}$/.test(id) || !/^[a-f0-9]{32}$/.test(code) ||
      address.length > 254 || !/^[a-zA-Z0-9._%+-]+@[a-zA-Z0-9.-]+\.[a-zA-Z]{2,}$/.test(address)) return 422;
  // Replicated deliveries and ambiguous transport failures share one provider key.
  const key = createHash("sha256").update(target + ":" + ticket).digest("hex");
  const options = {
    method: "POST", redirect: "error",
    headers: {
      Authorization: "Bearer " + get("RESEND_API_KEY"),
      "Content-Type": "application/json", "Idempotency-Key": key,
    },
    body: JSON.stringify({
      from: get("ICP_EMAIL_FROM"), to: [address],
      subject: "Verify your Ignite business contact",
      text: "Confirm your work email within 15 minutes. Use the same Internet Identity you registered with.\n\n" +
        "https://igniteclubhq.com/business#verify=" + id + "." + code + "\n\n" +
        "Or enter this code for business #" + id + " in the Ignite business workspace within 15 minutes.\n\n" +
        code + "\n\nIf you did not request this, ignore this message.",
    }),
  };
  for (let attempt = 0; attempt < 2; attempt++) {
    try {
      const res = await send("https://api.resend.com/emails", { ...options, signal: AbortSignal.timeout(5000) });
      if (res.ok) return (await res.json()).id ? 204 : 503;
      if (res.status < 500) return 503;
    } catch { /* Retry once with the same idempotency key. */ }
  }
  return 503;
}
