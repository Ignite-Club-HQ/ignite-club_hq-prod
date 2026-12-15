const segment = /^[a-zA-Z0-9_-]{1,256}$/;
export function opensPitchBoard(kind: unknown) {
  return kind === 'pitch_board_substitution' || kind === 'pitch_board_half_time';
}
function open(path: string) { return path + '?openPitchBoard=1'; }
export function pitchNotificationRoute(kind: string, related?: string | null): string | undefined {
  if (!opensPitchBoard(kind) || !related) return;
  const [board, event] = related.split('\u001f', 2);
  if (!segment.test(board) || (event && !segment.test(event))) return;
  if (board.startsWith('evt-') && board.length > 4 && !event) return open('/events/' + board);
  if (kind === 'pitch_board_half_time') return;
  if (board.startsWith('event-group-') && board.length > 12 && event) {
    return open('/events/' + event + '/groups/' + board.slice(12) + '/pitch');
  }
  if (board.startsWith('team-') && board.length > 5) return open(event ? '/events/' + event : '/teams/' + board);
}
export function pitchPushRoute(kind: string, url: string, id: string, recipient: string): string | undefined {
  if (kind === 'pitch_board_half_time' && url === '/notifications' && recipient) {
    const prefix = 'pitch_board_half_time-', suffix = '-' + recipient;
    if (id.startsWith(prefix) && id.endsWith(suffix)) return pitchNotificationRoute(kind, id.slice(prefix.length, -suffix.length)) ?? url;
  }
  if (url === '/notifications') return url;
  const path = url.replace(/\?(openPitchBoard|openBoard|pitchBoard)=1$/, '');
  const group = /^\/events\/([\w-]{1,256})\/groups\/([\w-]{1,240})\/pitch$/.exec(path);
  if (group && kind === 'pitch_board_substitution') return open(path);
  const match = /^\/(events|teams)\/([\w-]{1,256})$/.exec(path);
  if (match?.[1] === 'events') return open(path);
  if (match?.[1] === 'teams' && kind === 'pitch_board_substitution') return pitchNotificationRoute(kind, match[2]);
}
