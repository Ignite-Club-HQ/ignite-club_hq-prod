import { createHash } from "node:crypto";
import { Actor, HttpAgent } from "@icp-sdk/core/agent";

const target = "cxazs-kaaaa-aaac5-aaerq-cai";
const host = "https://s53an-5aaaa-aaac5-aaaaa-cai.icp.net";
const idl = ({ IDL: I }) => I.Service({
  reminder_delivery: I.Func([I.Text], [I.Opt(I.Record({
    key: I.Text, address: I.Text, late: I.Bool,
  }))], ["query"]),
  contact_delivery: I.Func([I.Text], [I.Opt(I.Record({
    id: I.Text, address: I.Text, code: I.Text,
  }))], ["query"]),
});

async function resolveTicket(ticket) {
  const agent = await HttpAgent.create({ host, verifyQuerySignatures: true, retryTimes: 0 });
  const actor = Actor.createActor(idl, { agent, canisterId: target });
  return ticket.length === 64 ? actor.reminder_delivery(ticket) : actor.contact_delivery(ticket);
}

// Never accept an address, code, message or actor location from the HTTP caller.
export async function contact(req, get, resolve = resolveTicket, send = fetch) {
  const sender = get("ICP_EMAIL_FROM") || get("WELCOME_EMAIL_FROM") || "Ignite Dev <support@igniteclubhq.app>";
  if (get("SUPABASE_URL") !== "https://ecsdwrarzfexssxtrymj.supabase.co" ||
      !get("RESEND_API_KEY")) return 503;
  if (!req.body || req.headers.get("content-type") !== "text/plain") return 400;
  const buf = new Uint8Array(64);
  let n = 0;
  for await (const chunk of req.body) {
    if (n + chunk.length > 64) return 400;
    buf.set(chunk, n);
    n += chunk.length;
  }
  const ticket = new TextDecoder().decode(buf.subarray(0,n));
  const reminder = /^[a-f0-9]{64}$/.test(ticket);
  if (!reminder && !/^[a-f0-9]{32}$/.test(ticket)) return 400;
  if (reminder && get("IGNITE_DEV_REQUEST_REMINDERS") !== "1") return 503;
  const [job] = await resolve(ticket);
  if (!job) return 403;
  const { id, address, code } = job;
  if (reminder) {
    if (!/^[1-9][0-9]{0,2}-[1-9][0-9]*$/.test(job.key) || typeof job.late !== "boolean" ||
        !address || address !== get("IGNITE_DEV_REMINDER_RECIPIENT") ||
        !/^[a-zA-Z0-9._%+-]+@[a-zA-Z0-9.-]+\.[a-zA-Z]{2,}$/.test(address)) return 403;
  } else if (!/^[1-9][0-9]{0,2}$/.test(id) || !/^[a-f0-9]{32}$/.test(code) ||
      address.length > 254 || !/^[a-zA-Z0-9._%+-]+@[a-zA-Z0-9.-]+\.[a-zA-Z]{2,}$/.test(address)) return 422;
  // Replicated deliveries and ambiguous transport failures share one provider key.
  const key = createHash("sha256").update(target + ":" + (reminder ? "request:" + job.key + ":" + job.late : ticket)).digest("hex");
  const options = {
    method: "POST", redirect: "error",
    headers: {
      Authorization: "Bearer " + get("RESEND_API_KEY"),
      "Content-Type": "application/json", "Idempotency-Key": key,
    },
    body: JSON.stringify(reminder ? {
      from: sender, to: [address],
      subject: job.late ? "[DEV] Sponsorship request past its due date" : "[DEV] Sponsorship request due soon",
      text: "A test sponsorship request is waiting for review. No payment has been taken. " +
        "Sign in to review or decline it, or turn off request reminders.\n" +
        "https://cchi7-liaaa-aaac5-aaesa-cai.icp.net/business/preview/sponsor/",
    } : {
      from: sender, to: [address],
      subject: "[DEV] Verify your Ignite business contact",
      text: "Confirm your Dev business email within 15 minutes. Sign in with the same Internet Identity.\n" +
        "https://cchi7-liaaa-aaac5-aaesa-cai.icp.net/business/preview/sponsor/#verify=" + id + "." + code +
        "\n\nAlternatively, enter this code for business #" + id + " in the Ignite business workspace within 15 minutes.\n\n" +
        code + "\n\nIf you did not request this, ignore this message.",
    }),
  };
  for (let attempt = 0; attempt < 2; attempt++) {
    try {
      const res = await send("https://api.resend.com/emails", { ...options, signal: AbortSignal.timeout(5000) });
      if (res.ok) return (await res.json()).id ? 204 : 503;
      // Only record a fixed category and HTTP status. Never log provider text.
      const detail = await res.json().catch(() => null);
      const message = typeof detail?.message === "string" ? detail.message : "";
      const reason = /domain.*not verified/i.test(message) ? "unverified-domain"
        : /testing emails/i.test(message) ? "test-restriction"
        : /api key/i.test(message) ? "api-key"
        : /from.*field/i.test(message) ? "sender-format"
        : "provider-rejection";
      console.warn("Dev business mail", res.status, reason);
      if (res.status < 500) return 503;
    } catch { console.warn("Dev business mail transport error"); }
  }
  return 503;
}
