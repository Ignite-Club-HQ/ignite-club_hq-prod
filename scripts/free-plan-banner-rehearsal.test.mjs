import assert from 'node:assert/strict';
import { test } from 'node:test';
import { createBannerRehearsal } from './free-plan-banner-rehearsal.mjs';

const home = {
  session: 'fixture-session', account: 'fixture-account', profile: 'fixture-adult',
  club: 'fixture-club', visit: 'fixture-home-visit', platform: 'android',
  placement: 'home', foreground: true, slotVisible: true,
};

const allowed = {
  enrolled: true, age: 'verified-adult', consent: 'permits-ad-requests',
  entitlement: 'confirmed-free', trial: false, activeTeams: 1, expiresAt: 1_100,
};

function deferred() {
  let resolve;
  const promise = new Promise((done) => { resolve = done; });
  return { promise, resolve };
}

function mockCreative() {
  return {
    mounted: 0,
    disposed: 0,
    mount(reportImpression) {
      this.mounted++;
      this.reportImpression = reportImpression;
    },
    dispose() {
      this.disposed++;
      this.reportImpression?.();
    },
  };
}

function harness(prepareBanner = async () => mockCreative()) {
  let time = 1_000;
  const events = [];
  const calls = [];
  const pending = new Map();
  const rehearsal = createBannerRehearsal({
    prepareBanner(request) {
      calls.push(request);
      return prepareBanner(request);
    },
    record: (event) => events.push(event),
    now: () => time,
    schedule(callback, delay) {
      const timer = Symbol();
      pending.set(timer, { callback, due: time + delay });
      return timer;
    },
    cancel: (timer) => pending.delete(timer),
  });

  return {
    ...rehearsal, calls, events, pending,
    clock(nextTime) { time = nextTime; },
    flushTimers() {
      for (const [timer, { callback, due }] of pending) {
        if (due > time) continue;
        pending.delete(timer);
        callback();
      }
    },
  };
}

const ineligibleContexts = [
  ['desktop', { platform: 'web' }],
  ['chat thread', { placement: 'chat-thread' }],
  ['media', { placement: 'media' }],
  ['events', { placement: 'events' }],
  ['background', { foreground: false }],
  ['slot outside the viewport', { slotVisible: false }],
  ['anonymous session', { account: '' }],
  ['unresolved profile', { profile: undefined }],
  ['unresolved selected club', { club: null }],
];

for (const [label, changes] of ineligibleContexts) {
  test(`no request for ${label}`, async () => {
    const run = harness();
    const ticket = run.setContext({ ...home, ...changes });
    assert.equal(ticket, null);
    await run.applyDecision(ticket, allowed);
    assert.deepEqual(run.calls, []);
  });
}

const ineligibleDecisions = [
  ['enrolment missing', { enrolled: undefined }],
  ['child profile', { age: 'child' }],
  ['supervised profile', { age: 'supervised' }],
  ['age unverified', { age: 'unknown' }],
  ['consent absent', { consent: undefined }],
  ['consent denied', { consent: 'denied' }],
  ['paid entitlement', { entitlement: 'paid' }],
  ['unresolved entitlement', { entitlement: 'loading' }],
  ['trial', { trial: true }],
  ['unknown trial status', { trial: undefined }],
  ['team count unresolved', { activeTeams: undefined }],
  ['no active team', { activeTeams: 0 }],
  ['three active teams', { activeTeams: 3 }],
  ['five active teams', { activeTeams: 5 }],
  ['expired decision', { expiresAt: 1_000 }],
  ['malformed expiry', { expiresAt: Infinity }],
];

for (const [label, changes] of ineligibleDecisions) {
  test(`no request for ${label}`, async () => {
    const run = harness();
    const ticket = run.setContext(home);
    await run.applyDecision(ticket, { ...allowed, ...changes });
    await run.applyDecision(ticket, allowed);
    assert.deepEqual(run.calls, []);
    assert.deepEqual(run.events, []);
  });
}

for (const platform of ['android', 'ios']) {
  test(`one ${platform} Home banner is requested, matched and recorded once`, async () => {
    const creative = mockCreative();
    const run = harness(async () => creative);
    const context = { ...home, platform };
    const ticket = run.setContext(context);

    await run.applyDecision(ticket, allowed);
    assert.equal(run.setContext({ ...context }), ticket);
    await run.applyDecision(ticket, allowed);
    assert.equal(run.calls.length, 1);
    assert.equal(creative.mounted, 1);
    assert.deepEqual(run.events.map(({ type }) => type), ['request', 'match']);
    creative.reportImpression();
    creative.reportImpression();
    assert.deepEqual(run.events, ['request', 'match', 'impression'].map((type) => ({
      platform, placement: 'home', type,
    })));
  });
}

test('a delayed decision cannot authorise a new slot even after returning to the same club', async () => {
  const run = harness();
  const original = run.setContext(home);
  run.setContext({ ...home, club: 'fixture-other-club' });
  const returned = run.setContext(home);
  await run.applyDecision(original, allowed);
  assert.deepEqual(run.calls, []);
  await run.applyDecision(returned, allowed);
  assert.equal(run.calls.length, 1);
});

test('a late adult decision cannot authorise the newly selected child profile', async () => {
  const run = harness();
  const adult = run.setContext(home);
  const child = run.setContext({ ...home, profile: 'fixture-child' });
  await run.applyDecision(adult, allowed);
  await run.applyDecision(child, { ...allowed, age: 'child' });
  assert.deepEqual(run.calls, []);
});

test('a late creative cannot replace the banner for a different eligible club', async () => {
  const late = deferred();
  const staleCreative = mockCreative();
  const newCreative = mockCreative();
  const banners = [late.promise, Promise.resolve(newCreative)];
  const run = harness(() => banners.shift());
  const first = run.applyDecision(run.setContext(home), allowed);
  await run.applyDecision(run.setContext({ ...home, club: 'fixture-other-club' }), allowed);
  assert.equal(run.calls[0].signal.aborted, true);
  late.resolve(staleCreative);
  await first;
  assert.equal(staleCreative.disposed, 1);
  assert.equal(staleCreative.mounted, 0);
  assert.equal(newCreative.mounted, 1);
  newCreative.reportImpression();
  assert.deepEqual(run.events.map(({ type }) => type), ['request', 'request', 'match', 'impression']);
});

test('pending work is discarded on a switch to a child profile, including late replies', async () => {
  const late = deferred();
  const creative = mockCreative();
  const run = harness(() => late.promise);
  const first = run.applyDecision(run.setContext(home), allowed);
  const child = run.setContext({ ...home, profile: 'fixture-child' });
  await run.applyDecision(child, { ...allowed, age: 'child' });
  late.resolve(creative);
  await first;
  assert.equal(run.calls.length, 1);
  assert.equal(run.calls[0].signal.aborted, true);
  assert.equal(creative.mounted, 0);
  assert.equal(creative.disposed, 1);
  assert.deepEqual(run.events.map(({ type }) => type), ['request']);
});

const retirementTriggers = [
  ['navigation', (run) => run.setContext({ ...home, placement: 'events' })],
  ['slot hidden', (run) => run.setContext({ ...home, slotVisible: false })],
  ['backgrounding', (run) => run.setContext({ ...home, foreground: false })],
  ['account switch', (run) => run.setContext({ ...home, account: 'fixture-other-account' })],
  ['session switch', (run) => run.setContext({ ...home, session: 'fixture-other-session' })],
  ['consent withdrawal', (run) => run.invalidate()],
  ['entitlement refresh', (run) => run.invalidate()],
];

for (const [label, retire] of retirementTriggers) {
  test(`an attached banner is immediately retired after ${label}`, async () => {
    const creative = mockCreative();
    const run = harness(async () => creative);
    const oldTicket = run.setContext(home);
    await run.applyDecision(oldTicket, allowed);
    retire(run);
    assert.equal(creative.disposed, 1);
    assert.equal(run.calls[0].signal.aborted, true);
    assert.equal(run.pending.size, 0);
    creative.reportImpression();
    await run.applyDecision(oldTicket, allowed);
    assert.deepEqual(run.events.map(({ type }) => type), ['request', 'match']);
  });
}

test('withdrawing consent during a load requires a fresh decision for the same visible slot', async () => {
  const late = deferred();
  const creative = mockCreative();
  const run = harness(() => late.promise);
  const oldTicket = run.setContext(home);
  const first = run.applyDecision(oldTicket, allowed);
  run.invalidate();
  const freshTicket = run.setContext(home);
  assert.notEqual(oldTicket, freshTicket);
  await run.applyDecision(oldTicket, allowed);
  await run.applyDecision(freshTicket, { ...allowed, consent: 'denied' });
  late.resolve(creative);
  await first;
  assert.equal(run.calls.length, 1);
  assert.equal(creative.mounted, 0);
  assert.equal(creative.disposed, 1);
});

test('expiry stops an attached banner even without a new context update', async () => {
  const creative = mockCreative();
  const run = harness(async () => creative);
  await run.applyDecision(run.setContext(home), allowed);
  run.clock(allowed.expiresAt);
  creative.reportImpression();
  run.flushTimers();
  assert.equal(creative.disposed, 1);
  assert.equal(run.calls[0].signal.aborted, true);
  assert.deepEqual(run.events.map(({ type }) => type), ['request', 'match']);
});

test('a creative resolved after expiry cannot mount while the expiry timer is waiting to run', async () => {
  const late = deferred();
  const creative = mockCreative();
  const run = harness(() => late.promise);
  const request = run.applyDecision(run.setContext(home), allowed);
  run.clock(allowed.expiresAt);
  late.resolve(creative);
  await request;
  run.flushTimers();
  assert.equal(creative.mounted, 0);
  assert.equal(creative.disposed, 1);
  assert.deepEqual(run.events.map(({ type }) => type), ['request']);
});

test('no fill does not retry automatically and a new visit can start a fresh request', async () => {
  const run = harness(async () => null);
  const ticket = run.setContext(home);
  await run.applyDecision(ticket, allowed);
  await run.applyDecision(run.setContext(home), allowed);
  assert.equal(run.calls.length, 1);
  await run.applyDecision(run.setContext({ ...home, visit: 'fixture-second-visit' }), allowed);
  assert.deepEqual(run.events.map(({ type }) => type), ['request', 'request']);
});

test('an adapter error is reported without retrying on the same visit', async () => {
  const run = harness(async () => { throw new Error('fixture load failed'); });
  await assert.rejects(run.applyDecision(run.setContext(home), allowed), /fixture load failed/);
  await run.applyDecision(run.setContext(home), allowed);
  assert.equal(run.calls.length, 1);
  assert.deepEqual(run.events.map(({ type }) => type), ['request']);
});

test('a failed mount disposes the creative and discards callbacks from it', async () => {
  const creative = mockCreative();
  const mount = creative.mount.bind(creative);
  creative.mount = (reportImpression) => {
    mount(reportImpression);
    throw new Error('fixture mount failed');
  };

  const run = harness(async () => creative);
  await assert.rejects(run.applyDecision(run.setContext(home), allowed), /fixture mount failed/);
  creative.reportImpression();
  assert.equal(creative.disposed, 1);
  assert.deepEqual(run.events.map(({ type }) => type), ['request', 'match']);
});
