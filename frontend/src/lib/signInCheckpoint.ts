// Last observed step only. Never persist a URL, credential, principal or exception.
const key = "ignite.ii.checkpoint";
const steps = {
  start: "II-1 · Sign-in started",
  callback: "II-2 · Reply received",
  account: "II-3 · Checking Ignite account",
  back: "II-B · Returned before sign-in finished",
} as const;

export function setSignInCheckpoint(step: keyof typeof steps | null): void {
  try {
    if (step === null) sessionStorage.removeItem(key);
    else sessionStorage.setItem(key, JSON.stringify([step, Date.now()]));
  } catch { /* Storage is optional. */ }
}

export function signInCheckpoint(): string | null {
  try {
    const [step, time] = JSON.parse(sessionStorage.getItem(key) ?? "[]");
    const elapsed = Date.now() - time;
    if (typeof step === "string" && Object.prototype.hasOwnProperty.call(steps, step)
        && elapsed >= 0 && elapsed < 600000) return steps[step as keyof typeof steps];
  } catch { /* Ignore missing or invalid state. */ }
  return null;
}
