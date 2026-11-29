import { describe, expect, it, vi } from 'vitest';
import { RetainedConnections } from './retainedConnections';

describe('account-lifetime encrypted connections', () => {
  it('keeps the same connection between routes and simultaneous readers', () => {
    const pool = new RetainedConnections(); const create = vi.fn(() => ({ close: vi.fn() }));
    const first = pool.acquire('dev/account/device/dm', create); first.release();
    const second = pool.acquire('dev/account/device/dm', create);
    const background = pool.acquire('dev/account/device/dm', create);
    expect(second.value).toBe(first.value); expect(background.value).toBe(first.value);
    expect(create).toHaveBeenCalledTimes(1); expect(first.value.close).not.toHaveBeenCalled();
    second.release(); background.release(); pool.close(); expect(first.value.close).toHaveBeenCalledTimes(1);
  });
  it('isolates exact scope keys and evicts only idle connections at the bound', () => {
    const pool = new RetainedConnections(2);
    const mounted = pool.acquire('dev/a/dm', () => ({ close: vi.fn() }));
    const idle = pool.acquire('dev/b/dm', () => ({ close: vi.fn() })); idle.release();
    const other = pool.acquire('other-deployment/a/dm', () => ({ close: vi.fn() }));
    expect(other.value).not.toBe(mounted.value); expect(idle.value.close).toHaveBeenCalledTimes(1);
    expect(mounted.value.close).not.toHaveBeenCalled();
    expect(() => pool.acquire('overflow', () => ({ close() {} }))).toThrow(); pool.close();
  });
  it('discards failures and refuses late acquisition after account cleanup', () => {
    const pool = new RetainedConnections(); const create = vi.fn(() => ({ close: vi.fn() }));
    const failed = pool.acquire('scope', create); failed.discard(); failed.release();
    const retry = pool.acquire('scope', create); expect(retry.value).not.toBe(failed.value);
    expect(failed.value.close).toHaveBeenCalledTimes(1); pool.close();
    expect(retry.value.close).toHaveBeenCalledTimes(1);
    expect(() => pool.acquire('scope', create)).toThrow(); expect(create).toHaveBeenCalledTimes(2);
  });
});