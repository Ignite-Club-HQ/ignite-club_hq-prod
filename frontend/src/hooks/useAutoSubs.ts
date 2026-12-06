/**
 * useAutoSubs — centralizes auto-sub plan state & handlers extracted from PitchBoard.
 *
 * Manages:
 *  • plan state (autoSubPlan, autoSubActive, autoSubPaused)
 *  • pending sub dialog state (pendingAutoSub, pendingBatchSubs, subConfirmDialogOpen)
 *  • locked players
 *  • plan lifecycle: start, cancel, pause/resume, skip-next, execute-now, regenerate
 *  • confirm / skip handlers (with recalculation, validation, undo)
 *  • due-sub detection (called from timer update)
 */

import { useState, useRef, useCallback, useReducer, useEffect } from "react";
import { useToast } from "@/hooks/use-toast";
import type { Player, SubstitutionEvent, TeamSize } from "@/components/pitch/types";
import type { AutoSubPlanSettings } from "@/components/pitch/planner/advancedOverrides";
import { planHonoursSettings } from "@/components/pitch/planner/validation";
import type { GameTimerRef } from "@/components/pitch/GameTimer";
import { playSubAlertBeep } from "@/components/pitch/GameTimer";
import {
  getSubKey,
  executeSubstitutionWindows,
  getPendingConfirmationMoves,
  markSubsExecuted,
  calculateSubDelay,
  findRelevantNextSub,
} from "@/components/pitch/autoSubHelpers";
import {
  recalculateRemainingPlanTeamAware as recalculateRemainingPlan,
  validateAndFixRemainingPlan,
} from "@/components/pitch/pitchStateUtils";
import {
  autoSubReducer,
  initialAutoSubState,
  type AutoSubState,
} from "@/components/pitch/autoSub/autoSubReducer";
import { useAutoSubScheduler } from "@/hooks/useAutoSubScheduler";
import {
  selectRemaining,
  selectExecuted,
  selectRemainingCount,
  selectIsPlanComplete,
} from "@/components/pitch/autoSub/selectors";
import { recordAutoSubTransition } from "@/components/pitch/autoSub/debugLog";
import { assertValidPlan, validatePlanIntegrity } from "@/components/pitch/autoSub/assertValidPlan";


export interface UseAutoSubsOptions {
  /** Initial plan from saved state */
  initialPlan?: SubstitutionEvent[];
  /** Initial active flag from saved state */
  initialActive?: boolean;
  /** Initial paused flag from saved state */
  initialPaused?: boolean;
  initialPlanSettings?: AutoSubPlanSettings;
  fallbackPlanSettings?: AutoSubPlanSettings;
  /** Ref to the game timer component */
  gameTimerRef: React.RefObject<GameTimerRef | null>;
  /** Current players getter (ref-based for stable identity) */
  playersRef: React.MutableRefObject<Player[]>;
  /** Setter to update players in PitchBoard */
  setPlayers: React.Dispatch<React.SetStateAction<Player[]>>;
  /** Current team size */
  teamSize: TeamSize;
  /** Stable key for suppressing the half-time dialog after it is acknowledged. */
  halftimePromptAckKey?: string | null;
  /** Whether GK rotation at halftime is enabled */
  rotateGkAtHalftime: boolean;
  onDueWindow?: (sub: SubstitutionEvent) => void;
  /** Push to undo history before making changes (ref to avoid hook ordering issues) */
  pushToUndoHistoryRef: React.MutableRefObject<((description: string, snapshot: Player[]) => void) | null>;
  /** Run the sub animation effect (ref to avoid hook ordering issues) */
  runSubAnimationRef: React.MutableRefObject<((playerOutId: string, playerInId: string, swapPlayerId?: string) => void) | null>;
}

export function useAutoSubs({
  initialPlan = [],
  initialActive = false,
  initialPaused = false,
  initialPlanSettings,
  fallbackPlanSettings,
  gameTimerRef,
  playersRef,
  setPlayers,
  teamSize,
  halftimePromptAckKey,
  rotateGkAtHalftime,
  onDueWindow,
  pushToUndoHistoryRef,
  runSubAnimationRef,
}: UseAutoSubsOptions) {
  const { toast } = useToast();

  // ── Core state (Step B: backed by useReducer; external API unchanged) ──
  //
  // The reducer is the single choke point for plan mutation. Compat setters
  // below preserve the legacy useState-style API used by ~9 handlers and by
  // PitchBoard.tsx. Plan invariants (no duplicates, executed-immutable,
  // no locked-player subs) are enforced on every SET_PLAN dispatch via
  // `validatePlanIntegrity`. On a rejected transition the reducer keeps
  // the previous state and surfaces `lastError` for a dev-time toast.
  // playersRef-backed ctx so every dispatch sees the freshest roster.
  // Re-built per render but captured by the React-shaped reducer below.
  const ctxRef = useRef({ playersRef });
  ctxRef.current = { playersRef };

  // React's useReducer takes a 2-arg reducer. Our pure reducer takes
  // (state, ev, ctx) for testability — wrap it here, injecting ctx from
  // the ref above. `now` comes from Date.now() at dispatch time.
  const reactReducer = useCallback(
    (state: AutoSubState, ev: Parameters<typeof autoSubReducer>[1]) => {
      const next = autoSubReducer(state, ev, {
        players: ctxRef.current.playersRef.current,
        now: Date.now(),
      });
      recordAutoSubTransition(ev, state, next);
      return next;
    },
    []
  );

  const [reducerState, dispatch] = useReducer(reactReducer, undefined, (): AutoSubState => ({
    ...initialAutoSubState,
    plan: initialPlan,
    active: initialActive,
    paused: initialPaused,
  }));
  const autoSubPlan = reducerState.plan;
  const autoSubActive = reducerState.active;
  const autoSubPaused = reducerState.paused;
  const [storedPlanSettings, setStoredPlanSettings] = useState(initialPlanSettings);
  const autoSubPlanSettings = storedPlanSettings ?? fallbackPlanSettings;

  const setAutoSubPlan = useCallback(
    (next: SubstitutionEvent[] | ((prev: SubstitutionEvent[]) => SubstitutionEvent[])) => {
      const resolved = typeof next === "function" ? next(planRef.current) : next;
      dispatch({ type: "SET_PLAN", plan: resolved });
    },
    []
  );
  const setAutoSubActive = useCallback((active: boolean) => {
    dispatch({ type: "SET_ACTIVE", active });
  }, []);
  const restoreAutoSubs = useCallback((
    plan: SubstitutionEvent[], active: boolean, paused: boolean, settings?: AutoSubPlanSettings,
  ) => {
    if (validatePlanIntegrity(plan, {})) return;
    dispatch({ type: "RESTORE", plan, active, paused });
    setStoredPlanSettings(settings);
  }, []);
  const setAutoSubPaused = useCallback(
    (next: boolean | ((prev: boolean) => boolean)) => {
      const resolved = typeof next === "function" ? next(pausedRef.current) : next;
      dispatch({ type: "SET_PAUSED", paused: resolved });
    },
    []
  );
  // Kept as separate useState for Step B; will migrate to reducer LOCK_TOGGLE
  // in Step E when UI consumers are reworked.
  const [lockedPlayerIds, setLockedPlayerIds] = useState<Set<string>>(new Set());

  // Refs mirror reducer state so compat updater-form setters
  // (`setAutoSubPlan(prev => ...)`, `setAutoSubPaused(prev => ...)`) can
  // resolve against the freshest value without re-renders chasing them.
  const planRef = useRef<SubstitutionEvent[]>(autoSubPlan);
  const pausedRef = useRef<boolean>(autoSubPaused);
  useEffect(() => { planRef.current = autoSubPlan; }, [autoSubPlan]);
  useEffect(() => { pausedRef.current = autoSubPaused; }, [autoSubPaused]);

  // Dev-time: log validator rejections so invariant violations surface loudly.
  useEffect(() => {
    if (!reducerState.lastError) return;
    if (import.meta.env.DEV) {
      console.warn(
        `[AutoSub] reducer rejected transition: ${reducerState.lastError.code} — ${reducerState.lastError.message}`
      );
    }
  }, [reducerState.lastError]);

  // ── Internal refs ───────────────────────────────────────
  const planActivationTimeRef = useRef<{ seconds: number; half: 1 | 2 } | null>(null);
  const skipCooldownRef = useRef<number>(0);
  const regeneratePlanRef = useRef<(() => void) | null>(null);


  // ── Safeguard: prevent recalculation from wiping plan ──

  const shouldRecalculateAfterSkip = useCallback(
    (
      skippedSubs: SubstitutionEvent[],
      currentElapsed: number,
      half: 1 | 2,
      halfDurationSeconds: number
    ) => skippedSubs.some(sub => calculateSubDelay(sub, currentElapsed, half, halfDurationSeconds) > 30),
    []
  );

  /**
   * If recalculation returns fewer subs than expected (e.g. due to threshold edge cases),
   * fall back to the existing unexecuted plan (minus skipped subs) with validated references.
   */
  const safeRecalculate = useCallback(
    (
      players: Player[],
      halfDurationSeconds: number,
      currentElapsed: number,
      half: 1 | 2,
      skippedSub: SubstitutionEvent,
      existingUnexecuted: SubstitutionEvent[]
    ): SubstitutionEvent[] => {
      const recalculated = recalculateRemainingPlan(
        players,
        parseInt(teamSize),
        halfDurationSeconds,
        currentElapsed,
        half,
        skippedSub,
        rotateGkAtHalftime,
        autoSubPlanSettings,
      );

      if (autoSubPlanSettings) {
        if (recalculated.length > 0) return recalculated;
        return planHonoursSettings(players, existingUnexecuted, halfDurationSeconds,
          autoSubPlanSettings, half, currentElapsed) ? existingUnexecuted : [];
      }

      // If recalculation shrinks the remaining plan, preserve the existing schedule.
      // Skipping a single sub should not collapse all future subs.
      if (existingUnexecuted.length > 0 && recalculated.length < existingUnexecuted.length) {
        console.warn("[AutoSub] Recalculation shortened remaining plan — preserving existing plan", {
          recalculated: recalculated.length,
          existing: existingUnexecuted.length,
        });
        return existingUnexecuted;
      }

      if (recalculated.length === 0 && existingUnexecuted.length > 0) {
        const benchPlayers = players.filter(p => p.position === null && !p.isInjured);
        if (benchPlayers.length > 0) {
          console.warn("[AutoSub] Recalculation returned empty but bench players remain — preserving existing plan");
          return existingUnexecuted;
        }
      }

      return recalculated;
    },
    [teamSize, rotateGkAtHalftime, autoSubPlanSettings]
  );

  // ── Scheduler (clock-driven sub detection + dialog state) ──
  // Extracted to `useAutoSubScheduler` so timer logic and dialog UI state
  // live in one place. The handlers below consume the setters returned
  // here to clear the pending dialog after confirm/skip/cancel.
  const {
    pendingAutoSub,
    setPendingAutoSub,
    pendingBatchSubs,
    setPendingBatchSubs,
    subConfirmDialogOpen,
    setSubConfirmDialogOpen,
    subDuePlayerIds,
    setSubDuePlayerIds,
    subDueTimerRef,
    nextSubInfo,
    checkForDueSubs,
    updateNextSubInfo,
    checkHalftimeSubs,
  } = useAutoSubScheduler({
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
    safeRecalculate,
    shouldRecalculateAfterSkip,
    onDueWindow,
    toast,
  });
  // The scheduler's `setNextSubInfo` is internal; the local `setNextSubInfo`
  // call inside handleCancelAutoSubPlan below clears via `updateNextSubInfo`
  // path on the next tick. To preserve immediate-clear semantics we expose
  // a no-op wrapper here. (No call sites use this externally.)
  const setNextSubInfo = useCallback((_v: typeof nextSubInfo) => {
    // No-op: nextSubInfo is owned by useAutoSubScheduler and naturally
    // clears on the next timer tick after a cancel.
  }, []);

  // ── Plan lifecycle ──────────────────────────────────────



  const handleStartAutoSubPlan = useCallback((
    plan: SubstitutionEvent[],
    fromKickOff = false,
    lineup = playersRef.current,
    settings?: AutoSubPlanSettings,
  ) => {
    const nextPlan = fromKickOff
      ? plan.map(sub => ({ ...sub, executed: false, skipped: false }))
      : plan;
    const planError = assertValidPlan(nextPlan, {
      players: playersRef.current,
      previousPlan: fromKickOff ? undefined : planRef.current,
    });
    const hasPendingMoves = nextPlan.some(sub => !sub.executed && !sub.skipped);
    const lineupConflicts = !planError && hasPendingMoves &&
      executeSubstitutionWindows(nextPlan, lineup,
        (settings ?? storedPlanSettings)?.advancedOverrides?.restrictToPreferredPositions).skippedSubKeys.length > 0;
    if (planError || !hasPendingMoves || lineupConflicts) {
      toast({
        title: "Substitution plan couldn't start",
        description: planError?.code === "orphan-player" || lineupConflicts
          ? "The plan doesn't match the lineup. Review the players and generate it again."
          : "Review the plan and make sure it has upcoming substitutions.",
        variant: "destructive",
      });
      return false;
    }
    // Plans started from pre-game setup always count from kick-off; the timer
    // may still report the previous game's clock while it resets.
    const currentElapsed = fromKickOff ? 0 : (gameTimerRef.current?.getElapsedSeconds() || 0);
    const currentHalf = fromKickOff ? 1 : (gameTimerRef.current?.getCurrentHalf() || 1);
    planActivationTimeRef.current = { seconds: currentElapsed, half: currentHalf };
    // Enter the active state only when the plan itself passes validation.
    if (fromKickOff) planRef.current = nextPlan;
    dispatch({ type: "START", plan: nextPlan, preserveProgress: !fromKickOff });
    if (settings || fromKickOff) setStoredPlanSettings(settings);
    pausedRef.current = false;
    skipCooldownRef.current = 0;
    setPendingAutoSub(null);
    setPendingBatchSubs([]);
    setSubConfirmDialogOpen(false);
    setSubDuePlayerIds(new Set());
    if (subDueTimerRef.current) {
      clearTimeout(subDueTimerRef.current);
      subDueTimerRef.current = null;
    }
    toast({ title: "Auto-sub plan started", description: `${plan.length} substitutions scheduled` });
    return true;
  }, [toast, gameTimerRef, playersRef, storedPlanSettings]);

  const resetAutoSubs = useCallback(() => {
    planRef.current = [];
    pausedRef.current = false;
    skipCooldownRef.current = 0;
    dispatch({ type: "CANCEL" });
    setStoredPlanSettings(undefined);
    setPendingAutoSub(null);
    setPendingBatchSubs([]);
    setSubConfirmDialogOpen(false);
    setNextSubInfo(null);
    setSubDuePlayerIds(new Set());
    if (subDueTimerRef.current) {
      clearTimeout(subDueTimerRef.current);
      subDueTimerRef.current = null;
    }
    planActivationTimeRef.current = null;
  }, []);

  const handleCancelAutoSubPlan = useCallback(() => {
    resetAutoSubs();
    toast({ title: "Auto-sub plan cancelled" });
  }, [toast, resetAutoSubs]);

  const handleTogglePauseAutoSub = useCallback(() => {
    setAutoSubPaused(prev => {
      const newPaused = !prev;
      toast({
        title: newPaused ? "Auto-subs paused" : "Auto-subs resumed",
        description: newPaused
          ? "Sub alerts will not trigger until resumed"
          : "Sub alerts will trigger when due",
      });
      return newPaused;
    });
  }, [toast]);

  const handleToggleLockPlayer = useCallback((playerId: string) => {
    setLockedPlayerIds(prev => {
      const next = new Set(prev);
      if (next.has(playerId)) next.delete(playerId);
      else next.add(playerId);
      return next;
    });
  }, []);

  // ── Skip next sub ──────────────────────────────────────

  const handleSkipNextSub = useCallback(() => {
    const players = playersRef.current;
    const remainingSubs = autoSubPlan.filter(s => !s.executed);
    const currentElapsed = gameTimerRef.current?.getElapsedSeconds() || 0;
    const half = gameTimerRef.current?.getCurrentHalf() || 1;
    const minsPerHalf = gameTimerRef.current?.getMinutesPerHalf() || 45;
    const halfDurationSeconds = minsPerHalf * 60;
    const nextSub = findRelevantNextSub(remainingSubs, half, currentElapsed, halfDurationSeconds);
    if (!nextSub) return;

    const skippedKeys = [getSubKey(nextSub)];
    const updatedPlan = markSubsExecuted(autoSubPlan, skippedKeys, true);

    const existingUnexecuted = updatedPlan.filter(s => !s.executed);
    const shouldRecalculate = shouldRecalculateAfterSkip(
      [nextSub],
      currentElapsed,
      half,
      halfDurationSeconds
    ) || (autoSubPlanSettings !== undefined && !planHonoursSettings(
      players, existingUnexecuted, halfDurationSeconds, autoSubPlanSettings, half, currentElapsed,
    ));
    const recalculated = shouldRecalculate
      ? safeRecalculate(
          players,
          halfDurationSeconds,
          currentElapsed,
          half,
          nextSub,
          existingUnexecuted
        )
      : existingUnexecuted;

    const executedSubs = updatedPlan.filter(s => s.executed);
    const combined = [...executedSubs, ...recalculated];
    const finalPlan = autoSubPlanSettings ? combined : validateAndFixRemainingPlan(combined, players);
    const remainingCount = finalPlan.filter(sub => !sub.executed).length;
    setAutoSubPlan(finalPlan);

    toast({
      title: shouldRecalculate ? "Substitution skipped & plan recalculated" : "Substitution skipped",
      description:
        remainingCount > 0
          ? `${remainingCount} substitution${remainingCount === 1 ? "" : "s"} remaining`
          : "No more planned substitutions",
    });
    skipCooldownRef.current = Date.now();
  }, [autoSubPlan, playersRef, safeRecalculate, shouldRecalculateAfterSkip, toast, gameTimerRef, autoSubPlanSettings]);

  // ── Execute now ─────────────────────────────────────────

  const handleExecuteNow = useCallback(() => {
    const remainingSubs = autoSubPlan.filter(s => !s.executed);
    const currentElapsed = gameTimerRef.current?.getElapsedSeconds() || 0;
    const half = gameTimerRef.current?.getCurrentHalf() || 1;
    const minsPerHalf = gameTimerRef.current?.getMinutesPerHalf() || 45;
    const halfDurationSeconds = minsPerHalf * 60;
    const nextSub = findRelevantNextSub(remainingSubs, half, currentElapsed, halfDurationSeconds);
    if (!nextSub) return;

    const batchSubs = remainingSubs.filter(
      s => s.half === nextSub.half && s.time === nextSub.time && s !== nextSub
    );

    setPendingAutoSub(nextSub);
    setPendingBatchSubs(batchSubs);
    setSubConfirmDialogOpen(true);

    const playerOutName = nextSub.playerOut.name || `#${nextSub.playerOut.number}`;
    const playerInName = nextSub.playerIn.name || `#${nextSub.playerIn.number}`;
    const msg =
      batchSubs.length > 0
        ? `Time for ${batchSubs.length + 1} substitutions`
        : `Execute now: ${playerOutName} ➜ ${playerInName}`;
    playSubAlertBeep(msg);
  }, [autoSubPlan, gameTimerRef]);

  // ── Regenerate plan ─────────────────────────────────────

  const handleRegeneratePlan = useCallback(() => {
    const players = playersRef.current;
    const currentElapsed = gameTimerRef.current?.getElapsedSeconds() || 0;
    const half = gameTimerRef.current?.getCurrentHalf() || 1;
    const minsPerHalf = gameTimerRef.current?.getMinutesPerHalf() || 45;
    const halfDurationSeconds = minsPerHalf * 60;

    const dummySub: SubstitutionEvent = {
      time: currentElapsed,
      half,
      playerOut: players[0],
      playerIn: players[0],
      executed: true,
    };

    const recalculated = recalculateRemainingPlan(
      players,
      parseInt(teamSize),
      halfDurationSeconds,
      currentElapsed,
      half,
      dummySub,
      rotateGkAtHalftime,
      autoSubPlanSettings,
    );

    const currentRemainingSignature = autoSubPlan
      .filter(s => !s.executed)
      .map(s => `${s.half}-${s.time}-${s.playerOut.id}-${s.playerIn.id}`)
      .join("|");
    const recalculatedSignature = recalculated
      .map(s => `${s.half}-${s.time}-${s.playerOut.id}-${s.playerIn.id}`)
      .join("|");
    const isUnchanged = currentRemainingSignature === recalculatedSignature;

    const executedSubs = autoSubPlan.filter(s => s.executed);
    const remainingSubs = autoSubPlan.filter(s => !s.executed);
    if (autoSubPlanSettings && recalculated.length === 0 &&
      planHonoursSettings(players, remainingSubs, halfDurationSeconds, autoSubPlanSettings, half, currentElapsed)) {
      toast({ title: "Plan unchanged", description: "No better alternatives available right now" });
      return;
    }
    // Keep the saved plan if a legacy board could not generate an alternative.
    if (recalculated.length > 0 || remainingSubs.length === 0) {
      setAutoSubPlan([...executedSubs, ...recalculated]);
    } else {
      const benchPlayers = players.filter(p => p.position === null && !p.isInjured);
      if (benchPlayers.length > 0) {
        toast({ title: "Plan unchanged", description: "No replacement plan fits the current lineup and settings" });
        return;
      } else {
        setAutoSubPlan([...executedSubs, ...recalculated]);
      }
    }
    toast({
      title: isUnchanged ? "Plan unchanged" : "Plan regenerated",
      description: isUnchanged
        ? "No better alternatives available right now"
        : `${recalculated.length} substitutions scheduled`,
    });
  }, [autoSubPlan, playersRef, teamSize, toast, gameTimerRef, rotateGkAtHalftime, autoSubPlanSettings]);

  // Keep ref in sync
  regeneratePlanRef.current = handleRegeneratePlan;

  // ── Confirm pending sub ─────────────────────────────────

  const handleConfirmAutoSub = useCallback(() => {
    if (!pendingAutoSub) return;
    const players = playersRef.current;

    const allPendingSubs = getPendingConfirmationMoves(autoSubPlan, [pendingAutoSub, ...pendingBatchSubs]);
    if (allPendingSubs.length === 0) {
      toast({
        title: "Substitution expired",
        description: "The plan changed. Review the next substitution.",
        variant: "destructive",
      });
      setSubConfirmDialogOpen(false);
      setPendingAutoSub(null);
      setPendingBatchSubs([]);
      setSubDuePlayerIds(new Set());
      return;
    }

    const { updatedPlayers, executedSubKeys, skippedSubKeys, successCount } =
      executeSubstitutionWindows(allPendingSubs, players, autoSubPlanSettings?.advancedOverrides?.restrictToPreferredPositions);

    if (successCount > 0) {
      const subDescription = successCount > 1
        ? `Batch sub: ${successCount} substitutions`
        : `Auto-sub: ${pendingAutoSub.playerIn.name} for ${pendingAutoSub.playerOut.name}`;
      pushToUndoHistoryRef.current?.(subDescription, players);
      if (executedSubKeys.includes(getSubKey(pendingAutoSub))) {
        runSubAnimationRef.current?.(
          pendingAutoSub.playerOut.id,
          pendingAutoSub.playerIn.id,
          pendingAutoSub.positionSwap?.player.id,
        );
      }
    }

    let finalPlan = markSubsExecuted(autoSubPlan, executedSubKeys);
    finalPlan = markSubsExecuted(finalPlan, skippedSubKeys, true);

    // Retain the original plan when this window leaves a playable schedule.
    const currentElapsed = gameTimerRef.current?.getElapsedSeconds() || 0;
    const half = gameTimerRef.current?.getCurrentHalf() || 1;
    const minsPerHalf = gameTimerRef.current?.getMinutesPerHalf() || 45;
    const halfDurationSeconds = minsPerHalf * 60;
    const remainingSubs = finalPlan.filter(sub => !sub.executed);

    if (remainingSubs.length > 0) {
      const delaySeconds = calculateSubDelay(
        pendingAutoSub,
        currentElapsed,
        half as 1 | 2,
        halfDurationSeconds
      );
      // Also detect early execution: sub was scheduled later than current time
      const scheduledTime = pendingAutoSub.time;
      const earlyBySeconds = pendingAutoSub.half === (half as 1 | 2)
        ? Math.max(0, scheduledTime - currentElapsed)
        : 0;
      // Late recalc rule: only recalc if the NEXT scheduled sub's time has
      // already passed. Tapping a sub a bit late within its own window
      // shouldn't redistribute anything — we only redistribute when the delay
      // genuinely eats into the next sub's slot.
      const nextScheduled = remainingSubs
        .slice()
        .sort((a, b) => {
          if (a.half !== b.half) return a.half - b.half;
          return a.time - b.time;
        })[0];
      const currentTotalSeconds = (half as 1 | 2) === 1
        ? currentElapsed
        : halfDurationSeconds + currentElapsed;
      const nextTotalSeconds = nextScheduled
        ? (nextScheduled.half === 1 ? nextScheduled.time : halfDurationSeconds + nextScheduled.time)
        : null;
      const isSignificantlyEarly = earlyBySeconds > 30;
      const isSignificantlyLate =
        delaySeconds > 0 && nextTotalSeconds !== null && currentTotalSeconds >= nextTotalSeconds;

      const remainingReplay = executeSubstitutionWindows(remainingSubs, updatedPlayers, autoSubPlanSettings?.advancedOverrides?.restrictToPreferredPositions);
      if (isSignificantlyLate || isSignificantlyEarly || remainingReplay.skippedSubKeys.length > 0) {
        const recalculated = recalculateRemainingPlan(
          updatedPlayers,
          parseInt(teamSize),
          halfDurationSeconds,
          currentElapsed,
          half,
          { ...pendingAutoSub, executed: true },
          rotateGkAtHalftime,
          autoSubPlanSettings,
        );
        const repairedPlan = [...finalPlan.filter(sub => sub.executed), ...recalculated];
        if (recalculated.length > 0 &&
          !assertValidPlan(repairedPlan, { players: updatedPlayers, previousPlan: finalPlan }) &&
          executeSubstitutionWindows(recalculated, updatedPlayers, autoSubPlanSettings?.advancedOverrides?.restrictToPreferredPositions).skippedSubKeys.length === 0) {
          finalPlan = repairedPlan;
        } else {
          finalPlan = markSubsExecuted(finalPlan, remainingReplay.skippedSubKeys, true);
        }
      }
    }

    setAutoSubPlan(finalPlan);
    if (successCount > 0) setPlayers(updatedPlayers);

    const staleCount = skippedSubKeys.length;
    const toastDescription = staleCount > 0
      ? "The lineup changed. Review the remaining substitutions."
      : successCount > 1
        ? `${successCount} substitutions made`
        : `${pendingAutoSub.playerIn.name} replaces ${pendingAutoSub.playerOut.name}`;
    toast({
      title: successCount > 0
        ? (successCount > 1 ? "Substitutions made" : "Substitution made")
        : "Substitution expired",
      description: toastDescription,
    });

    setSubConfirmDialogOpen(false);
    setPendingAutoSub(null);
    setPendingBatchSubs([]);
    setSubDuePlayerIds(new Set());
    if (subDueTimerRef.current) clearTimeout(subDueTimerRef.current);

    if (successCount > 0 && finalPlan.every(sub => sub.executed)) {
      // Keep autoSubActive true so GlobalSubMonitor can still track the game
      // (e.g. for game-finished detection). It will be cleared on game reset.
      toast({ title: "All substitutions complete" });
    }
  }, [
    pendingAutoSub,
    pendingBatchSubs,
    autoSubPlan,
    playersRef,
    teamSize,
    rotateGkAtHalftime,
    autoSubPlanSettings,
    toast,
    pushToUndoHistoryRef,
    runSubAnimationRef,
    setPlayers,
    gameTimerRef,
  ]);

  // ── Skip pending sub ────────────────────────────────────

  const handleSkipAutoSub = useCallback(() => {
    if (!pendingAutoSub) return;
    const players = playersRef.current;

    const allPendingSubs = [pendingAutoSub, ...pendingBatchSubs];
    const skippedKeys = allPendingSubs.map(s => getSubKey(s));
    const updatedPlan = markSubsExecuted(autoSubPlan, skippedKeys, true);

    const currentElapsed = gameTimerRef.current?.getElapsedSeconds() || 0;
    const half = gameTimerRef.current?.getCurrentHalf() || 1;
    const minsPerHalf = gameTimerRef.current?.getMinutesPerHalf() || 45;
    const halfDurationSeconds = minsPerHalf * 60;
    const existingUnexecuted = updatedPlan.filter(s => !s.executed);
    const shouldRecalculate = shouldRecalculateAfterSkip(
      allPendingSubs,
      currentElapsed,
      half,
      halfDurationSeconds
    ) || (pendingAutoSub.half === 2 && pendingAutoSub.time === 0) ||
      (autoSubPlanSettings !== undefined && !planHonoursSettings(
        players, existingUnexecuted, halfDurationSeconds, autoSubPlanSettings, half, currentElapsed,
      ));
    const recalculated = shouldRecalculate
      ? safeRecalculate(
          players,
          halfDurationSeconds,
          currentElapsed,
          half,
          pendingAutoSub,
          existingUnexecuted
        )
      : existingUnexecuted;

    const executedSubs = updatedPlan.filter(s => s.executed);
    const combined = [...executedSubs, ...recalculated];
    const finalPlan = autoSubPlanSettings ? combined : validateAndFixRemainingPlan(combined, players);
    const remainingCount = finalPlan.filter(sub => !sub.executed).length;
    setAutoSubPlan(finalPlan);

    toast({
      title:
        allPendingSubs.length > 1
          ? shouldRecalculate
            ? `${allPendingSubs.length} subs skipped & plan recalculated`
            : `${allPendingSubs.length} subs skipped`
          : shouldRecalculate
            ? "Sub skipped & plan recalculated"
            : "Sub skipped",
      description:
        remainingCount > 0
          ? `${remainingCount} substitution${remainingCount === 1 ? "" : "s"} remaining`
          : "No more planned substitutions",
    });

    skipCooldownRef.current = Date.now();
    setSubConfirmDialogOpen(false);
    setPendingAutoSub(null);
    setPendingBatchSubs([]);
    setSubDuePlayerIds(new Set());
    if (subDueTimerRef.current) clearTimeout(subDueTimerRef.current);
  }, [pendingAutoSub, pendingBatchSubs, autoSubPlan, playersRef, safeRecalculate, shouldRecalculateAfterSkip, toast, gameTimerRef, autoSubPlanSettings]);

  // ── Clock-driven scheduler ──────────────────────────────
  // `checkForDueSubs`, `updateNextSubInfo`, and `checkHalftimeSubs` are
  // produced by `useAutoSubScheduler` (instantiated near the top of the
  // hook). They are re-exported below for backward-compatible call sites
  // in `PitchBoard.tsx` and `GlobalSubMonitor.tsx`.


  return {
    // State
    autoSubPlan,
    autoSubPlanSettings,
    setAutoSubPlan,
    autoSubActive,
    setAutoSubActive,
    autoSubPaused,
    setAutoSubPaused,
    lockedPlayerIds,
    pendingAutoSub,
    setPendingAutoSub,
    pendingBatchSubs,
    setPendingBatchSubs,
    subConfirmDialogOpen,
    setSubConfirmDialogOpen,
    subDuePlayerIds,
    setSubDuePlayerIds,
    nextSubInfo,
    subDueTimerRef,

    // Plan lifecycle
    resetAutoSubs,
    restoreAutoSubs,
    handleStartAutoSubPlan,
    handleCancelAutoSubPlan,
    handleTogglePauseAutoSub,
    handleToggleLockPlayer,
    handleSkipNextSub,
    handleExecuteNow,
    handleRegeneratePlan,
    regeneratePlanRef,

    // Confirm / skip
    handleConfirmAutoSub,
    handleSkipAutoSub,

    // Timer-driven helpers
    checkForDueSubs,
    updateNextSubInfo,
    checkHalftimeSubs,

    // Derived selectors (Step E) — prefer these over inline filters
    // when consuming `autoSubPlan` from UI. See `autoSub/selectors.ts`.
    remainingSubs: selectRemaining(autoSubPlan),
    executedSubs: selectExecuted(autoSubPlan),
    remainingSubCount: selectRemainingCount(autoSubPlan),
    isPlanComplete: selectIsPlanComplete(autoSubPlan),

    // Internal refs (exposed for edge cases)
    skipCooldownRef,
    planActivationTimeRef,
  };

}
