import { describe, expect, it } from 'vitest';
import { dmNameRowText } from './dmNameIssues';
import { teamRosterReadFailureCode } from './teamRosterReads';
const NAME_NOT_SHARED_YET = 'Club name copy not saved yet.'; // mirrors privateProfileNames

describe('DM picker name reasons', () => {
  it('explains a member whose club name copy is not saved yet', () => {
    expect(dmNameRowText(teamRosterReadFailureCode(new Error(NAME_NOT_SHARED_YET)))).toBe('Name appears after they next open the app');
  });
  it('explains a member with no saved name', () => {
    expect(dmNameRowText(teamRosterReadFailureCode('No name saved on profile.'))).toBe("Hasn't added their name yet");
  });
  it('reports a slow read as a timeout, not a refusal', () => {
    expect(dmNameRowText(teamRosterReadFailureCode('Private team-name vetkey timed out.'))).toBe('Name took too long to load');
  });
});
