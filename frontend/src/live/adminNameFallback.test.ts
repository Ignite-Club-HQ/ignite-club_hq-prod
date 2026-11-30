import { describe, expect, it } from 'vitest';
import { matchDirectoryRow } from './adminNameFallback';

const p = (t: string) => ({ toText: () => t });
const rows = [
  { account_id: 'acct-1', principals: [p('aaaa-aa'), p('bbbb-bb')], display_name: 'pii-display-name:x:bbbb-bb' },
  { account_id: 'acct-2', principals: [p('cccc-cc')], display_name: null },
];

describe('app-admin name fallback matching', () => {
  it('matches club roster ids by account id, principal text or principal: prefix', () => {
    expect(matchDirectoryRow(rows, 'acct-1')?.account_id).toBe('acct-1');
    expect(matchDirectoryRow(rows, 'bbbb-bb')?.account_id).toBe('acct-1');
    expect(matchDirectoryRow(rows, 'principal:cccc-cc')?.account_id).toBe('acct-2');
  });
  it('never matches an unrelated person', () => {
    expect(matchDirectoryRow(rows, 'principal:dddd-dd')).toBeUndefined();
  });
});
