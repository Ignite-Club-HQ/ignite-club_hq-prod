import { mockPlayerName } from '@/components/pitch/hooks/usePitchBoardMockPlayers';
import { isPitchNameRef, repairPitchPlaceholderNames } from './sharedPitchPrivacy';

type PitchPlayer = { id?: string; name?: string };
type PitchPair = { playerOut?: PitchPlayer; playerIn?: PitchPlayer };

export function isPitchMockPlayer(id: string | undefined): boolean {
  return /^mock-\d+$/.test(id ?? '');
}

export function isPersonalPitchWindow(pairs: readonly PitchPair[], mockMode = false): boolean {
  return mockMode || pairs.some(pair => isPitchMockPlayer(pair?.playerOut?.id) || isPitchMockPlayer(pair?.playerIn?.id));
}

export function isPersonalPitchKey(key: string): boolean {
  return key.endsWith('-self');
}

export function pitchNotificationPairs<T extends PitchPair>(pairs: readonly T[], mockMode = false): T[] {
  return mockMode ? [] : pairs.filter(pair => pair && !isPitchMockPlayer(pair.playerOut?.id) && !isPitchMockPlayer(pair.playerIn?.id));
}

export function pitchNotificationState<T extends { autoSubPlan: PitchPair[]; autoSubActive: boolean; mockMode?: boolean }>(state: T): T {
  const savedPlan = Array.isArray(state.autoSubPlan) ? state.autoSubPlan : [];
  const autoSubPlan = pitchNotificationPairs(savedPlan, state.mockMode);
  if (!state.mockMode && autoSubPlan.length === savedPlan.length) return state;
  return { ...state, autoSubPlan, autoSubActive: state.autoSubActive && autoSubPlan.length > 0 };
}

function displayName(name: string | undefined) {
  const trimmed = name?.replace(/[\u0000-\u001f\u007f]/g, ' ').replace(/\s+/g, ' ').trim();
  return trimmed && trimmed !== 'Player' && !isPitchNameRef(trimmed)
    ? Array.from(trimmed).slice(0, 48).join('') : undefined;
}

export function pitchSubPreview(pairs: readonly PitchPair[], maxLength = 140): string {
  const lines: string[] = [];
  let length = 0;
  for (const pair of pairs) {
    const off = displayName(pair.playerOut?.name);
    const on = displayName(pair.playerIn?.name);
    if (!off || !on) continue;
    const line = `Player off: ${off} · Player on: ${on}`;
    const nextLength = length + Array.from(line).length + (lines.length ? 3 : 0);
    if (nextLength > maxLength) break;
    lines.push(line);
    length = nextLength;
  }
  return lines.join(' / ');
}

export function describePitchSubWindow(pairs: readonly PitchPair[], players: readonly PitchPlayer[]): string {
  const names = new Map(players.map(player => [player.id, player.name]));
  return pitchSubPreview(repairPitchPlaceholderNames(pairs, id => mockPlayerName(id) ?? names.get(id)));
}
