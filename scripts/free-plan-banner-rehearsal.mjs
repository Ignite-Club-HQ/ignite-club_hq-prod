// Offline rehearsal only. The adapter stages a creative without displaying it.
// Only mount may display it, and dispose must synchronously remove it.
const scopeFields = ['session', 'account', 'profile', 'club', 'visit'];

function activeHomeKey(context) {
  if (!context || !['ios', 'android'].includes(context.platform) || context.placement !== 'home'
    || context.foreground !== true || context.slotVisible !== true) {
    return null;
  }

  const scope = scopeFields.map((field) => context[field]);
  if (scope.some((id) => typeof id !== 'string' || id.trim() === '')) return null;
  return JSON.stringify([context.platform, ...scope]);
}

export function createBannerRehearsal({
  prepareBanner, record, now = Date.now, schedule = setTimeout, cancel = clearTimeout,
}) {
  let current;

  function disposeCreative(work) {
    const creative = work.creative;
    work.creative = undefined;
    creative?.dispose();
  }

  function invalidate() {
    const work = current;
    current = undefined;
    if (!work) return;
    if (work.expiryTimer !== undefined) cancel(work.expiryTimer);
    work.abort.abort();
    disposeCreative(work);
  }

  function setContext(context) {
    const key = activeHomeKey(context);
    if (key && current?.key === key) return current.ticket;

    invalidate();
    if (!key) return null;

    const ticket = Object.freeze({});
    current = { key, ticket, platform: context.platform, abort: new AbortController() };
    return ticket;
  }

  async function applyDecision(ticket, decision) {
    const work = current;
    if (!work || work.ticket !== ticket || work.decided) return;
    work.decided = true;

    const expiresAt = decision?.expiresAt;
    if (decision?.enrolled !== true || decision.age !== 'verified-adult'
      || decision.consent !== 'permits-ad-requests' || decision.entitlement !== 'confirmed-free'
      || decision.trial !== false || decision.activeTeams !== 1
      || !Number.isSafeInteger(expiresAt) || expiresAt <= now()) {
      return;
    }

    const isCurrent = () => current === work && now() < expiresAt;
    function armExpiry() {
      if (current !== work) return;
      const remaining = expiresAt - now();
      if (remaining <= 0) {
        invalidate();
      } else {
        work.expiryTimer = schedule(armExpiry, Math.min(remaining, 2_147_483_647));
      }
    }

    const segment = { platform: work.platform, placement: 'home' };
    const emit = (type) => record({ ...segment, type });
    armExpiry();
    if (!isCurrent()) return;

    try {
      emit('request');
      if (!isCurrent()) return;
      const creative = await prepareBanner({ ...segment, signal: work.abort.signal });
      if (!creative) return;
      if (!isCurrent()) {
        creative.dispose();
        return;
      }

      work.creative = creative;
      emit('match');
      if (!isCurrent()) return;
      let recordedImpression = false;
      creative.mount(() => {
        if (!isCurrent() || work.creative !== creative || recordedImpression) return;
        recordedImpression = true;
        emit('impression');
      });
    } catch (error) {
      if (current !== work) return;
      disposeCreative(work);
      throw error;
    }
  }

  return { setContext, applyDecision, invalidate };
}
