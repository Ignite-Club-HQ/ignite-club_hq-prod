import { isPitchNameRef } from './sharedPitchPrivacy';

type PitchPair = { playerOut?: { name?: string }; playerIn?: { name?: string } };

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
