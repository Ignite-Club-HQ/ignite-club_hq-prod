/** Plain-English categories for why the owner's club name copy is missing.
 * The raw refusal is logged, never shown. */
export type OwnNameShareProblem = 'SIGN_IN' | 'CONNECTION' | 'NAME_CHANGED' | 'CONFLICT' | 'NOT_SWITCHED_ON' | 'NO_SAVED_NAME' | 'REFUSED';

export function ownNameShareProblem(error: unknown): OwnNameShareProblem {
  const message = error instanceof Error ? error.message : String(error ?? '');
  if (/Original (?:private )?name changed|Original name changed/i.test(message)) return 'NAME_CHANGED';
  if (/never overwrite|Conflicting replica|binding changed/i.test(message)) return 'CONFLICT';
  if (/Exact released name target required|not released|not configured/i.test(message)) return 'NOT_SWITCHED_ON';
  if (/Exact original private name required|Original private name required/i.test(message)) return 'NO_SAVED_NAME';
  if (/session|retired|cancelled|maintenance changed|sign.?in/i.test(message)) return 'SIGN_IN';
  if (/timed? ?out|timeout|network|fetch|unavailable|connection|offline/i.test(message)) return 'CONNECTION';
  return 'REFUSED';
}

