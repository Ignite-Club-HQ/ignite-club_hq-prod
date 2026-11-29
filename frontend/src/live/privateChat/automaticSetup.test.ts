import { describe, expect, it, vi } from 'vitest';
import { isAutomaticDevTarget } from './automaticSetup';

vi.mock('@capacitor/core', () => ({ Capacitor: { isNativePlatform: () => false } }));
vi.mock('../wsRealtime', () => ({ subscribeChatPokes: () => () => undefined, isChatWsHealthy: () => true }));
const dev = { provider: 'icp', networkKind: 'cloud_engine', host: 'https://s53an-5aaaa-aaac5-aaaaa-cai.icp.net',
  canisterIds: { identity_access: 'h5lly-yyaaa-aaac5-aadqq-cai', messaging_domain: 'gzgek-byaaa-aaac5-aadwq-cai' } };
describe('automatic DEV encryption scope', () => {
  it('permits only the two pinned DEV messaging authorities', () => {
    expect(isAutomaticDevTarget(dev)).toBe(true);
    expect(isAutomaticDevTarget({ ...dev, canisterIds: { ...dev.canisterIds, messaging_domain: 'f4s7b-4qaaa-aaac5-aad5a-cai' } })).toBe(true);
  });
  it('never activates on PROD, mainnet, email or a partial target', () => {
    for (const target of [
      { ...dev, canisterIds: { ...dev.canisterIds, identity_access: 'fyeax-jqaaa-aaac5-aaeaq-cai' } },
      { ...dev, host: 'https://icp-api.io' }, { ...dev, provider: 'supabase' },
      { ...dev, canisterIds: { identity_access: dev.canisterIds.identity_access } },
      { ...dev, networkKind: 'mainnet' },
    ]) expect(isAutomaticDevTarget(target)).toBe(false);
  });
});