import { Actor, HttpAgent } from 'npm:@icp-sdk/core@5/agent';
import { Ed25519KeyIdentity } from 'npm:@icp-sdk/core@5/identity';
import { IDL as CandidIDL } from 'npm:@icp-sdk/core@5/candid';
import { corsHeaders } from 'npm:@supabase/supabase-js@2/cors';
import { createNativeQueueAuthority, type NativeQueueActor } from './authority.ts';
import { deliverReservedNativePush } from './delivery.ts';
import { createNativeFcmTransport } from './fcm.ts';
import { nativeSenderSigningSeed } from './signing.ts';
import { runNativePushQueues } from './drain.ts';

// The project determines the exact queue/host pairs. Wake-ups carry no
// notification data and a queue must commission this function's signer.
const ICP_HOST = 'https://icp-api.io';
const OPEN_CLOUD_DEV_HOST = 'https://s53an-5aaaa-aaac5-aaaaa-cai.icp.net';
const TARGETS: Record<string, Array<{ canisterId: string; host: string }>> = {
  'https://ecsdwrarzfexssxtrymj.supabase.co': [
    { canisterId: 'jfcdq-yiaaa-aaaal-qxloa-cai', host: ICP_HOST },
    { canisterId: 'gxejc-2iaaa-aaac5-aadxq-cai', host: OPEN_CLOUD_DEV_HOST },
    { canisterId: 'fouiy-qaaaa-aaac5-aad6a-cai', host: OPEN_CLOUD_DEV_HOST },
  ],
  'https://yabcfiuntwqjwvschnji.supabase.co': [
    { canisterId: 'w263o-3aaaa-aaaai-ayesq-cai', host: ICP_HOST },
    { canisterId: 'zu4gk-vqaaa-aaaal-qxp5a-cai', host: ICP_HOST },
    { canisterId: 'eslcn-laaaa-aaac5-aaehq-cai', host: OPEN_CLOUD_DEV_HOST },
    { canisterId: 'hl3dx-biaaa-aaac5-aaeoa-cai', host: OPEN_CLOUD_DEV_HOST },
  ],
};
const HOST = Deno.env.get('SUPABASE_URL') ?? '';
const QUEUES = TARGETS[HOST];

const reply = (status: number, body: unknown) => new Response(JSON.stringify(body), {
  status, headers: { ...corsHeaders, 'Content-Type': 'application/json' },
});

const factory = ({ IDL }: { IDL: typeof CandidIDL }) => {
  const row = IDL.Record({ receipt: IDL.Text, user: IDL.Text, token: IDL.Text, platform: IDL.Text,
    notification_id: IDL.Text, kind: IDL.Text, related_id: IDL.Opt(IDL.Text), scope: IDL.Text, key: IDL.Text, body: IDL.Text,
    private_preview: IDL.Opt(IDL.Record({ binding: IDL.Text, payload: IDL.Text })) });
  return IDL.Service({
    native_push_configuration: IDL.Func([], [IDL.Record({ worker: IDL.Opt(IDL.Principal), queue: IDL.Principal, enabled: IDL.Bool })], ['query']),
    request_native_push_continuation: IDL.Func([], [IDL.Variant({ Ok: IDL.Null, Err: IDL.Text })], []),
    reserve_native_push: IDL.Func([], [IDL.Variant({ Ok: IDL.Opt(row), Err: IDL.Text })], []),
    settle_native_push: IDL.Func([IDL.Text, IDL.Text], [IDL.Variant({ Ok: IDL.Null, Err: IDL.Text })], []),
  });
};

let running = false;
let rerun = false;

Deno.serve(async (req) => {
  if (req.method === 'OPTIONS') return new Response('ok', { headers: corsHeaders });
  if (!QUEUES) return reply(403, { error: 'Unknown project' });
  const secret = (Deno.env.get('IGNITE_DEV_ICP_PUSH_SENDER_SEED') || Deno.env.get('IGNITE_DEV_ICP_NATIVE_SENDER_KEY'));
  if (!secret) return reply(503, { error: 'Sender identity unavailable' });
  try {
    const identity = Ed25519KeyIdentity.fromSecretKey(await nativeSenderSigningSeed(secret));
    const self = identity.getPrincipal();
    type Raw = {
      native_push_configuration(): Promise<{ worker: [] | [{ toText(): string }]; enabled: boolean }>;
      request_native_push_continuation(): Promise<{ Ok: null } | { Err: string }>;
      reserve_native_push(): Promise<{ Ok: [] | [Record<string, unknown>] } | { Err: string }>;
      settle_native_push(r: string, o: string): Promise<{ Ok: null } | { Err: string }>;
    };
    const agents = new Map<string, ReturnType<typeof HttpAgent.create>>();
    const queues = await Promise.all(QUEUES.map(async ({ canisterId, host }) => {
      let agent = agents.get(host);
      if (!agent) {
        agent = HttpAgent.create({ host, identity, shouldSyncTime: false });
        agents.set(host, agent);
      }
      return { canisterId, raw: Actor.createActor(factory as never, { agent: await agent, canisterId }) as unknown as Raw };
    }));
    const configs = await Promise.all(queues.map(async (q) => {
      try { return (await q.raw.native_push_configuration()).worker[0]?.toText() === self.toText(); }
      catch { return false; }
    }));
    const active = queues.filter((_, i) => configs[i]);
    const commissioned = active.length > 0;
    // Public principal only, so the governor can record permission for it.
    if (req.method === 'GET' || !commissioned) return reply(200, { sender: self.toText(), commissioned,
      queues: queues.map((q, i) => ({ queue: q.canisterId, commissioned: configs[i] })) });
    // Reply to the wake-up at once so the ICP caller never times out mid-send;
    // a wake-up during a run asks that run to scan again before it stops.
    if (running) { rerun = true; return reply(202, { busy: true, rescan: true }); }
    running = true;
    rerun = false;
    const work = runNativePushQueues(active.map(({ canisterId, raw }) => ({
      runBatch: () => runDelivery(raw),
      async requestContinuation() {
        if ('Err' in await raw.request_native_push_continuation()) throw new Error('ICP continuation refused');
      },
      onDrain: report => console.log('Native sender run:', canisterId, JSON.stringify(report)),
      onError: (phase, error) => console.error('Native sender queue:', canisterId, phase,
        error instanceof Error ? error.message.slice(0, 200) : 'unknown'),
    })), () => {
      const requested = rerun;
      rerun = false;
      return requested;
    }, () => { running = false; });
    const runtime = (globalThis as { EdgeRuntime?: { waitUntil(p: Promise<unknown>): void } }).EdgeRuntime;
    if (runtime) { runtime.waitUntil(work); return reply(202, { started: true }); }
    await work;
    return reply(200, { started: true });
  } catch (error) {
    console.error('Native sender stopped:', error instanceof Error ? error.message.slice(0, 200) : 'unknown');
    return reply(500, { error: 'Sender stopped; alerts stay held on ICP' });
  }
});

type RawQueue = {
  reserve_native_push(): Promise<{ Ok: [] | [Record<string, unknown>] } | { Err: string }>;
  settle_native_push(r: string, o: string): Promise<{ Ok: null } | { Err: string }>;
};

async function runDelivery(raw: RawQueue) {
  {
    {
      const actor: NativeQueueActor = {
        async reserve_native_push() {
          const r = await raw.reserve_native_push();
          if ('Err' in r) return r;
          return { Ok: r.Ok.map(x => ({ ...x, related_id: x.related_id as string[], body: (x as { body?: string }).body ? [(x as { body: string }).body] : [] })) as never };
        },
        settle_native_push: (r, o) => raw.settle_native_push(r, o),
      };
      const send = createNativeFcmTransport({ supabaseUrl: HOST,
        serviceAccountJson: Deno.env.get('IGNITE_PROD_FCM_SERVICE_ACCOUNT_JSON') ?? '',
        lovableKey: Deno.env.get('LOVABLE_API_KEY') ?? '', connectionKey: Deno.env.get('FIREBASE_MESSAGING_API_KEY') ?? '' });
      return await deliverReservedNativePush(createNativeQueueAuthority(actor), send, 10);
    }
  }
}
