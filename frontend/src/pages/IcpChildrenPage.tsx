import { useRef, useState } from "react";
import { useQuery, useMutation, useQueryClient } from "@tanstack/react-query";
import { useNavigate } from "react-router-dom";
import { ArrowLeft, Plus, Trash2, UserPlus, Loader2, Users, X } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Card, CardContent } from "@/components/ui/card";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Badge } from "@/components/ui/badge";
import { NzPrivacyNotice } from "@/components/NzPrivacyNotice";
import { JuniorPrivacyNotice } from "@/components/JuniorPrivacyNotice";
import {
  ResponsiveDialog,
  ResponsiveDialogContent,
  ResponsiveDialogHeader,
  ResponsiveDialogTitle,
  ResponsiveDialogFooter,
} from "@/components/ui/responsive-dialog";
import {
  AlertDialog,
  AlertDialogAction,
  AlertDialogCancel,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogTitle,
} from "@/components/ui/alert-dialog";
import { useToast } from "@/hooks/use-toast";
import { useAuth } from "@/hooks/useAuth";
import type { FeatureBackendContext } from "@/live/featureRouter";
import {
  assertChildSourceMatchesTeam,
  assertMayCreateChild,
  childSourceKey,
  collectVerifiedChildren,
  requireSourceClubCanisterId,
  runForVerifiedOwnedChild,
} from "@/features/membership/icpChildrenGroupSafety";
import { createIcpInviteChild } from "@/features/membership/createIcpInviteChild";
import { verifyIcpChildNameAcrossGroups } from "@/features/membership/verifyIcpChildNameAcrossGroups";
import { isDevTedU10PreviewCandidate, previewDevTedU10Transfer } from "@/features/membership/devTedU10TransferPreflight";
import type { DevTedPreflight } from "@/features/membership/devTedU10TransferPreflight";
import {
  Select, SelectContent, SelectItem, SelectTrigger, SelectValue,
} from "@/components/ui/select";
import { withReadDeadline } from "@/live/readDeadline";

/**
 * Children page for secure sign-in (ICP) users. Child records live on
 * club_domain (no names); names are encrypted on pii_access_control
 * (pii_id = child id, field "name"). All ICP modules load lazily.
 */

interface IcpChild {
  id: string;
  name: string;
  teams: string[];
  isPrimary: boolean;
  sourceClubCanisterId: string;
}
interface TeamOpt { id: string; name: string; club_id: string; club_name: string; sourceClubCanisterId: string }
interface Guardian { principal: string; name: string; isPrimary: boolean; isMe: boolean }

// Cold Children opens may start both preview and full reads concurrently.
// Share one lazy import rather than racing two dynamic feature-router module
// loads; a failed import is evicted so an authenticated retry can recover.
let featureRouterLoad: Promise<typeof import("@/live/featureRouter")> | null = null;
function loadFeatureRouter(): Promise<typeof import("@/live/featureRouter")> {
  if (!featureRouterLoad) {
    featureRouterLoad = import("@/live/featureRouter").catch(error => {
      featureRouterLoad = null;
      throw error;
    });
  }
  return featureRouterLoad;
}
// The same shared import also prevents simultaneous preview/full queries from
// resolving different club-domain actor module instances during a cold open.
let clubReadLoad: Promise<typeof import("@/live/features/club")> | null = null;
function loadClubRead(): Promise<typeof import("@/live/features/club")> {
  if (!clubReadLoad) {
    clubReadLoad = import("@/live/features/club").catch(error => {
      clubReadLoad = null;
      throw error;
    });
  }
  return clubReadLoad;
}

/** Deduplicate simultaneous full/preview authenticated reads of the same
 * source on one signed-in identity. Entries only exist while the call is in
 * flight; neither child data nor identity is persisted or shared remotely. */
const groupChildReads = new WeakMap<object, Map<string, Promise<unknown>>>();
function coalesceOwnChildRead<T>(
  identity: object, sourceKey: string, read: () => Promise<T>,
): Promise<T> {
  let session = groupChildReads.get(identity);
  if (!session) { session = new Map(); groupChildReads.set(identity, session); }
  const existing = session.get(sourceKey);
  if (existing) return existing as Promise<T>;
  const pending = read();
  session.set(sourceKey, pending);
  const forget = () => { if (session?.get(sourceKey) === pending) session.delete(sourceKey); };
  // A stalled IC call must not poison subsequent reads or account retries.
  // The outer read deadline remains authoritative; this only evicts a stale
  // coalescing entry, never retries or writes to a canister.
  const eviction = setTimeout(forget, 20_000);
  const settle = () => { clearTimeout(eviction); forget(); };
  void pending.then(settle, settle);
  return pending;
}

/** Reading all groups is essential even for unassigned children. A child
 * starts with club_id=null, so a clubId lookup cannot recover its source.
 * Require a complete member/shared inventory instead of showing a false empty
 * list when one of the groups is unavailable.
 */
async function readChildrenFromVerifiedSources(mode: 'member' | 'all'): Promise<IcpChild[]> {
  const [{ withFeatureBackend }, club] = await Promise.all([
    loadFeatureRouter(), loadClubRead(),
  ]);
  return withFeatureBackend<IcpChild[]>("membership", {
    supabase: async () => { throw new Error("Internet Identity required to retrieve ICP children"); },
    icp: async scoped => {
      const sourceClubCanisterId = requireSourceClubCanisterId(scoped.target);
      const me = scoped.identity.getPrincipal().toText();
      const rows = await withReadDeadline(
        coalesceOwnChildRead(scoped.identity, `${scoped.target.host}|${sourceClubCanisterId}`,
          () => club.listMyLiveOwnChildren(scoped)),
        "Children in club group", 20_000,
      );
      if (rows.length > 0) {
        // As soon as an authenticated group confirms a child, overlap the
        // PUBLIC PII verification-key read with the rest of cross-group child
        // discovery. Do not block rendering on the crypto SDK import/key read.
        // Keys are never exported to another service or stored in this query.
        void import("@/live/piiVetKeys")
          .then(m => m.prewarmPiiVerificationKey(scoped))
          .catch(() => { /* an optional public-key warm-up must not hide children */ });
      }
      return rows.map(r => ({
        id: r.id, name: "", teams: [...r.teams],
        isPrimary: r.parent?.[0]?.toText() === me,
        sourceClubCanisterId,
      }));
    },
  }, mode === 'member'
    ? { memberGroups: true, merge: parts => collectVerifiedChildren(parts as IcpChild[][]) }
    : { everyGroup: true, requireComplete: true, merge: parts => collectVerifiedChildren(parts as IcpChild[][]) });
}

/** A later action must re-locate the child's *original* group, recheck the
 * caller's child relationship there, and only then write. Never select the
 * destination based on a team ID or default ICP target.
 */
async function withVerifiedChildGroup<T>(
  child: IcpChild,
  run: (ctx: FeatureBackendContext) => Promise<T>,
): Promise<T> {
  const [{ withFeatureBackend }, club] = await Promise.all([
    loadFeatureRouter(), loadClubRead(),
  ]);
  const contexts = await withFeatureBackend<FeatureBackendContext[]>("membership", {
    supabase: async () => { throw new Error("Internet Identity required for child changes"); },
    icp: async scoped =>
      requireSourceClubCanisterId(scoped.target) === child.sourceClubCanisterId ? [scoped] : [],
  }, { everyGroup: true, requireComplete: true, merge: parts => parts.flat() });
  return runForVerifiedOwnedChild(
    child, contexts, ctx => requireSourceClubCanisterId(ctx.target),
    async (ctx, childId) => (await club.listMyLiveOwnChildren(ctx)).some(c => c.id === childId),
    run,
  );
}

export default function IcpChildrenPage() {
  const { user } = useAuth();
  const KEY = ["icp-own-children-all-groups", user?.id];
  const navigate = useNavigate();
  const { toast } = useToast();
  const qc = useQueryClient();
  const [addOpen, setAddOpen] = useState(false);
  const [name, setName] = useState("");
  const [newChildTeamKey, setNewChildTeamKey] = useState("");
  // create_own_child has no request-ID dedupe; lock after an ambiguous outcome.
  const createAttempted = useRef(false);
  const [teamFor, setTeamFor] = useState<IcpChild | null>(null);
  const [guardiansFor, setGuardiansFor] = useState<IcpChild | null>(null);
  const [deleteId, setDeleteId] = useState<IcpChild | null>(null);
  const [tedPreview, setTedPreview] = useState<DevTedPreflight | null>(null);
  const reviewTed = useMutation({
    // Read-only. This never calls create_own_child, set_own_child_team, or
    // PII writes. Every source/target group is verified live on each click.
    mutationFn: () => previewDevTedU10Transfer(window.location.hostname),
    onSuccess: setTedPreview,
    onError: (error: Error) => toast({
      title: "Transfer preview unavailable",
      description: error.message,
      variant: "destructive",
    }),
  });

  // Fast, verified preview: only groups where this account already has
  // membership. It can be incomplete (a guardian may have a child in another
  // group), so NEVER allow mutations or an empty-state claim from this query.
  const memberChildrenQuery = useQuery({
    queryKey: ['icp-member-children-preview', user?.id],
    enabled: !!user,
    retry: false,
    queryFn: () => readChildrenFromVerifiedSources('member'),
    staleTime: 60_000,
  });
  // The full inventory remains authoritative for duplicate prevention,
  // cross-group children and all write controls. It runs independently of the
  // preview and still requires every group to answer successfully.
  const { data: completeChildRows, isLoading: completeLoading, isError, refetch } = useQuery({
    queryKey: KEY,
    enabled: !!user,
    retry: false,
    queryFn: () => readChildrenFromVerifiedSources('all'),
    staleTime: 60_000,
  });
  const inventoryComplete = !!completeChildRows && !isError;
  const childRows = completeChildRows ?? (
    memberChildrenQuery.data?.length ? memberChildrenQuery.data : undefined
  );
  const isLoading = !childRows && completeLoading;

  // Authorized child records reveal independently of private-name unlocking.
  // This separate account-scoped query never changes guardianship or teams.
  const sourceKeys = (childRows ?? []).map(childSourceKey).sort();
  const namesQuery = useQuery({
    queryKey: ['icp-own-child-names-all-groups', user?.id, sourceKeys],
    enabled: !!user && sourceKeys.length > 0,
    retry: false,
    staleTime: 5 * 60_000,
    queryFn: async (): Promise<Record<string, string>> => {
      const [{ withFeatureBackend }, vault, piiKeys] = await Promise.all([
        loadFeatureRouter(), import("@/live/features/vault"), import("@/live/piiVetKeys"),
      ]);
      type SourceNames = { sourceClubCanisterId: string; names: Record<string, string> };
      // The child inventory was already verified across ALL groups. A name
      // only needs to be read from the group that actually owns that child.
      // Most parents belong to that group: prefer the narrower authenticated
      // member-group read instead of repeating a full group/registry sweep.
      const sourceIds = new Set((childRows ?? []).map(child => child.sourceClubCanisterId));
      const scopedRead = async (scoped: FeatureBackendContext): Promise<SourceNames[]> => {
        const sourceClubCanisterId = requireSourceClubCanisterId(scoped.target);
        const ids = (childRows ?? [])
          .filter(child => child.sourceClubCanisterId === sourceClubCanisterId)
          .map(child => child.id);
        if (ids.length === 0) return [{ sourceClubCanisterId, names: {} }];
        // The key is public, but the actual derived vetKey is authorised,
        // transport-encrypted and decrypted only in the user's own browser.
        piiKeys.prewarmPiiVerificationKey(scoped);
        const names = await withReadDeadline(
          vault.resolveLivePiiTextBatch(scoped, ids, 'name', 'read', 'children_page'),
          "Private child names", 30_000,
        );
        return [{ sourceClubCanisterId, names: Object.fromEntries([...names.entries()].map(([id, name]) =>
          [childSourceKey({ id, sourceClubCanisterId }), name])) }];
      };
      const providers = {
        supabase: async (): Promise<SourceNames[]> => {
          throw new Error("Internet Identity required for private child names");
        },
        icp: scopedRead,
      };
      const merge = (parts: unknown[]): SourceNames[] => (parts as SourceNames[][]).flat();
      // Member-group reads are already proven by the caller's membership
      // registry. They exclude unrelated ICP groups and keep the original
      // canister-side child-name authorisation intact.
      const memberParts = await withFeatureBackend<SourceNames[]>(
        "membership", providers, { memberGroups: true, merge },
      );
      if ([...sourceIds].every(id => memberParts.some(part => part.sourceClubCanisterId === id))) {
        return Object.assign({}, ...memberParts.map(part => part.names));
      }
      // A child may still be owned in a group where their guardian no longer
      // has a club membership. Never silently omit those names: fall back to
      // the original complete, verified cross-group read for that case.
      const allParts = await withFeatureBackend<SourceNames[]>(
        "membership", providers, {
          everyGroup: true, requireComplete: true, readDeadlineMs: 35_000, merge,
        },
      );
      return Object.assign({}, ...allParts.map(part => part.names));
    },
  });
  const children = childRows?.map(child => ({
    ...child,
    name: namesQuery.data?.[childSourceKey(child)] ?? child.name,
  }));
  const existingNamesResolved = inventoryComplete && (
    completeChildRows?.length === 0 || (
      namesQuery.isSuccess && !!children?.every(child => !!child.name.trim())
    )
  );

  // Name unlocking is on the critical path; a complete team inventory can
  // issue many separate cross-canister role, profile and team reads. Do not
  // compete with first-paint child/name reads just to enrich team badges.
  // The Add child and Add to team dialogs may start the same authorised query
  // immediately, even when names are still unlocking.
  const needsTeams = addOpen || !!teamFor || namesQuery.isSuccess || namesQuery.isError;
  const { data: teams, isLoading: teamsLoading, isError: teamsError, refetch: refetchTeams } = useQuery({
    queryKey: ["icp-children-teams", user?.id],
    enabled: !!user && needsTeams,
    staleTime: 5 * 60_000,
    retry: false,
    queryFn: async (): Promise<TeamOpt[]> => {
      const [{ withFeatureBackend }, club] = await Promise.all([
        loadFeatureRouter(),
        loadClubRead(),
      ]);
      // The default ctx is Group 1. Discover each group's caller-scoped club
      // roles INSIDE that group; otherwise a Group 2 parent sees no U10 team.
      return withFeatureBackend<TeamOpt[]>("membership", {
        supabase: async () => { throw new Error("Internet Identity required for ICP teams"); },
        icp: async scoped => {
          const sourceClubCanisterId = requireSourceClubCanisterId(scoped.target);
          const grants = await withReadDeadline(
            club.listMyLiveGroupRoleGrants(scoped), "Protected children memberships by group", 20_000,
          );
          const myClubIds = [...new Set(grants.map(g => g.club?.[0]).filter((id): id is string => !!id))];
          const all = await Promise.all(myClubIds.map(async clubId => {
            const [profile, teams] = await withReadDeadline(Promise.all([
              club.getLiveClubProfile(scoped, clubId),
              club.listLiveTeams(scoped, clubId),
            ]), "Children teams in group", 20_000);
            return teams.filter(t => !t.deleted_at_ms?.length).map(t => ({
              id: t.id, name: t.name, club_id: clubId,
              club_name: profile[0]?.name ?? "Club", sourceClubCanisterId,
            }));
          }));
          return all.flat();
        },
      }, { everyGroup: true, requireComplete: true, merge: parts => parts.flat() });
    },
  });
  const teamBySource = new Map((teams ?? []).map(t => [childSourceKey({
    id: t.id, sourceClubCanisterId: t.sourceClubCanisterId,
  }), t]));
  const availableNewChildTeam = (teams ?? []).find(t =>
    childSourceKey({ id: t.id, sourceClubCanisterId: t.sourceClubCanisterId }) === newChildTeamKey);


  const invalidate = () => {
    qc.invalidateQueries({ queryKey: ['icp-member-children-preview', user?.id] });
    qc.invalidateQueries({ queryKey: KEY });
    qc.invalidateQueries({ queryKey: ['icp-own-child-names-all-groups', user?.id] });
    qc.invalidateQueries({ queryKey: ["children"] });
    qc.invalidateQueries({ queryKey: ["own_children"] });
    qc.invalidateQueries({ queryKey: ["icp-children-teams", user?.id] });
  };

  const addChild = useMutation({
    mutationFn: async () => {
      const trimmed = name.trim();
      assertMayCreateChild(trimmed, children, !!existingNamesResolved);
      // Re-read all groups immediately before writing; a cached page list is
      // insufficient protection against another signed-in session.
      await verifyIcpChildNameAcrossGroups(trimmed);
      if (!availableNewChildTeam) throw new Error("Choose an eligible club team before adding a child.");
      if (createAttempted.current) {
        throw new Error("A previous child creation may have succeeded. Check My Children before creating another child.");
      }
      const team = availableNewChildTeam;
      const [{ withFeatureBackend, writeOnce }, club, vault] = await Promise.all([
        loadFeatureRouter(),
        loadClubRead(),
        import("@/live/features/vault"),
      ]);
      return withFeatureBackend("membership", {
        supabase: async () => { throw new Error("Internet Identity child creation cannot use Supabase."); },
        icp: async ctx => {
          const sourceClubCanisterId = requireSourceClubCanisterId(ctx.target);
          if (sourceClubCanisterId !== team.sourceClubCanisterId)
            throw new Error("Club placement changed; no child was created.");
          if (!(await club.isMyLiveClubMember(ctx, team.club_id)))
            throw new Error("You are no longer a member of this club. No child was created.");
          const result = await createIcpInviteChild({
            clubId: team.club_id, teamId: team.id, name: trimmed,
          }, {
            readTeam: async () => (await club.getLiveTeam(ctx, team.id))[0] ?? null,
            createOwnChild: () => {
              if (createAttempted.current) throw new Error("Child creation was already attempted; check My Children.");
              createAttempted.current = true;
              return club.createMyLiveChild(ctx);
            },
            saveName: id => vault.registerLiveChildNamePiiOrThrow(ctx, id, trimmed, ctx.identity.getPrincipal(), team.club_id),
            assignOwnChildToTeam: id => club.setMyLiveChildTeam(ctx, id, team.id, true),
          });
          if (result.status === "linked") createAttempted.current = false;
          const teamLinked = result.status !== "created_unlinked";
          const nameSaved = result.status === "linked" ||
            (result.status === "created_unlinked" && result.nameSaved);
          return {
            id: result.childId, name: nameSaved ? trimmed : "",
            teams: teamLinked ? [team.id] : [],
            isPrimary: true, sourceClubCanisterId,
            status: result.status,
          };
        },
      }, writeOnce({ clubId: team.club_id }));
    },
    onSuccess: (created) => {
      // Show only the confirmed source. Canonical cross-group reads replace
      // this optimistic row and cannot accidentally pick up a Group 1 child.
      qc.setQueryData<IcpChild[]>(KEY, prev => prev && !prev.some(c =>
        childSourceKey(c) === childSourceKey(created)) ? [...prev, created] : prev);
      invalidate();
      setAddOpen(false);
      setName("");
      setNewChildTeamKey("");
      toast(created.status === "linked" ? { title: "Child added to team" } : {
        title: "Child created, setup incomplete",
        description: created.status === "linked_without_name"
          ? "Your child is on the team, but their encrypted name was not confirmed. Check My Children before another attempt."
          : "The child exists, but its team assignment was not confirmed. Check My Children before another attempt.",
        variant: "destructive",
      });
    },
    onError: (e: any) => toast({
      title: "Couldn't finish adding child",
      description: createAttempted.current
        ? "The child may already exist. Check all groups in My Children before trying again."
        : e?.message,
      variant: "destructive",
    }),
  });

  const deleteChild = useMutation({
    mutationFn: async (child: IcpChild) => {
      if (!inventoryComplete) throw new Error("Verify the complete child inventory before making changes.");
      if (!child.isPrimary) throw new Error("Only the primary parent can remove this child.");
      const club = await loadClubRead();
      await withVerifiedChildGroup(child, ctx => club.deleteMyLiveChild(ctx, child.id));
    },
    onMutate: async (child: IcpChild) => {
      setDeleteId(null);
      await qc.cancelQueries({ queryKey: KEY });
      const previous = qc.getQueryData<IcpChild[]>(KEY);
      qc.setQueryData<IcpChild[]>(KEY, prev => prev?.filter(c =>
        childSourceKey(c) !== childSourceKey(child)));
      return { previous };
    },
    onSuccess: () => { invalidate(); toast({ title: "Child removed" }); },
    onError: (e: any, _child, context) => {
      if (context?.previous) qc.setQueryData(KEY, context.previous);
      toast({ title: "Failed to remove child", description: e?.message, variant: "destructive" });
    },
  });

  const setTeam = useMutation({
    mutationFn: async ({ child, team, assigned }: {
      child: IcpChild; team: TeamOpt; assigned: boolean;
    }) => {
      if (!inventoryComplete) throw new Error("Verify the complete child inventory before making changes.");
      assertChildSourceMatchesTeam(child, team);
      if (assigned && child.teams.includes(team.id)) return;
      if (!assigned && !child.teams.includes(team.id))
        throw new Error("Child is not on this team; nothing was changed.");
      const [club, vault] = await Promise.all([
        loadClubRead(), import("@/live/features/vault"),
      ]);
      await withVerifiedChildGroup(child, async ctx => {
        const actual = (await club.getLiveTeam(ctx, team.id))[0];
        if (!actual || actual.club_id !== team.club_id)
          throw new Error("Team or club placement changed; no assignment was made.");
        await club.setMyLiveChildTeam(ctx, child.id, team.id, assigned);
        if (assigned) {
          // The name must be unlocked by the same source group as the child.
          if (child.teams.length === 0 && child.isPrimary && child.name.trim()) {
            await vault.registerLiveChildNamePii(ctx, child.id, child.name.trim(), ctx.identity.getPrincipal(), team.club_id);
          } else {
            await vault.grantLiveClubChildNameRead(ctx, child.id, team.club_id).catch(() => {});
          }
        }
      });
    },
    onSuccess: (_d, v) => { invalidate(); toast({ title: v.assigned ? "Added to team" : "Removed from team" }); },
    onError: (e: any) => toast({ title: "Couldn't update team", description: e?.message, variant: "destructive" }),
  });

  return (
    <div className="py-6 space-y-6">
      <div className="flex items-center justify-between gap-2">
        <div className="flex items-center gap-2">
          <Button variant="ghost" size="icon" onClick={() => navigate(-1)} aria-label="Back">
            <ArrowLeft className="h-5 w-5" />
          </Button>
          <h1 className="text-lg font-bold">Children</h1>
        </div>
        <Button size="sm" disabled={!inventoryComplete} onClick={() => setAddOpen(true)}>
          <Plus className="h-4 w-4 mr-1" /> Add child
        </Button>
      </div>

      {!inventoryComplete && !!children?.length && (
        <p role="status" className="text-sm text-muted-foreground">
          {isError
            ? 'Could not verify all ICP groups. Child changes are disabled until you retry.'
            : 'Checking the remaining ICP groups… Child changes are unavailable until verification finishes.'}
          {isError && <Button variant="outline" size="sm" className="ml-2"
            onClick={() => void refetch()}>Retry verification</Button>}
        </p>
      )}
      {isLoading ? (
        <div className="py-10 flex flex-col items-center gap-3">
          <Loader2 className="h-8 w-8 animate-spin text-primary" />
          <p className="text-muted-foreground">Loading children...</p>
        </div>
      ) : isError && !children ? (
        <div className="space-y-3"><p className="text-muted-foreground">Your children’s details could not be retrieved.</p><Button variant="outline" onClick={() => void refetch()}>Try again</Button></div>
      ) : !children?.length ? (
        <Card>
          <CardContent className="py-10 text-center space-y-3">
            <Users className="h-10 w-10 mx-auto text-muted-foreground" />
            <p className="text-muted-foreground">No children added yet.</p>
            <Button disabled={!inventoryComplete} onClick={() => setAddOpen(true)}><Plus className="h-4 w-4 mr-1" /> Add your first child</Button>
          </CardContent>
        </Card>
      ) : (
        <div className="space-y-3">
          {children.map((c) => (
            <Card key={childSourceKey(c)}>
              <CardContent className="p-4 space-y-3">
                <div className="flex items-start justify-between gap-2">
                  <div>
                    {c.name ? <p className="font-semibold">{c.name}</p> : namesQuery.isFetching ? <div className="h-5 w-32 rounded bg-muted animate-pulse" aria-label="Retrieving child name" /> : <p className="font-semibold text-muted-foreground">Name unavailable</p>}
                    {!c.isPrimary && <p className="text-xs text-muted-foreground">You're a guardian</p>}
                    <p className="text-xs text-muted-foreground">Stored on ICP group {c.sourceClubCanisterId.slice(0, 10)}…</p>
                  </div>
                  <div className="flex gap-1">
                    <Button variant="ghost" size="icon" aria-label="Guardians" disabled={!inventoryComplete} onClick={() => setGuardiansFor(c)}>
                      <UserPlus className="h-4 w-4" />
                    </Button>
                    {c.isPrimary && (
                      <Button variant="ghost" size="icon" aria-label="Remove child" disabled={!inventoryComplete} onClick={() => setDeleteId(c)}>
                        <Trash2 className="h-4 w-4 text-destructive" />
                      </Button>
                    )}
                  </div>
                </div>
                {c.isPrimary && <NzJuniorNoticeForChild child={c} accountId={user?.id} />}
                <div className="flex flex-wrap gap-2">
                  {c.teams.map((tid) => {
                    const t = teamBySource.get(childSourceKey({ id: tid, sourceClubCanisterId: c.sourceClubCanisterId }));
                    return (
                      <Badge key={tid} variant="secondary" className="gap-1">
                        {t ? `${t.name} · ${t.club_name}` : "Team"}
                        <button
                          aria-label="Remove from team"
                          disabled={!t || !inventoryComplete}
                          onClick={() => t && inventoryComplete && setTeam.mutate({ child: c, team: t, assigned: false })}
                        >
                          <X className="h-3 w-3" />
                        </button>
                      </Badge>
                    );
                  })}
                  <Button variant="outline" size="sm" disabled={!inventoryComplete} onClick={() => setTeamFor(c)}>
                    <Plus className="h-3 w-3 mr-1" /> Add to team
                  </Button>
                  {isDevTedU10PreviewCandidate(window.location.hostname, c) && (
                    <Button variant="outline" size="sm" disabled={reviewTed.isPending || !inventoryComplete}
                      onClick={() => reviewTed.mutate()}>
                      {reviewTed.isPending && <Loader2 className="h-3 w-3 mr-1 animate-spin" />}
                      Review U10 move
                    </Button>
                  )}
                </div>
              </CardContent>
            </Card>
          ))}
        </div>
      )}

      {!!children?.some(child => !child.name.trim()) && !namesQuery.isLoading && (
        <Button variant="outline" disabled={namesQuery.isFetching}
          onClick={() => void namesQuery.refetch()}>
          {namesQuery.isFetching && <Loader2 className="h-4 w-4 animate-spin mr-2" />}
          Retry child names
        </Button>
      )}
      <ResponsiveDialog keyboardSafe open={addOpen} onOpenChange={setAddOpen}>
        <ResponsiveDialogContent>
          <ResponsiveDialogHeader><ResponsiveDialogTitle>Add child</ResponsiveDialogTitle></ResponsiveDialogHeader>
          <div className="space-y-2 py-2">
            <JuniorPrivacyNotice />
            <Label htmlFor="icp-child-name">Name</Label>
            <Input id="icp-child-name" value={name} maxLength={120} onChange={(e) => setName(e.target.value)} placeholder="Child's name" />
            <Label htmlFor="icp-new-child-team">Team (required to choose the correct group)</Label>
            <Select value={newChildTeamKey} onValueChange={setNewChildTeamKey}>
              <SelectTrigger id="icp-new-child-team"><SelectValue placeholder="Select your club team" /></SelectTrigger>
              <SelectContent>
                {(teams ?? []).map(t => (
                  <SelectItem key={childSourceKey({ id: t.id, sourceClubCanisterId: t.sourceClubCanisterId })}
                    value={childSourceKey({ id: t.id, sourceClubCanisterId: t.sourceClubCanisterId })}>
                    {t.name} · {t.club_name}
                  </SelectItem>
                ))}
              </SelectContent>
            </Select>
            {children?.some(c => c.isPrimary) && <p className="text-xs text-muted-foreground">
              Existing children in another ICP group cannot be copied or re-created here.
              Confirm their names and group before requesting a transfer.
            </p>}
            {teamsLoading && <p role="status" className="text-xs text-muted-foreground">Loading eligible teams…</p>}
            {teamsError && <Button type="button" size="sm" variant="outline" onClick={() => void refetchTeams()}>Retry team lookup</Button>}
            {!teamsLoading && !teamsError && !teams?.length && <p className="text-xs text-muted-foreground">No eligible team found. Join a club team first.</p>}
          </div>
          <ResponsiveDialogFooter>
            <Button onClick={() => addChild.mutate()} disabled={!name.trim() || !availableNewChildTeam || !existingNamesResolved || createAttempted.current || addChild.isPending}>
              {addChild.isPending && <Loader2 className="h-4 w-4 mr-2 animate-spin" />} Add child
            </Button>
          </ResponsiveDialogFooter>
        </ResponsiveDialogContent>
      </ResponsiveDialog>

      <ResponsiveDialog keyboardSafe open={!!teamFor} onOpenChange={(o) => !o && setTeamFor(null)}>
        <ResponsiveDialogContent>
          <ResponsiveDialogHeader><ResponsiveDialogTitle>Add {teamFor?.name} to a team</ResponsiveDialogTitle></ResponsiveDialogHeader>
          <div className="space-y-2 py-2 max-h-[60vh] overflow-y-auto">
            {(teams ?? []).filter(t =>
              t.sourceClubCanisterId === teamFor?.sourceClubCanisterId && !teamFor?.teams.includes(t.id)
            ).map((t) => (
              <Button
                key={childSourceKey({ id: t.id, sourceClubCanisterId: t.sourceClubCanisterId })}
                variant="outline"
                className="w-full justify-start"
                disabled={setTeam.isPending}
                onClick={() => { setTeam.mutate({ child: teamFor!, team: t, assigned: true }); setTeamFor(null); }}
              >
                {t.name} <span className="ml-2 text-xs text-muted-foreground">{t.club_name}</span>
              </Button>
            ))}
            {teams && teams.filter(t =>
              t.sourceClubCanisterId === teamFor?.sourceClubCanisterId && !teamFor?.teams.includes(t.id)
            ).length === 0 && (
              <p className="text-sm text-muted-foreground">
                No available team in this child's original canister group.
                A child cannot be moved to another group by selecting a team.
              </p>
            )}
            {teamsError && (
              <Button type="button" variant="outline" onClick={() => void refetchTeams()}>
                Could not load teams. Retry
              </Button>
            )}
            {!teams && !teamsError && <Loader2 className="h-5 w-5 animate-spin mx-auto" />}
          </div>
        </ResponsiveDialogContent>
      </ResponsiveDialog>

      <ResponsiveDialog keyboardSafe open={!!tedPreview} onOpenChange={open => { if (!open) setTedPreview(null); }}>
        <ResponsiveDialogContent>
          <ResponsiveDialogHeader>
            <ResponsiveDialogTitle>Read-only transfer review: Ted to U10</ResponsiveDialogTitle>
          </ResponsiveDialogHeader>
          {tedPreview && (
            <div className="space-y-3 text-sm">
              <p>Verified Ted's exact encrypted name, primary Parent, source child record,
                sole guardian, empty source team assignments, active U10 membership,
                and that this Parent has no children in destination Group 2.</p>
              <p><strong>Original record:</strong> {tedPreview.sourceChildId}</p>
              <p><strong>From:</strong> Group 1 ({tedPreview.sourceCanister.slice(0, 12)}…)</p>
              <p><strong>To:</strong> ChatGPT Plugin Test U10, Group 2 ({tedPreview.targetCanister.slice(0, 12)}…)</p>
              <p className="text-muted-foreground">
                No move, duplicate, child creation, guardian update or deletion has been performed.
                Current canisters do not support importing a single existing child across groups.
                A separately approved implementation and verification are required before any write.
              </p>
            </div>
          )}
          <ResponsiveDialogFooter>
            <Button variant="outline" onClick={() => setTedPreview(null)}>Close</Button>
          </ResponsiveDialogFooter>
        </ResponsiveDialogContent>
      </ResponsiveDialog>
      {guardiansFor && (
        <GuardiansDialog child={guardiansFor} teamIds={guardiansFor.teams} onClose={() => setGuardiansFor(null)} onChanged={invalidate} />
      )}

      <AlertDialog open={!!deleteId} onOpenChange={(o) => !o && setDeleteId(null)}>
        <AlertDialogContent>
          <AlertDialogHeader>
            <AlertDialogTitle>Remove child?</AlertDialogTitle>
            <AlertDialogDescription>This removes the child from your account, their teams and other guardians.</AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter>
            <AlertDialogCancel>Cancel</AlertDialogCancel>
            <AlertDialogAction onClick={() => deleteId && deleteChild.mutate(deleteId)}>Remove</AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>
    </div>
  );
}

function NzJuniorNoticeForChild({ child, accountId }: { child: IcpChild; accountId?: string }) {
  const cache = useQueryClient();
  const key = ["nz-junior-privacy-notice", accountId, childSourceKey(child)];
  const notice = useQuery({
    queryKey: key,
    enabled: !!accountId,
    staleTime: 60_000,
    retry: false,
    queryFn: async () => {
      const { readLiveNzJuniorNotice } = await loadClubRead();
      return withVerifiedChildGroup(child, ctx => readLiveNzJuniorNotice(ctx, child.id));
    },
  });
  const acknowledge = useMutation({
    mutationFn: async (version: string) => {
      const { acknowledgeLiveNzJuniorNotice } = await loadClubRead();
      return withVerifiedChildGroup(child, ctx => acknowledgeLiveNzJuniorNotice(ctx, child.id, version));
    },
    onSuccess: (saved) => cache.setQueryData(key, saved),
  });
  if (notice.isError) {
    return <Button variant="link" size="sm" onClick={() => void notice.refetch()}>Retry privacy notice</Button>;
  }
  if (!notice.data) return null;
  const current = notice.data;
  return (
    <div className="space-y-2">
      <NzPrivacyNotice notice={current} kind="junior" />
      {current.proof[0] ? (
        <p className="text-sm text-muted-foreground" role="status">Privacy notice acknowledged.</p>
      ) : (
        <Button size="sm" variant="outline" disabled={acknowledge.isPending}
          onClick={() => acknowledge.mutate(current.version)}>
          {acknowledge.isPending ? "Recording…" : "Acknowledge privacy notice"}
        </Button>
      )}
      {acknowledge.isError && <p className="text-sm text-destructive" role="alert">The acknowledgement could not be saved. Try again.</p>}
    </div>
  );
}

function GuardiansDialog({ child, teamIds, onClose, onChanged }: { child: IcpChild; teamIds: string[]; onClose: () => void; onChanged: () => void }) {
  const { toast } = useToast();
  const qc = useQueryClient();
  const key = ["icp-child-guardians", childSourceKey(child)];

  const { data, isLoading } = useQuery({
    queryKey: key,
    queryFn: async () => {
      const club = await loadClubRead();
      const { listLiveProfilesByIds, accountIdForPrincipal } = await import("@/live/features/identityAccessClient");
      const { listLiveTeamRoleGrants } = await import("@/live/features/membership");
      return withVerifiedChildGroup(child, async ctx => {
      const me = ctx.identity.getPrincipal().toText();
      const principals = ((await club.listLiveChildGuardians(ctx, child.id)) as any[]).map((p) => p.toText());
      // Candidates: members of the child's teams.
      const grants = (await Promise.all(teamIds.map((t) => listLiveTeamRoleGrants(ctx, t).catch(() => [])))).flat() as any[];
      const candidates = Array.from(new Set(grants.map((g) => g.user?.toText?.()).filter(Boolean))) as string[];
      const all = Array.from(new Set([...principals, ...candidates]));
      const accIds = await Promise.all(all.map((p) => accountIdForPrincipal(p)));
      const profiles = (await listLiveProfilesByIds(ctx, accIds.filter(Boolean) as string[]).catch(() => [])) as any[];
      const nameByAcc = new Map(profiles.map((p) => [p.account_id, p.display_name]));
      const nameOf = (p: string) => {
        if (p === me) return "You";
        const a = accIds[all.indexOf(p)];
        return (a && nameByAcc.get(a)) || "Member";
      };
      const guardians: Guardian[] = principals.map((p) => ({
        principal: p,
        name: nameOf(p),
        isPrimary: p === me ? child.isPrimary : false,
        isMe: p === me,
      }));
      const addable = candidates.filter((p) => !principals.includes(p) && p !== me).map((p) => ({ principal: p, name: nameOf(p) }));
      return { guardians, addable };
      });
    },
  });

  const change = useMutation({
    mutationFn: async ({ principal, linked }: { principal: string; linked: boolean }) => {
      const [club, vault, { Principal }] = await Promise.all([
        loadClubRead(), import("@/live/features/vault"), import("@icp-sdk/core/principal"),
      ]);
      const p = Principal.fromText(principal);
      await withVerifiedChildGroup(child, async ctx => {
        await club.setMyLiveChildGuardian(ctx, child.id, p, linked);
        if (linked) await vault.grantLiveGuardianChildNameRead(ctx, child.id, p);
        else await vault.revokeLivePiiRead(ctx, child.id, "name", p).catch(() => {});
      });
    },
    onSuccess: (_d, v) => {
      qc.invalidateQueries({ queryKey: key });
      onChanged();
      toast({ title: v.linked ? "Guardian added" : "Guardian removed" });
      if (!v.linked && data?.guardians.find((g) => g.principal === v.principal)?.isMe) onClose();
    },
    onError: (e: any) => toast({ title: "Couldn't update guardians", description: e?.message, variant: "destructive" }),
  });

  return (
    <ResponsiveDialog keyboardSafe open onOpenChange={(o) => !o && onClose()}>
      <ResponsiveDialogContent>
        <ResponsiveDialogHeader><ResponsiveDialogTitle>Guardians for {child.name}</ResponsiveDialogTitle></ResponsiveDialogHeader>
        {isLoading || !data ? (
          <Loader2 className="h-5 w-5 animate-spin mx-auto my-6" />
        ) : (
          <div className="space-y-4 py-2 max-h-[60vh] overflow-y-auto">
            <div className="space-y-2">
              {data.guardians.map((g) => (
                <div key={g.principal} className="flex items-center justify-between rounded-md border p-2">
                  <span className="text-sm">{g.name}{g.isPrimary && <span className="ml-2 text-xs text-muted-foreground">Primary parent</span>}</span>
                  {((child.isPrimary && !g.isMe) || (!child.isPrimary && g.isMe)) && (
                    <Button variant="ghost" size="sm" disabled={change.isPending} onClick={() => change.mutate({ principal: g.principal, linked: false })}>
                      {g.isMe ? "Leave" : "Remove"}
                    </Button>
                  )}
                </div>
              ))}
            </div>
            {child.isPrimary && (
              <div className="space-y-2">
                <p className="text-sm font-medium">Add a guardian from {child.name}'s teams</p>
                {data.addable.length === 0 ? (
                  <p className="text-xs text-muted-foreground">
                    {teamIds.length ? "No other team members to add." : "Add the child to a team first, then pick the other parent from that team."}
                  </p>
                ) : (
                  data.addable.map((m) => (
                    <div key={m.principal} className="flex items-center justify-between rounded-md border p-2">
                      <span className="text-sm">{m.name}</span>
                      <Button size="sm" variant="outline" disabled={change.isPending} onClick={() => change.mutate({ principal: m.principal, linked: true })}>
                        Add
                      </Button>
                    </div>
                  ))
                )}
              </div>
            )}
          </div>
        )}
      </ResponsiveDialogContent>
    </ResponsiveDialog>
  );
}
