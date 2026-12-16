import { hasInternetIdentitySessionStored, isIcpProviderMounted, isSignedInWithEmail, readAuthChoice, resolveAuthBackend } from "./authBackendMode";
import { getActiveSupabaseTarget } from "./targetRegistry";

export const ICP_FALLBACK_BLOCKED_EVENT = "ignite:icp-fallback-blocked";

/** No SDK imports: this guard also runs before the app's first render. */
export function strictIcpActive(): boolean {
  if (isSignedInWithEmail()) return false;
  // An explicitly selected, mounted email screen may authenticate another
  // account without deleting the saved II delegation. This is a provider
  // switch, not a fallback: mounted/restoring ICP remains blocked.
  if (!isIcpProviderMounted() && readAuthChoice() === "supabase") return false;
  return isIcpProviderMounted() || hasInternetIdentitySessionStored() || readAuthChoice() === "icp" || resolveAuthBackend() === "icp";
}

export function reportBlockedFallback(label: string): Error {
  const message = `ICP testing blocked a Supabase fallback: ${label}.`;
  // Labels contain only service/table names, never URLs, filters or payloads.
  if (typeof window !== "undefined") window.dispatchEvent(new CustomEvent(ICP_FALLBACK_BLOCKED_EVENT, { detail: message }));
  return new Error(message);
}

function requestUrl(input: RequestInfo | URL): URL | null {
  try {
    return new URL(typeof input === "string" ? input : input instanceof URL ? input.href : input.url,
      typeof window === "undefined" ? "http://localhost" : window.location.origin);
  } catch { return null; }
}

function supabaseDestination(url: URL): boolean {
  if (url.hostname.endsWith(".supabase.co") || url.hostname.endsWith(".supabase.in")) return true;
  try { return url.origin === new URL(getActiveSupabaseTarget().url).origin; } catch { return false; }
}

async function externalException(url: URL, method: string, input: RequestInfo | URL, init?: RequestInit): Promise<boolean> {
  // Stored file bytes (including existing upload/delete transports) are an
  // approved boundary. Database metadata and Storage inventory are not.
  if (["GET", "HEAD", "POST", "PUT", "DELETE"].includes(method)
      && /^\/storage\/v1\/object\//.test(url.pathname)
      && !/^\/storage\/v1\/object\/(list|info)\//.test(url.pathname)) return true;
  if ((method === "GET" || method === "HEAD") && /^\/storage\/v1\/render\/image\//.test(url.pathname)) return true;
  if (method !== "POST") return false;
  const endpoint = url.pathname;
  // Public invitation previews: an invitation link does not say which sign-in
  // system owns it, so the email-club lookup must be askable from secure
  // sign-in too. Anonymous only (the public key, never a member session), one
  // bearer token in, one invitation preview out. Not a data fallback.
  const inviteRead = /^\/rest\/v1\/rpc\/(get_team_invite_by_token|get_pending_invite_by_token|resolve_invite_short_code)$/.exec(endpoint);
  if (inviteRead) {
    if (url.search !== "") return false;
    let anonKey: string;
    try { anonKey = getActiveSupabaseTarget().anonKey; } catch { return false; }
    const headers = new Headers(init?.headers ?? (input instanceof Request ? input.headers : undefined));
    if (headers.get("authorization") !== `Bearer ${anonKey}`) return false;
    const raw = init?.body ?? (input instanceof Request ? await input.clone().text() : undefined);
    if (typeof raw !== "string") return false;
    try {
      const parsed: unknown = JSON.parse(raw);
      if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) return false;
      const arg = inviteRead[1] === "resolve_invite_short_code" ? "_code" : "_token";
      const value = (parsed as Record<string, unknown>)[arg];
      return Object.keys(parsed).length === 1 && typeof value === "string" && value.length > 0 && value.length <= 256;
    } catch { return false; }
  }
  // Country interest: someone whose country is not open yet has no club data
  // on either system. One anonymous, fixed-shape write to the interest list;
  // nothing is read back. Not a data fallback.
  if (endpoint === "/rest/v1/rpc/register_country_interest") {
    if (url.search !== "") return false;
    let anonKey: string;
    try { anonKey = getActiveSupabaseTarget().anonKey; } catch { return false; }
    const headers = new Headers(init?.headers ?? (input instanceof Request ? input.headers : undefined));
    if (headers.get("authorization") !== `Bearer ${anonKey}`) return false;
    const raw = init?.body ?? (input instanceof Request ? await input.clone().text() : undefined);
    if (typeof raw !== "string" || raw.length > 1024) return false;
    try {
      const parsed: unknown = JSON.parse(raw);
      if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) return false;
      const body = parsed as Record<string, unknown>;
      const keys = ["_email", "_name", "_country", "_account_ref"];
      const optionalText = (value: unknown, max: number) => value === null || (typeof value === "string" && value.length <= max);
      return Object.keys(body).length === keys.length && keys.every(key => Object.prototype.hasOwnProperty.call(body, key))
        && typeof body._email === "string" && body._email.length >= 3 && body._email.length <= 254
        && typeof body._country === "string" && /^[A-Z]{2}$/.test(body._country)
        && optionalText(body._name, 80) && optionalText(body._account_ref, 80);
    } catch { return false; }
  }
   if (endpoint !== "/functions/v1/verify-iap-receipt-icp" && endpoint !== "/functions/v1/send-welcome-email-icp" && endpoint !== "/functions/v1/send-feedback-email") return false;
  let body: Record<string, unknown>;
  try {
    const raw = init?.body ?? (input instanceof Request ? await input.clone().text() : undefined);
    if (typeof raw !== "string") return false;
    const parsed: unknown = JSON.parse(raw);
    if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) return false;
    body = parsed as Record<string, unknown>;
  } catch { return false; }
  if (endpoint === "/functions/v1/send-feedback-email") {
    const keys = ["type", "title", "description", "userEmail", "userName"];
    return url.search === "" && Object.keys(body).length === keys.length
      && keys.every(key => Object.prototype.hasOwnProperty.call(body, key))
      && ["bug", "feature_request", "other"].includes(String(body.type))
      && typeof body.title === "string" && body.title.trim().length > 0 && body.title.length <= 256
      && (body.description === null || (typeof body.description === "string" && body.description.length <= 16000))
      && (body.userEmail === null || (typeof body.userEmail === "string" && body.userEmail.length <= 320))
      && typeof body.userName === "string" && body.userName.length <= 256;
  }
  if (endpoint === "/functions/v1/send-welcome-email-icp") {
    // Token-only verified delivery boundary; this does not enable the deferred worker.
    return url.search === "" && Object.keys(body).length === 1 && typeof body.token === "string" && body.token.length > 0;
  }
  if (url.search === "?job=push-kick") return Object.keys(body).length === 0;
  if (url.search !== "") return false;
  const keys = ["principal", "product_id", "transaction_id", "receipt_data"];
  return Object.keys(body).length === keys.length && keys.every(key => typeof body[key] === "string" && (body[key] as string).length > 0);
}

export async function assertStrictIcpRequest(input: RequestInfo | URL, init?: RequestInit): Promise<void> {
  if (!strictIcpActive()) return;
  const url = requestUrl(input);
  if (!url || !supabaseDestination(url)) return;
  const method = (init?.method ?? (input instanceof Request ? input.method : "GET")).toUpperCase();
  if (await externalException(url, method, input, init)) return;
  const parts = url.pathname.split("/");
  const rawName = parts[3] === "rpc" ? `rpc ${parts[4] ?? ""}`.trim() : parts[3];
  const name = /^[a-zA-Z0-9_ -]+$/.test(rawName ?? "") ? rawName : "request";
  const label = url.pathname.startsWith("/rest/v1/") ? `data ${name}`
    : url.pathname.startsWith("/functions/v1/") ? `action ${name}`
    : url.pathname.startsWith("/auth/v1/") ? "email authentication"
    : url.pathname.startsWith("/storage/v1/") ? "file storage mutation" : "unapproved request";
  throw reportBlockedFallback(label);
}

let installed = false;
export function installStrictIcpTransport(): void {
  if (installed || typeof window === "undefined") return;
  installed = true;
  const original = window.fetch.bind(window);
  window.fetch = async (input, init) => {
    await assertStrictIcpRequest(input, init);
    return original(input, init);
  };
}