import config from "./connect-endpoint.json" with { type: "json" };
import {verifyPlatform} from "./platform.mjs";

// Operator ticket already consumed. No externally supplied URL, event set, account or secret.
export const secretName = "ignite_marketplace_connect_v1";
export async function provision(stripe, actor, store, create) {
  const status = await actor.marketplace_status();
  if (!status.production || status.open || (await actor.sandbox_queue()).length) return 409;
  await verifyPlatform(stripe);
  const prior = await store.read();
  const list = await stripe.webhookEndpoints.list({limit:100});
  if (list.has_more) return 409;
  const existing = list.data.filter(e=>e.url === config.url);
  if (prior) return existing.length===1 && valid(existing[0]) &&
    prior.endpoint===existing[0].id && validSecret(prior.secret) ? 204 : 409;
  if (existing.length) return 409;
  if (!create) return 202;
  const endpoint = await stripe.webhookEndpoints.create(config,
    {idempotencyKey:"ignite-marketplace-live-connect-v1"});
  if (!valid(endpoint) || !validSecret(endpoint.secret)) return 502;
  await store.write({endpoint:endpoint.id,secret:endpoint.secret});
  const saved = await store.read();
  return saved?.secret===endpoint.secret && saved.endpoint===endpoint.id ? 204 : 503;
}
function valid(e) {
  return /^we_[a-zA-Z0-9]+$/.test(e.id) && e.url===config.url && e.livemode===true &&
    e.status==="enabled" && e.enabled_events.length===config.enabled_events.length &&
    config.enabled_events.every(event=>e.enabled_events.includes(event));
}
export function validSecret(value) {
  return typeof value==="string" && /^whsec_[A-Za-z0-9]{16,}$/.test(value);
}
