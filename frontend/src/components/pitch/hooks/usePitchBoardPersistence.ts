import { useEffect, useRef } from "react";
import { supabase } from "@/integrations/supabase/client";
import { savePitchState } from "../pitchStateUtils";
import { resolveAuthBackend } from "@/live/authBackendMode";
import { withFeatureBackend } from "@/live/featureRouter";
import { writeOnce } from "@/live/clubScope";
import { pitchNotificationState } from "@/lib/pitchSubPreview";
import { buildEventLineupSnapshot } from "../eventLineupRepository";
import { useEventLineupSave } from "./useEventLineupSave";
import type { AutoSubPlanSettings } from "../planner/advancedOverrides";
import type { Player, TeamSize, SubstitutionEvent, Goal } from "../types";

interface UsePitchBoardPersistenceArgs {
  hasInitialized: boolean;
  teamId: string;
  userId: string | undefined;
  players: Player[];
  teamSize: TeamSize;
  selectedFormation: number;
  ballPosition: { x: number; y: number };
  autoSubPlan: SubstitutionEvent[];
  autoSubPlanSettings?: AutoSubPlanSettings;
  subAlertRunId?: string;
  lastTimerSeconds?: number;
  autoSubActive: boolean;
  autoSubPaused: boolean;
  mockMode: boolean;
  linkedEventId: string | null;
  goals: Goal[];
  isEventGroup: boolean;
  forceEventGroupSync: () => void;
  touchDragPlayer: unknown;
  draggedPlayer: unknown;
  readOnly?: boolean;
}

/**
 * Step 9c — Persistence effects for PitchBoard.
 *
 * 1) Save to localStorage on commit, debounced only during active drag,
 *    then trigger event-group sync.
 * 2) `active_games.pitch_state` mirror for the auto-sub plan so unlinked
 *    boards still feed GlobalSubMonitor's cron `pending_sub` push.
 */
export function usePitchBoardPersistence({
  hasInitialized,
  teamId,
  userId,
  players,
  teamSize,
  selectedFormation,
  ballPosition,
  autoSubPlan,
  autoSubPlanSettings,
  subAlertRunId,
  lastTimerSeconds,
  autoSubActive,
  autoSubPaused,
  mockMode,
  linkedEventId,
  goals,
  isEventGroup,
  forceEventGroupSync,
  touchDragPlayer,
  draggedPlayer,
  readOnly = false,
}: UsePitchBoardPersistenceArgs) {
  // Save pitch state to localStorage whenever it changes (only after
  // initialization). Debounced to avoid excessive saves during drag.
  useEffect(() => {
    if (!hasInitialized || readOnly) return;

    const save = () => {
      savePitchState(teamId, {
        players,
        teamSize,
        selectedFormation,
        ballPosition,
        autoSubPlan,
        autoSubPlanSettings,
        lastTimerSeconds,
        ...(subAlertRunId ? { subAlertRunId } : {}),
        autoSubActive,
        autoSubPaused,
        mockMode,
        linkedEventId,
        goals,
      });

      if (isEventGroup) {
        forceEventGroupSync();
      }
    };
    if (touchDragPlayer === null && draggedPlayer === null) {
      save();
      return;
    }
    const timer = setTimeout(save, 300);
    return () => clearTimeout(timer);
  }, [
    hasInitialized, teamId, players, teamSize, selectedFormation, ballPosition,
    autoSubPlan, autoSubPlanSettings, subAlertRunId, lastTimerSeconds, autoSubActive, autoSubPaused, mockMode, linkedEventId, goals,
    isEventGroup, forceEventGroupSync, touchDragPlayer, draggedPlayer, readOnly,
  ]);

  // Mirror auto-sub plan + roster into active_games.pitch_state whenever the
  // plan changes, regardless of whether the board is linked to an event.
  // GlobalSubMonitor's full sync is gated on `linkedEventId`, so without this
  // a coach who plans subs on an unlinked board would never get the cron
  // `pending_sub` push because `pitch_state.autoSubPlan` stays empty.
  const lastPlanSyncRef = useRef<string>("");
  useEffect(() => {
    if (!hasInitialized || readOnly || !userId || !teamId || isEventGroup || resolveAuthBackend() === 'icp') return;
    if (!autoSubActive && !mockMode) return;

    const plan = pitchNotificationState({ autoSubPlan, autoSubActive, mockMode });
    const signature = JSON.stringify({
      teamId,
      linkedEventId,
      n: plan.autoSubPlan.length,
      a: plan.autoSubActive,
      settings: autoSubPlanSettings,
      ids: plan.autoSubPlan.map(s => `${s.half}-${s.time}-${s.playerOut.id}-${s.playerIn.id}-${s.executed ? 1 : 0}`),
    });
    if (signature === lastPlanSyncRef.current) return;

    const t = setTimeout(() => {
      lastPlanSyncRef.current = signature;
      void withFeatureBackend("events", {
        supabase: async () => {
          const { error } = await supabase
            .from("active_games")
            .update({
              pitch_state: {
                sport: "soccer",
                autoSubActive: plan.autoSubActive,
                autoSubPlan: plan.autoSubPlan,
                autoSubPlanSettings,
                players,
                linkedEventId,
              } as any,
              updated_at: new Date().toISOString(),
            })
            .eq("team_id", teamId)
            .eq("is_active", true);
          if (error) console.warn("[PitchBoard] auto-sub plan sync failed", error);
        },
        // Shared ICP snapshots belong only to the revision-CAS owner.
        icp: async () => {},
      }, writeOnce({ teamId })).catch((error) => console.warn("[PitchBoard] auto-sub plan sync failed", error));
    }, 800);
    return () => clearTimeout(t);
  }, [hasInitialized, readOnly, userId, teamId, isEventGroup, mockMode, autoSubActive, autoSubPlan, autoSubPlanSettings, players, linkedEventId]);

  // Durable per-event lineup mirror (`event_lineups`). Unlike the localStorage
  // copy, this follows the coach to any device and survives cache clears.
  // Only the planned lineup is stored — never minutes, goals or the live plan.
  useEventLineupSave(hasInitialized && !readOnly && !mockMode && !isEventGroup && linkedEventId && teamId
    && players.some(player => player.position !== null)
    ? { eventId: linkedEventId, teamId, userId, snapshot: buildEventLineupSnapshot({ players, teamSize, selectedFormation, ballPosition }) }
    : null);
}
