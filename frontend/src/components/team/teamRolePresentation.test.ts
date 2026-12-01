import { describe, expect, it } from 'vitest';
import { countPrimaryAdultPlayers, primaryTeamMemberRole } from './teamRolePresentation';

describe('assigned team role presentation', () => {
  it('shows team admin ahead of an existing player role in either grant order', () => {
    expect(primaryTeamMemberRole([{ role: 'player' }, { role: 'team_admin' }])).toBe('team_admin');
    expect(primaryTeamMemberRole([{ role: 'team_admin' }, { role: 'player' }])).toBe('team_admin');
  });
  it('keeps coach and parent roles ahead of player without fabricating an admin grant', () => {
    expect(primaryTeamMemberRole([{ role: 'player' }, { role: 'coach' }])).toBe('coach');
    expect(primaryTeamMemberRole([{ role: 'player' }, { role: 'parent' }])).toBe('parent');
    expect(primaryTeamMemberRole([{ role: 'player' }])).toBe('player');
  });
  it('uses the same primary role for the combined player count', () => {
    expect(countPrimaryAdultPlayers([
      { roles: [{ role: 'player' }, { role: 'team_admin' }] },
      { roles: [{ role: 'player' }] },
      { roles: [{ role: 'coach' }, { role: 'player' }] },
    ])).toBe(1);
  });
});