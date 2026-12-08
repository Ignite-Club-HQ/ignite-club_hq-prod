/**
 * useAutoSubScheduler — clock-driven auto-sub logic.
 *
 * Owns everything that reacts to the game timer:
 *   • `checkForDueSubs(elapsed, half)` — open dialog when a sub falls due
 *   • `updateNextSubInfo(elapsed, half)` — refresh the countdown HUD
 *   • `checkHalftimeSubs(newHalf)` — handle stale 1st-half + halftime subs
 *
 * Also owns the dialog UI state (`pendingAutoSub`, `pendingBatchSubs`,
 * `subConfirmDialogOpen`), the due-highlight set, and the countdown.
 *
 * Lifted out of `useAutoSubs.ts` (Step D of the refactor) so the scheduler
 * can be reasoned about — and eventually tested — in isolation from the
 * plan-mutation handlers. The hook is intentionally thin: pure clock
 * decisions in, side-effects (toast/beep/setState) out.
 */
import { useCallback, useRef, useState } from "react";
import { resolveAuthBackend } from "@/live/authBackendMode";
import type { Dispatch, MutableRefObject, SetStateAction } from "react";
import type { Player, SubstitutionEvent } from "@/components/pitch/types";
import type { GameTimerRef } from "@/components/pitch/GameTimer";
import { playSubAlertBeep } from "@/components/pitch/GameTimer";
import {
  getSubKey,
  executeSubstitutionWindows,
  findRelevantNextSub,
} from "@/components/pitch/autoSubHelpers";
import { creditPitchTime, getSubWindowsAtClock, rebuildAfterSkippedWindow } from "@/components/pitch/autoSub/missedWindows";
import type { AutoSubPlanSettings } from "@/components/pitch/planner/advancedOverrides";
import { triggerPitchCheck } from "@/lib/triggerPitchCheck";
import { isPersonalPitchWindow } from "@/lib/pitchSubPreview";
import { hasAcknowledgedHalftimePrompt } from "@/components/pitch/halftimePromptAck";

export interface UseAutoSubSchedulerArgs {
  autoSubActive: boolean;
  autoSubPaused: boolean;
  autoSubPlan: SubstitutionEvent[];
  setAutoSubPlan: Dispatch<SetStateAction<SubstitutionEvent[]>>;
  halftimePromptAckKey?: string | null;
  lockedPlayerIds: Set<string>;
  playersRef: MutableRefObject<Player[]>;
  gameTimerRef: MutableRefObject<GameTimerRef | null>;
  skipCooldownRef: MutableRefObject<number>;
  planActivationTimeRef: MutableRefObject<{ seconds: number; half: 1 | 2 } | null>;
  teamSize: number;
  settings?: AutoSubPlanSettings;
  rotateKeeper: boolean;
  mockMode?: boolean;
  onDueWindow?: (moves: SubstitutionEvent[]) => boolean | void;
  toast: (opts: { title: string; description?: string }) => void;
}

export function useAutoSubScheduler({
  autoSubActive,
  autoSubPaused,
  autoSubPlan,
  setAutoSubPlan,
  halftimePromptAckKey,
  lockedPlayerIds,
  playersRef,
  gameTimerRef,
  skipCooldownRef,
  planActivationTimeRef,
  teamSize,
  settings,
  rotateKeeper,
  mockMode,
  onDueWindow,
  toast,
}: UseAutoSubSchedulerArgs) {
  // ── Dialog UI state owned by the scheduler ────────────────────
  const [pendingAutoSub, setPendingAutoSub] = useState<SubstitutionEvent | null>(null);
  const [pendingBatchSubs, setPendingBatchSubs] = useState<SubstitutionEvent[]>([]);
  const [subConfirmDialogOpen, setSubConfirmDialogOpen] = useState(false);

  // ── Sub-due highlight (auto-clears after 30s) ────────────────
  const [subDuePlayerIds, setSubDuePlayerIds] = useState<Set<string>>(new Set());
  const subDueTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);

  // ── Countdown HUD for next sub ────────────────────────────────
  const [nextSubInfo, setNextSubInfo] = useState<{
    playerInId: string;
    playerOutId: string;
    countdown: string;
  } | null>(null);

  const clearPrompt = useCallback(() => {
    setPendingAutoSub(null);
    setPendingBatchSubs([]);
    setSubConfirmDialogOpen(false);
    setSubDuePlayerIds(new Set());
    setNextSubInfo(null);
    if (subDueTimerRef.current) clearTimeout(subDueTimerRef.current);
  }, []);

  // ── Due-sub detection (called from handleTimerUpdate) ─────────
  const checkForDueSubs = useCallback(
    (elapsedSeconds: number, currentHalf: 1 | 2, uncreditedSeconds = 0) => {
      if (!autoSubActive || autoSubPlan.length === 0 || autoSubPaused) return false;
      const timer = gameTimerRef.current;
      if (!timer || timer.isGameFinished()) return false;
      const running = timer.isRunning?.();
      if (!running && currentHalf === 2 && elapsedSeconds === 0) return false;
      if (Date.now() - skipCooldownRef.current < 3000) return false;

      const activationTime = planActivationTimeRef.current;
      const minsPerHalf = gameTimerRef.current?.getMinutesPerHalf() || 45;
      const halfDurationSeconds = minsPerHalf * 60;
      const eligibleSubs = autoSubPlan.filter((sub) => {
        if (sub.executed) return false;
        if (activationTime && sub.half === activationTime.half && sub.time < activationTime.seconds) return false;
        if (activationTime && sub.half < activationTime.half) return false;
        return true;
      });

      const clock = { half: currentHalf, elapsed: elapsedSeconds, halfSeconds: halfDurationSeconds };
      const { actionable, missed } = getSubWindowsAtClock(eligibleSubs, clock);
      if (actionable.length === 0 && missed.length === 0) return false;
      const dueSubs = actionable.filter(sub => !lockedPlayerIds.has(sub.playerOut.id));
      const invalidWindow = dueSubs.length > 0 && executeSubstitutionWindows(dueSubs, playersRef.current,
        settings?.advancedOverrides?.restrictToPreferredPositions).skippedSubKeys.length > 0;
      const expired = invalidWindow ? actionable : missed;
      if (expired.length) {
        const total = (currentHalf - 1) * halfDurationSeconds + elapsedSeconds;
        const players = creditPitchTime(playersRef.current, total - uncreditedSeconds, total);
        setAutoSubPlan(prev => rebuildAfterSkippedWindow({
          plan: prev, skipped: expired, players, teamSize, clock, settings, rotateKeeper,
        }));
        clearPrompt();
        toast({ title: "Missed substitutions skipped", description: "Auto Subs updated for the remaining time." });
        return true;
      }

      if (!running || !dueSubs.length) return false;
      const latestDueSub = dueSubs[0];
      // A coach may already have this dialog open from a manual preview.
      // Only an actual due check invokes the secure alert producer, which
      // deduplicates repeated clock ticks using the match window key.
      const handled = onDueWindow != null && onDueWindow(dueSubs) !== false;
      const alertable = isPersonalPitchWindow(dueSubs, mockMode) ? [] : dueSubs;
      if (pendingAutoSub && getSubKey(pendingAutoSub) === getSubKey(latestDueSub) &&
        pendingAutoSub.playerIn.id === latestDueSub.playerIn.id) return false;
      if (pendingAutoSub) clearPrompt();

      const [primarySub, ...additionalSubs] = dueSubs;

      const [firstAlert] = alertable;
      if (firstAlert) {
        const playerOutName = firstAlert.playerOut.name || `#${firstAlert.playerOut.number}`;
        const playerInName = firstAlert.playerIn.name || `#${firstAlert.playerIn.number}`;
        const message = alertable.length > 1
          ? `Time for ${alertable.length} substitutions`
          : `Time to sub: ${playerOutName} ➜ ${playerInName}`;
        playSubAlertBeep(resolveAuthBackend() === "icp" ? "A planned substitution is due" : message);
        if (!handled) void triggerPitchCheck("pitch-board-pending-sub", getSubKey(firstAlert));
      }

      const dueIds = new Set<string>();
      dueSubs.forEach((s) => {
        dueIds.add(s.playerOut.id);
        dueIds.add(s.playerIn.id);
      });
      setSubDuePlayerIds(dueIds);
      if (subDueTimerRef.current) clearTimeout(subDueTimerRef.current);
      subDueTimerRef.current = setTimeout(() => setSubDuePlayerIds(new Set()), 30000);

      setPendingAutoSub(primarySub);
      setPendingBatchSubs(additionalSubs);
      setSubConfirmDialogOpen(true);

      return true;
    },
    [
      autoSubActive,
      autoSubPlan,
      autoSubPaused,
      pendingAutoSub,
      mockMode,
      onDueWindow,
      lockedPlayerIds,
      toast,
      gameTimerRef,
      playersRef,
      teamSize,
      settings,
      rotateKeeper,
      clearPrompt,
      setAutoSubPlan,
      skipCooldownRef,
      planActivationTimeRef,
    ]
  );

  // ── Next-sub countdown updater ────────────────────────────────
  const updateNextSubInfo = useCallback(
    (elapsedSeconds: number, currentHalf: 1 | 2) => {
      const isFinished = gameTimerRef.current?.isGameFinished();
      if (autoSubActive && autoSubPlan.length > 0 && !autoSubPaused && !isFinished) {
        const remainingSubs = autoSubPlan.filter((s) => !s.executed);
        const minsPerHalf = gameTimerRef.current?.getMinutesPerHalf() || 10;
        const halfDurationSeconds = minsPerHalf * 60;
        const nextSub = findRelevantNextSub(
          remainingSubs,
          currentHalf,
          elapsedSeconds,
          halfDurationSeconds
        );
        if (nextSub) {
          const secsUntil =
            nextSub.half === currentHalf
              ? Math.max(0, nextSub.time - elapsedSeconds)
              : nextSub.time +
                (nextSub.half - currentHalf) *
                  (gameTimerRef.current?.getMinutesPerHalf() || 10) *
                  60 -
                elapsedSeconds;
          const mins = Math.floor(secsUntil / 60);
          const secs = Math.floor(secsUntil % 60);
          setNextSubInfo({
            playerInId: nextSub.playerIn.id,
            playerOutId: nextSub.playerOut.id,
            countdown: `${mins}:${secs.toString().padStart(2, "0")}`,
          });
        } else {
          setNextSubInfo(null);
        }
      } else {
        if (isFinished) {
          setNextSubInfo(null);
          setSubDuePlayerIds(new Set());
          if (subDueTimerRef.current) clearTimeout(subDueTimerRef.current);
          if (subConfirmDialogOpen) {
            setSubConfirmDialogOpen(false);
            setPendingAutoSub(null);
            setPendingBatchSubs([]);
          }
        }
        setNextSubInfo((prev) => (prev ? null : prev));
      }
    },
    [autoSubActive, autoSubPlan, autoSubPaused, subConfirmDialogOpen, gameTimerRef]
  );

  // ── Half-change handler ───────────────────────────────────────
  const checkHalftimeSubs = useCallback(
    (newHalf: 1 | 2, uncreditedSeconds = 0) => {
      if (newHalf !== 2) return false;

      const ackKey = halftimePromptAckKey ?? null;
      if (hasAcknowledgedHalftimePrompt(ackKey)) return false;

      const halfSeconds = (gameTimerRef.current?.getMinutesPerHalf() || 45) * 60;
      const clock = { half: newHalf, elapsed: 0, halfSeconds, atHalftime: true };
      const { actionable, missed } = getSubWindowsAtClock(autoSubPlan, clock);
      let halftimeSubs = actionable;
      if (autoSubActive && !autoSubPaused && missed.length) {
        const players = creditPitchTime(playersRef.current, halfSeconds - uncreditedSeconds, halfSeconds);
        const repaired = rebuildAfterSkippedWindow({
          plan: autoSubPlan, skipped: missed, players, teamSize, clock, settings, rotateKeeper,
        });
        setAutoSubPlan(repaired);
        clearPrompt();
        halftimeSubs = getSubWindowsAtClock(repaired, clock).actionable;
      }

      // Shared guard reused by both setTimeout branches: only fire the
      // halftime dialog if the user hasn't acknowledged AND the timer is
      // still parked on the genuine halftime boundary (H2, elapsed≤5,
      // paused). Prevents stale prompts if the coach starts H2 within the
      // 500ms delay.
      const stillAtHalftimeBoundary = () => {
        if (hasAcknowledgedHalftimePrompt(ackKey)) return false;
        const tHalf = gameTimerRef.current?.getCurrentHalf?.() ?? 1;
        const tElapsed = gameTimerRef.current?.getElapsedSeconds?.() ?? 0;
        const tRunning = gameTimerRef.current?.isRunning?.() ?? false;
        return tHalf === 2 && tElapsed <= 5 && !tRunning;
      };

      if (halftimeSubs.length === 0) {
        // No halftime subs — still show the halftime popup
        setTimeout(() => {
          if (!stillAtHalftimeBoundary()) return;
          if (!mockMode) playSubAlertBeep("Half time!");
          setPendingAutoSub(null);
          setPendingBatchSubs([]);
          setSubConfirmDialogOpen(true);
        }, 500);
        return true;
      }

      setTimeout(() => {
        if (!stillAtHalftimeBoundary()) return;
        const [primarySub, ...additionalSubs] = halftimeSubs;
        onDueWindow?.(halftimeSubs);
        const alertable = isPersonalPitchWindow(halftimeSubs, mockMode) ? [] : halftimeSubs;
        const [firstAlert] = alertable;
        if (firstAlert) {
          const message = alertable.length > 1
            ? `Halftime: ${alertable.length} substitutions`
            : `Halftime sub: ${firstAlert.playerOut.name || `#${firstAlert.playerOut.number}`} ➜ ${firstAlert.playerIn.name || `#${firstAlert.playerIn.number}`}`;
          playSubAlertBeep(resolveAuthBackend() === "icp" ? "A half-time substitution is due" : message);
        }
        setPendingAutoSub(primarySub);
        setPendingBatchSubs(additionalSubs);
        setSubConfirmDialogOpen(true);
      }, 500);

      return true;
    },
    [autoSubActive, autoSubPaused, autoSubPlan, setAutoSubPlan, halftimePromptAckKey,
      gameTimerRef, playersRef, teamSize, settings, rotateKeeper, clearPrompt, mockMode, onDueWindow]
  );

  return {
    // Dialog state
    pendingAutoSub,
    setPendingAutoSub,
    pendingBatchSubs,
    setPendingBatchSubs,
    subConfirmDialogOpen,
    setSubConfirmDialogOpen,

    // Highlight + countdown
    subDuePlayerIds,
    setSubDuePlayerIds,
    subDueTimerRef,
    nextSubInfo,

    // Clock-driven entry points
    checkForDueSubs,
    updateNextSubInfo,
    checkHalftimeSubs,
  };
}
