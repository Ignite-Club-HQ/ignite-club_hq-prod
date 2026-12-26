// Turns the live build (dist-live) into the folder the ICP frontend canister
// serves (dist-canister): index.html entry, SPA fallback (_redirects) and the
// security/cache headers Netlify used to apply (_headers). Read by the
// @dfinity/static-site recipe; see deploy/frontend/icp.yaml.
import { cpSync, existsSync, mkdirSync, rmSync, writeFileSync, copyFileSync, readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { reviewedDevGroup2Canisters, reviewedDevAssistantBaseCanisters } from "../../scripts/group2-mcp-discovery.mjs";
import { PROD_MEMBER_II_ORIGIN, DEV_FRONTEND_II_CANISTER, alternativeOriginsForBuild, derivationOriginForBuild } from "./iiOriginPolicy.mjs";

const root = fileURLToPath(new URL("..", import.meta.url));
// Lovable preview/Publish addresses sign in as the OpenCloud DEV website once routing is switched on.
const OPENCLOUD_DEV_WEB_ORIGINS = [
  'https://cchi7-liaaa-aaac5-aaesa-cai.icp.net', // Dev club portal, owned by the Dev engine operator
  'https://ignite-club-launchpad.lovable.app',
  'https://id-preview--07e3017a-fabc-4c96-a9eb-f9d29146ffa6.lovable.app',
  'https://project--07e3017a-fabc-4c96-a9eb-f9d29146ffa6.lovable.app',
  'https://project--07e3017a-fabc-4c96-a9eb-f9d29146ffa6-dev.lovable.app',
];
const engineBuild = ['opencloud-dev', 'opencloud-prod'].includes(process.env.IGNITE_LIVE_OPENCLOUD_ENV);
if (process.env.IGNITE_LIVE_OPENCLOUD_ENV && !engineBuild) throw Error('Unknown OpenCloud environment');
const src = process.env.IGNITE_CANISTER_SOURCE_DIR || `${root}dist-live`;
const out = process.env.IGNITE_CANISTER_OUTPUT_DIR || `${root}dist-canister`;
if (engineBuild && (!process.env.FRONTEND_CANISTER_ID || !process.env.IGNITE_LIVE_OPENCLOUD_IDS_JSON ||
    !process.env.IGNITE_LIVE_ICP_CANISTER_IDS_JSON || !process.env.IGNITE_CANISTER_OUTPUT_DIR)) throw Error('Complete isolated OpenCloud artifact configuration required');
if (!existsSync(src)) throw new Error("dist-live missing — run `npm run build:live` first");

rmSync(out, { recursive: true, force: true });
cpSync(src, out, { recursive: true });
rmSync(`${out}/bundle-analysis.html`, { force: true });
rmSync(`${out}/bundle-analysis.json`, { force: true });
if (!existsSync(`${out}/index.html`)) copyFileSync(`${out}/live-index.html`, `${out}/index.html`);

// Missing hashed files must 404, never get index.html: old tabs would run HTML
// as JavaScript ("Unexpected token '<'") instead of failing cleanly and
// reloading once (src/lib/chunkRecovery.ts).
writeFileSync(`${out}/asset-not-found.txt`, "Not found\n");
writeFileSync(`${out}/_redirects`, "/assets/*  /asset-not-found.txt  404\n/*  /index.html  200\n");

// Every address of this canister signs in to Internet Identity as
// https://<id>.icp0.io (see resolveDerivationOriginFor in
// src/live/internetIdentityAuth.ts), so the canonical address must list the
// others here — otherwise icp.net and icp0.io give one person two identities.
// PROD builds must name their own frontend canister: the DEV default here
// once leaked into PROD's sign-in and AI-agent discovery files.
const isProdBuild = !engineBuild && process.env.IGNITE_FRONTEND_ENV === "prod";
const engineProd = process.env.IGNITE_LIVE_OPENCLOUD_ENV === 'opencloud-prod';
if (isProdBuild && !process.env.FRONTEND_CANISTER_ID) {
  throw new Error("FRONTEND_CANISTER_ID is required for PROD frontend builds");
}
const frontendCanisterId = process.env.FRONTEND_CANISTER_ID || DEV_FRONTEND_II_CANISTER;
mkdirSync(`${out}/.well-known`, { recursive: true });
writeFileSync(
  `${out}/.well-known/ii-alternative-origins`,
  JSON.stringify(
    {
      alternativeOrigins: engineProd ? alternativeOriginsForBuild({ isProdBuild: true, frontendCanisterId }) : engineBuild ? [`https://${frontendCanisterId}.icp.net`, ...(process.env.IGNITE_LIVE_OPENCLOUD_ENV === 'opencloud-dev' ? OPENCLOUD_DEV_WEB_ORIGINS : [])] : alternativeOriginsForBuild({ isProdBuild, frontendCanisterId }),
    },
    null,
    2,
  ) + "\n",
);

// Phones sign in by sending the whole page to Internet Identity and back
// (see shouldUseRedirectSignIn in src/live/internetIdentityAuth.ts). II only
// returns to an address listed here, matched exactly, for each canister host.
const callbackHosts = engineBuild ? ['icp.net'] : ["icp0.io", "raw.icp0.io", "icp.net", "raw.icp.net", "ic0.app", "raw.ic0.app"];
writeFileSync(
  `${out}/.well-known/ii-auth-callbacks`,
  JSON.stringify({ callbacks: callbackHosts.flatMap((h) => ["/auth", "/native-sign-in.html", "/native-sign-in"].map((p) => `https://${frontendCanisterId}.${h}${p}`)).concat((isProdBuild || engineProd) ? ["/auth", "/native-sign-in.html", "/native-sign-in"].map((p) => `${PROD_MEMBER_II_ORIGIN}${p}`) : []) }, null, 2) + "\n",
);

// ICP MCP Layer 1 (required): the canister manifest AI agents use to
// discover this app (docs.internetcomputer.org/guides/frontends/
// service-discoverability). Served as real JSON at the extensionless path;
// real files win over the /* SPA rewrite on the static-site recipe.
// Canister IDs come from the same sources the app itself uses: the
// IGNITE_LIVE_ICP_CANISTER_IDS_JSON build env, falling back to the deployed
// mainnet ID table committed at deploy/mainnet/.icp/data/mappings/ic.ids.json.

const CANISTER_ROLES = {
  club_domain: ["clubs", "Clubs, teams, memberships and role grants. Call getApiDoc() first."],
  events_domain: ["events", "Club/team events, RSVPs, attendance and fixtures. Call getApiDoc() first."],
  messaging_domain: ["messaging", "Club/team conversations and messages; participant-scoped."],
  vault_domain: ["vault", "Club file vault: folders, files and backups; role-scoped."],
  competition_domain: ["competitions", "Competitions, seasons, matches and public competition pages."],
  notification_queue: ["notifications", "Per-account notification inbox; reads are owner-only."],
  insights_domain: ["insights", "Club engagement analytics; club-admin scoped."],
  mini_league_domain: ["mini-leagues", "Mini leagues, sessions, players and duties."],
  club_points_domain: ["rewards", "Club points, leaderboards and rewards."],
  media_metadata: ["media", "Media asset metadata, galleries, reactions and comments."],
  media_blob_store: ["media-blobs", "Encrypted media blob storage; serves ciphertext only."],
  pii_access_control: ["pii-access", "Encrypted PII access control and vetKey derivation grants."],
  identity_access: ["identity", "Account/principal binding, profiles and entitlements."],
  secret_workload_identity: ["workload-identity", "Internal workload secrets; governor-only."],
  migration_coordinator: ["migration", "Backend migration coordination; public status only."],
  shard_router: ["shard-router", "Internal shard routing."],
  timer_jobs: ["timer-jobs", "Internal scheduled jobs."],
  placement_registry: ["placement", "Internal placement registry."],
};

function loadCanisterIds() {
  if (process.env.IGNITE_LIVE_ICP_CANISTER_IDS_JSON) {
    return JSON.parse(process.env.IGNITE_LIVE_ICP_CANISTER_IDS_JSON);
  }
  const tablePath = `${root}../deploy/mainnet/.icp/data/mappings/ic.ids.json`;
  if (existsSync(tablePath)) return JSON.parse(readFileSync(tablePath, "utf8"));
  return {};
}

const canisterIds = loadCanisterIds();

// The ICP MCP connector permits calls only to canisters listed in this
// discoverability manifest. The shared canister table does not include Group 2.
// Enabled by default only for the reviewed, fixed DEV frontend identity. This
// publishes addresses, not authorisation: the canisters must still enforce
// caller-scoped access, and club creation must first pass shard_router placement.
function devGroup2Discovery() {
  if (engineBuild) return [];
  if (isProdBuild || frontendCanisterId !== DEV_FRONTEND_II_CANISTER ||
      process.env.IGNITE_MCP_DEV_GROUP2_DISCOVERY === "0") return [];
  return reviewedDevGroup2Canisters({
    sharedIds: canisterIds,
    frontendId: frontendCanisterId,
    // Separate, exact DEV-only pin: the owner-approved main frontend release
    // workflow now persists this opt-in across automatic deployments. Local
    // builds remain off by default and PROD/pinned-other frontends fail closed.
    includeChildNamePii: process.env.IGNITE_MCP_DEV_GROUP2_CHILD_PII_DISCOVERY === "1",
  });
}

const manifest = {
  version: "1.0.0",
  canisters: [
    { id: frontendCanisterId, name: "frontend", role: "the frontend" },
    // The PROD artifact/manifest is a separate release and is unchanged.
    // DEV MCP discovery only advertises the reviewed caller-facing services;
    // privileged workload, migration and worker canisters remain outside the manifest.
    ...(engineBuild ? Object.entries(JSON.parse(process.env.IGNITE_LIVE_OPENCLOUD_IDS_JSON)).filter(([key]) =>
      key !== 'frontend' && !['secret_workload_identity', 'migration_coordinator', 'placement_registry'].includes(key)) :
      isProdBuild ? Object.entries(canisterIds) : reviewedDevAssistantBaseCanisters(canisterIds))
      .map(([key, id]) => {
        const [role, description] = CANISTER_ROLES[key.replace(/^g[0-9]+_/, '')] ?? [key, undefined];
        const name = engineBuild ? key : role;
        return description ? { id, name, role: "backend", description } : { id, name, role: "backend" };
      }),
    ...(engineProd && frontendCanisterId === "f7fgd-eiaaa-aaac5-aaeaa-cai" &&
      canisterIds.identity_access === "fyeax-jqaaa-aaac5-aaeaq-cai"
      ? [{id: "cqb7g-hyaaa-aaac5-aaera-cai", name: "business_domain", role: "backend", description: "Reviewed club sponsorship packages and placements."}] : []),
    ...(process.env.IGNITE_LIVE_OPENCLOUD_ENV === "opencloud-dev" &&
      frontendCanisterId === "h2knm-vaaaa-aaac5-aadqa-cai" &&
      canisterIds.identity_access === "h5lly-yyaaa-aaac5-aadqq-cai"
      ? [{id: "cxazs-kaaaa-aaac5-aaerq-cai", name: "business_domain", role: "backend", description: "Dev sponsorship preview for authorised testers."}] : []),
    ...devGroup2Discovery(),
  ],
};
writeFileSync(`${out}/.well-known/ic-architecture`, JSON.stringify(manifest, null, 2) + "\n");

// ICP MCP Layer 5: every address of this canister derives Internet Identity
// principals against the canonical icp0.io origin (see
// resolveDerivationOriginFor in src/live/internetIdentityAuth.ts), so agents
// must request derivations for that origin to get the user's real principal.
// PROD members sign in on igniteclubhq.app (it derives as itself), so PROD
// agents must request that identity, not the canister's, or they see an
// empty account. Website/phone sign-in is unchanged.
writeFileSync(
  `${out}/.well-known/ii-derivation-origin`,
  `${engineProd ? PROD_MEMBER_II_ORIGIN : engineBuild ? `https://${frontendCanisterId}.icp.net` : derivationOriginForBuild({ isProdBuild, frontendCanisterId })}\n`,
);

// The canister must reach the same database the bundle was built against
// (DEV or PROD); a hardcoded DEV host blocked PROD routing/auth reads.
const supabaseOrigin = new URL(
  process.env.IGNITE_LIVE_SUPABASE_URL || "https://ecsdwrarzfexssxtrymj.supabase.co",
).origin;
const supabaseWs = supabaseOrigin.replace(/^https:/, "wss:");

const csp = [
  "default-src 'none'",
  // Permit reviewed WASM compilation on the two encrypted-DM deployments
  // (OpenCloud DEV and PROD). This does not allow JavaScript eval.
  engineBuild
    ? "script-src 'self' 'wasm-unsafe-eval'" : "script-src 'self'",
  "style-src 'self' 'unsafe-inline'",
  "img-src 'self' data: blob: https:",
  "font-src 'self'",
  `connect-src 'self' https://api.giphy.com ${supabaseOrigin} ${supabaseWs} ${engineBuild ? process.env.IGNITE_LIVE_ICP_HOST : 'https://icp-api.io https://*.icp0.io https://*.ic0.app'} https://*.icp.net https://id.ai https://api.country.is https://photon.komoot.io`,
  "frame-src https://id.ai https://www.google.com https://www.youtube.com",
  "object-src 'none'",
  "worker-src 'self'",
  "base-uri 'none'",
  "form-action 'none'",
  `media-src 'self' blob: ${supabaseOrigin}`,
].join("; ");

// Cache-Control must never come from "/*": rules merge, so hashed /assets/*
// files were served "no-cache, public, max-age=31536000, immutable". Only the
// HTML entry points (SPA fallback serves /index.html) and sign-in files
// revalidate; hashed assets are immutable.
writeFileSync(
  `${out}/_headers`,
  `/*
  X-Frame-Options: DENY
  X-Content-Type-Options: nosniff
  Referrer-Policy: no-referrer
  Content-Security-Policy: ${csp}

/index.html
  Cache-Control: no-cache

/live-index.html
  Cache-Control: no-cache

/native-sign-in.html
  Cache-Control: no-cache

/native-sign-in.js
  Cache-Control: no-cache

/.well-known/*
  Cache-Control: no-cache

/.well-known/ii-alternative-origins
  Access-Control-Allow-Origin: *
  Content-Type: application/json

/.well-known/ii-auth-callbacks
  Access-Control-Allow-Origin: *
  Content-Type: application/json

/.well-known/ic-architecture
  Access-Control-Allow-Origin: *
  Content-Type: application/json

/.well-known/ii-derivation-origin
  Access-Control-Allow-Origin: *
  Content-Type: text/plain

/assets/*
  Cache-Control: public, max-age=31536000, immutable
`,
);
console.log("dist-canister ready");
