import { fireEvent, render, screen } from "@testing-library/react";
import { useRef, useState } from "react";
import { describe, expect, it, vi } from "vitest";
import { useAutoSubs } from "@/hooks/useAutoSubs";
import AutoSubPlanDialog from "./AutoSubPlanDialog";
import { ordinaryWindows } from "./planner/practicalSchedule";
import PreGameLineupScreen from "./PreGameLineupScreen";
import { usePitchBoardLineup, type LineupDeps } from "./hooks/usePitchBoardLineup";
import { usePitchBoardPersistence } from "./hooks/usePitchBoardPersistence";
import { loadPitchState } from "./pitchStateUtils";
import { FORMATIONS, getPositionFromCoords, type Player } from "./types";

const lineup: Player[] = FORMATIONS["7"][0].positions.map((position, index) => {
  const pitchPosition = getPositionFromCoords(position.y, "7");
  return {
    id: `starter-${index}`, name: `Starter ${index}`, position, minutesPlayed: 0,
    currentPitchPosition: pitchPosition,
    assignedPositions: pitchPosition === "GK" ? ["GK"] : ["DEF", "MID", "FWD"],
  };
});
const reserve: Player = {
  id: "reserve", name: "Reserve keeper", position: null, minutesPlayed: 0, assignedPositions: ["GK"],
};
const stadium = { x: 50, y: 50 };
const noGoals: [] = [];
const noop = () => {};

vi.mock("./hooks/useEventLineupSave", () => ({ useEventLineupSave: vi.fn() }));

function Setup({ linkedEventId }: { linkedEventId: string | null }) {
  const [players, setPlayers] = useState([...lineup, reserve]);
  const [showLineup, setShowLineup] = useState(true);
  const [showPlanner, setShowPlanner] = useState(false);
  const [fromSetup, setFromSetup] = useState(false);
  const [editMode, setEditMode] = useState(false);
  const [rotateGkAtHalftime, setRotateGkAtHalftime] = useState(false);
  const [preferredSecondHalfGkId, setPreferredSecondHalfGkId] = useState<string>();
  const playersRef = useRef(players);
  playersRef.current = players;
  const [saved] = useState(() => loadPitchState("setup-test"));
  const { autoSubActive, autoSubPlan, autoSubPlanSettings, handleStartAutoSubPlan } = useAutoSubs({
    initialPlan: saved?.autoSubPlan, initialActive: saved?.autoSubActive,
    initialPlanSettings: saved?.autoSubPlanSettings,
    playersRef, setPlayers, teamSize: "7", rotateGkAtHalftime,
    gameTimerRef: useRef(null), pushToUndoHistoryRef: useRef(null), runSubAnimationRef: useRef(null),
  });
  usePitchBoardPersistence({
    hasInitialized: true, teamId: "setup-test", userId: undefined, teamSize: "7",
    selectedFormation: 0, ballPosition: stadium, players, autoSubPlan, autoSubPlanSettings, autoSubActive,
    autoSubPaused: false, mockMode: false, linkedEventId, goals: noGoals,
    isEventGroup: false, forceEventGroupSync: noop, touchDragPlayer: null, draggedPlayer: null,
  });
  const deps = useRef<LineupDeps | null>(null);
  deps.current = {
    players, setPlayers, teamSize: "7", selectedFormation: 0, miniLeagueTeams: null,
    autoSubActive, selectedTeamForSettings: "both",
    setShowLineupPicker: setShowLineup, setAutoSubPlanDialogOpen: setShowPlanner,
    setAutoSubFromPreGame: setFromSetup, setAutoSubPlanEditMode: setEditMode,
    setPreferredSecondHalfGkId,
    setRotateGkAtHalftime,
    setSelectedFormation: vi.fn(), setPendingFormationChange: vi.fn(), setFormationChangeDialogOpen: vi.fn(),
    autoPlacePlayersOnPitch: rows => rows, autoPlaceMiniLeaguePlayers: rows => rows,
    persistFormationToDb: vi.fn(), notifyFormationOrSizeChange: vi.fn(),
    regeneratePlanRef: useRef(null), toast: vi.fn(),
  };
  const { handleLineupConfirm, handleLineupSkip } = usePitchBoardLineup(deps);
  return <>
    {showLineup && <PreGameLineupScreen
      players={players} teamSize="7" selectedFormation={0} rotateGkAtHalftime={rotateGkAtHalftime}
      onConfirm={handleLineupConfirm} onSkip={handleLineupSkip} onClose={() => setShowLineup(false)}
    />}
    <AutoSubPlanDialog open={showPlanner} onOpenChange={setShowPlanner} players={players} teamSize={7}
      minutesPerHalf={20} editMode={editMode} showStepper={fromSetup}
      rotateGkAtHalftime={rotateGkAtHalftime} preferredSecondHalfGkId={preferredSecondHalfGkId}
      onStartPlan={(plan, effectiveLineup, settings) => handleStartAutoSubPlan(plan, fromSetup, effectiveLineup, settings)}
    />
    {autoSubActive && <p>{autoSubPlan.length} saved substitutions</p>}
    {autoSubPlanSettings?.rotateGkAtHalftime && <p>Halftime keeper rotation saved</p>}
  </>;
}

describe("Auto-subs from Setup", () => {
  it.each(["match-fixture", null])("starts and restores the configured rotation with match link %s", async linkedEventId => {
    localStorage.clear();
    const first = render(<Setup linkedEventId={linkedEventId} />);
    fireEvent.click(screen.getByRole("switch", { name: /rotate gk at half-time/i }));
    fireEvent.click(screen.getByRole("button", { name: /confirm lineup/i }));
    const start = await screen.findByRole("button", { name: "Start Plan" });
    expect(start).toBeEnabled();
    fireEvent.click(start);
    expect(screen.getByText(/[1-9]\d* saved substitutions/)).toBeVisible();
    first.unmount();
    expect(loadPitchState("setup-test")).toMatchObject({
      autoSubActive: true,
      linkedEventId,
      autoSubPlanSettings: { rotationSpeed: 2, rotateGkAtHalftime: true },
      autoSubPlan: expect.arrayContaining([expect.objectContaining({
        half: 2, time: 0, playerIn: expect.objectContaining({ id: reserve.id }),
      })]),
    });
    render(<Setup linkedEventId={linkedEventId} />);
    expect(screen.getByText(/[1-9]\d* saved substitutions/)).toBeVisible();
    expect(screen.getByText("Halftime keeper rotation saved")).toBeVisible();
  });

  it("keeps the plan open when the board refuses to start it", async () => {
    const onStartPlan = vi.fn().mockReturnValue(false);
    const onOpenChange = vi.fn();
    render(<AutoSubPlanDialog open onOpenChange={onOpenChange}
      players={[...lineup, reserve]} teamSize={7} minutesPerHalf={20} rotateGkAtHalftime
      preferredSecondHalfGkId={reserve.id} onStartPlan={onStartPlan}
    />);
    fireEvent.click(await screen.findByRole("button", { name: "Start Plan" }));
    expect(onStartPlan).toHaveBeenCalledOnce();
    expect(onOpenChange).not.toHaveBeenCalled();
    expect(screen.getByRole("dialog", { name: "Auto Substitution Plan" })).toBeVisible();
  });

  it("explains why a keeper-only bench cannot rotate when goalkeeper rotation is off", async () => {
    render(<AutoSubPlanDialog open onOpenChange={noop}
      players={[...lineup, reserve]} teamSize={7} minutesPerHalf={20} rotateGkAtHalftime={false}
      onStartPlan={() => true}
    />);
    expect(await screen.findByText(/only goalkeepers are on the bench/i)).toBeVisible();
    expect(screen.getByRole("button", { name: "Start Plan" })).toBeDisabled();
  });

  it("shows out-of-position assignments and honours the restriction switch", async () => {
    localStorage.clear();
    const roster: Player[] = Array.from({ length: 3 }, (_, index) => ({
      id: `mid-${index}`, name: `Midfielder ${index}`, position: { x: 30, y: 50 },
      currentPitchPosition: "MID", assignedPositions: ["MID"],
    }));
    roster.push({ id: "defender", name: "Defender", position: null, assignedPositions: ["DEF"] });
    render(<AutoSubPlanDialog open onOpenChange={noop} players={roster} teamSize={3}
      minutesPerHalf={10} rotateGkAtHalftime={false} onStartPlan={() => true}
    />);
    expect(await screen.findByText("Outside preferred positions")).toBeVisible();
    expect(screen.getByText(/Defender · Midfield/)).toBeVisible();
    fireEvent.click(screen.getByRole("button", { name: /show expert controls/i }));
    const restrictionSwitch = screen.getByRole("switch", { name: "Only use preferred positions" });
    fireEvent.click(restrictionSwitch);
    expect(await screen.findByText(/no substitutions fit the preferred positions/i)).toBeVisible();
    expect(screen.getByRole("button", { name: "Start Plan" })).toBeDisabled();
    fireEvent.click(restrictionSwitch);
    expect(await screen.findByText("Outside preferred positions")).toBeVisible();
    expect(screen.getByRole("button", { name: "Start Plan" })).toBeEnabled();
  });

  it("requires available starters when the roster changes while Setup is open", () => {
    const onConfirm = vi.fn();
    const screenFor = (players: Player[]) => <PreGameLineupScreen players={players} teamSize="7"
      selectedFormation={0} rotateGkAtHalftime={false} onConfirm={onConfirm} onSkip={noop} onClose={noop}
    />;
    const flexibleReserve = { ...reserve, assignedPositions: [] };
    const { rerender } = render(screenFor([...lineup, flexibleReserve]));
    expect(screen.getByRole("button", { name: /confirm lineup/i })).toBeEnabled();
    rerender(screenFor([...lineup.slice(0, -1), flexibleReserve]));
    const confirm = screen.getByRole("button", { name: /confirm lineup/i });
    expect(confirm).toBeDisabled();
    fireEvent.click(screen.getByRole("button", { name: "Auto-fill all positions" }));
    expect(confirm).toBeEnabled();
    fireEvent.click(confirm);
    expect(onConfirm).toHaveBeenCalledOnce();
  });
});

it("lets a Standard coach explicitly choose a beneficial fifth stoppage", async () => {
  localStorage.clear();
  const roles = ["DEF", "MID", "FWD"] as const;
  const roster: Player[] = [
    { id: "keeper", name: "Keeper", position: { x: 50, y: 6 }, currentPitchPosition: "GK", assignedPositions: ["GK"] },
    ...Array.from({ length: 4 }, (_, i) => ({
      id: `start-${i}`, name: `Starter ${i}`, position: { x: 10 + 15 * i, y: 50 },
      currentPitchPosition: roles[(i + 1) % 3], assignedPositions: [roles[(i + 1) % 3]],
    })),
    ...Array.from({ length: 4 }, (_, i) => ({
      id: `bench-${i}`, name: `Reserve ${i}`, position: null, assignedPositions: [roles[i % 3]],
    })),
  ];
  const onStartPlan = vi.fn<React.ComponentProps<typeof AutoSubPlanDialog>["onStartPlan"]>(() => true);
  render(<AutoSubPlanDialog open onOpenChange={noop}
    players={roster} teamSize={5} minutesPerHalf={10} rotateGkAtHalftime={false}
    disableBatchSubs disablePositionSwaps rotationSpeed={1}
    advancedOverrides={{ restrictToPreferredPositions: true }} onStartPlan={onStartPlan}
  />);
  const option = await screen.findByRole("button", { name: "Use one extra stoppage" });
  expect(screen.getByText("Playing-time target 2.0 min")).toBeVisible();
  fireEvent.click(option);
  fireEvent.click(screen.getByRole("button", { name: "Keep Standard schedule" }));
  fireEvent.click(screen.getByRole("button", { name: "Use one extra stoppage" }));
  fireEvent.click(screen.getByRole("button", { name: "Start Plan" }));
  expect(ordinaryWindows(onStartPlan.mock.calls[0]?.[0] ?? [], 600)).toHaveLength(5);
  expect(onStartPlan).toHaveBeenCalledWith(expect.any(Array), expect.any(Array), expect.objectContaining({
    rotationSpeed: 1,
    maxSpreadMinutes: 2,
    advancedOverrides: { restrictToPreferredPositions: true, practicalSchedule: { extraStoppage: true } },
  }));
});


it("preserves the coach’s extra-stoppage choice when editing an active plan", async () => {
  const onStartPlan = vi.fn(() => true);
  const keeper = lineup.find(player => player.currentPitchPosition === "GK")!;
  const existingPlan = [{ half: 2 as const, time: 0, playerOut: keeper, playerIn: reserve }];
  render(<AutoSubPlanDialog open editMode onOpenChange={noop}
    players={[...lineup, reserve]} teamSize={7} minutesPerHalf={10}
    existingPlan={existingPlan} preferredSecondHalfGkId={reserve.id}
    savedPlanSettings={{
      rotationSpeed: 1, disableBatchSubs: false, disablePositionSwaps: false,
      rotateGkAtHalftime: true, maxSpreadMinutes: 2,
      advancedOverrides: { practicalSchedule: { extraStoppage: true } },
    }}
    onStartPlan={onStartPlan}
  />);
  fireEvent.click(await screen.findByRole("button", { name: "Start Plan" }));
  expect(onStartPlan).toHaveBeenCalledWith(existingPlan, expect.any(Array), expect.objectContaining({
    advancedOverrides: { practicalSchedule: { extraStoppage: true } },
  }));
});
