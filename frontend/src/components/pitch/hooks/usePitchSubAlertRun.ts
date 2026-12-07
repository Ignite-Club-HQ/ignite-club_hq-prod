import { useRef } from "react";

const RUN_ID = /^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/;

export function usePitchSubAlertRun(active: boolean, savedId?: string) {
  const run = useRef({ id: "", active });
  if (!run.current.id) {
    run.current = { active, id: savedId && RUN_ID.test(savedId) ? savedId : crypto.randomUUID() };
  } else {
    if (active && !run.current.active) run.current.id = crypto.randomUUID();
    run.current.active = active;
  }

  function restoreRun(nextActive: boolean, id?: string) {
    if (nextActive && id && RUN_ID.test(id)) run.current = { active: true, id };
  }

  return { run, restoreRun };
}
