import { Suspense, type ComponentProps } from "react";
import { MINI_LEAGUES_ENABLED } from "@/lib/miniLeaguesFeature";
import { ContactClubButton } from "@/components/ContactClubButton";
import { ContactCompetitionAdminsList } from "@/components/competitions/ContactCompetitionAdminsButton";
import { HomeQuickActionsFab } from "@/components/HomeQuickActionsFab";
import { MiniLeagueGameWidgets } from "@/components/MiniLeagueGameWidgets";
import { NextUpCarousel } from "@/components/NextUpCarousel";
import { UpcomingClassesWidget } from "@/components/UpcomingClassesWidget";
import { LazyMount } from "@/components/LazyMount";
import { lazyWithRetry } from "@/lib/lazyWithRetry";
import { DesktopActionBar } from "./DesktopActionBar";
import ClubNewsSection from "./ClubNewsSection";
import { HomeInitialSkeleton, HomeMyTeamsSkeleton } from "./HomeLoadingSkeletons";
import { HomeWelcomeGetStarted } from "./HomeWelcomeGetStarted";
import { HomeClubWelcome } from "./HomeClubWelcome";
import { canManageHomeBanner } from "./homeBannerPolicy";
import { HomeGameTimerRuntime } from "./HomePitchBoardRuntime";

const AccountRecoveryBanner = lazyWithRetry(() =>
  import("@/components/AccountRecoveryBanner").then((module) => ({
    default: module.AccountRecoveryBanner,
  })),
);
const NativeAppDownloadBanner = lazyWithRetry(() =>
  import("@/components/NativeAppDownloadBanner").then((module) => ({
    default: module.NativeAppDownloadBanner,
  })),
);
const HomeInviteFlow = lazyWithRetry(
  () => import("@/components/HomeInviteFlow"),
);
const myTeamsCarouselImport = () =>
  import("@/components/MyTeamsPremiumCarousel").then((module) => ({
    default: module.MyTeamsPremiumCarousel,
  }));
myTeamsCarouselImport();
const MyTeamsPremiumCarousel = lazyWithRetry(myTeamsCarouselImport);

interface HomeDashboardRole {
  role: string;
  club_id?: string | null;
  team_id?: string | null;
}

interface HomeDashboardOverviewProps {
  firstName: string;
  namePending?: boolean;
  email?: string;
  activeClubName: string | null;
  activeClubFilter: string | null;
  isNewUserEmptyState: boolean;
  userRoles: HomeDashboardRole[] | undefined;
  canAccessVault: boolean;
  isAppAdmin: boolean;
  hasProContext: boolean;
  clubBannerHasPro?: boolean;
  showContent: boolean;
  homeAdContainerRef?: (element: HTMLDivElement | null) => void;
  events: ComponentProps<typeof NextUpCarousel>["events"];
  eventsLoading: boolean;
  onNextUpReadyChange: (ready: boolean) => void;
  onMyTeamsReadyChange: (ready: boolean) => void;
  onInvite: () => void;
  onJoinTeam: () => void;
  onOpenVault: () => void;
  editableTeams: Array<{ id: string; name: string; club_id: string }> | undefined;
  readOnlyTeams: Array<{ id: string; name: string; club_id: string }> | undefined;
  onOpenPitchBoard: (
    teamId: string,
    teamName: string,
    readOnly: boolean,
  ) => void;
  userId?: string;
  onAccountRecovered: () => void;
  memberInviteOpen: boolean;
  onMemberInviteOpenChange: (open: boolean) => void;
}

export function HomeDashboardOverview({
  firstName,
  namePending = false,
  email,
  activeClubName,
  activeClubFilter,
  isNewUserEmptyState,
  userRoles,
  canAccessVault,
  isAppAdmin,
  hasProContext,
  clubBannerHasPro = hasProContext,
  showContent,
  homeAdContainerRef,
  events,
  eventsLoading,
  onNextUpReadyChange,
  onMyTeamsReadyChange,
  onInvite,
  onJoinTeam,
  onOpenVault,
  editableTeams,
  readOnlyTeams,
  onOpenPitchBoard,
  userId,
  onAccountRecovered,
  memberInviteOpen,
  onMemberInviteOpenChange,
}: HomeDashboardOverviewProps) {
  const hasTeams = !!userRoles?.some((role) => role.team_id);
  const canCreateTeam = !!userRoles?.some(
    (role) =>
      (role.role === "club_admin" &&
        (!activeClubFilter || role.club_id === activeClubFilter)) ||
      role.role === "app_admin",
  );
  const canCreateEvent = !!userRoles?.some((role) =>
    ["app_admin", "club_admin", "team_admin", "coach", "committee_member"].includes(
      role.role,
    ),
  );

  return (
    <>
      <HomeClubWelcome
        userId={userId}
        canManageBanner={canManageHomeBanner(isAppAdmin, activeClubFilter, userRoles, clubBannerHasPro)}
        clubHasPro={clubBannerHasPro}
        activeClubId={activeClubFilter}
        activeClubName={activeClubName}
        greeting={
          namePending ? (
            <span className="inline-flex items-center gap-2">
              Welcome
              <span
                className="inline-block h-6 w-24 animate-pulse rounded-md bg-muted"
                aria-label="Loading your name"
              />
              ! 👋
            </span>
          ) : (
            <>Welcome{firstName ? `, ${firstName}` : ""}! 👋</>
          )
        }
        actions={
          !isNewUserEmptyState ? (
            <div className="lg:hidden">
              <HomeQuickActionsFab
                onInvite={onInvite}
                onJoinTeam={onJoinTeam}
                hasTeams={hasTeams}
                canCreateTeam={canCreateTeam}
                canCreateEvent={canCreateEvent}
                canAccessVault={canAccessVault}
                isAppAdmin={isAppAdmin}
                activeClubFilter={activeClubFilter}
                activeClubName={activeClubName}
                hasProContext={hasProContext}
              />
            </div>
          ) : null
        }
      />

      {!isNewUserEmptyState && (
        <DesktopActionBar
          onInvite={onInvite}
          onJoinTeam={onJoinTeam}
          hasTeams={hasTeams}
          canCreateTeam={canCreateTeam}
          canCreateEvent={canCreateEvent}
          isAppAdmin={isAppAdmin}
          activeClubFilter={activeClubFilter}
        />
      )}

      {isNewUserEmptyState && (
        <HomeWelcomeGetStarted
          firstName={firstName}
          email={email}
          onFindOrJoin={onJoinTeam}
        />
      )}

      <div className="relative [overflow-anchor:none]">
        {!showContent && <HomeInitialSkeleton />}
        <div
          className={
            showContent
              ? "space-y-8 soft-reveal"
              : "absolute inset-x-0 top-0 space-y-8 opacity-0 pointer-events-none"
          }
          aria-hidden={!showContent}
        >
          <NextUpCarousel
            events={events}
            isLoading={eventsLoading}
            onReadyChange={onNextUpReadyChange}
          />
          {showContent && !isNewUserEmptyState && homeAdContainerRef && (
            <div ref={homeAdContainerRef} className="empty:hidden" />
          )}
          <Suspense fallback={<HomeMyTeamsSkeleton />}>
            <MyTeamsPremiumCarousel
              onReadyChange={onMyTeamsReadyChange}
            />
          </Suspense>
          <Suspense fallback={null}>
            <ClubNewsSection />
          </Suspense>
        </div>
      </div>

      {showContent && (
        <>
          <HomeGameTimerRuntime
            userRoles={userRoles}
            isAppAdmin={isAppAdmin}
            editableTeams={editableTeams}
            readOnlyTeams={readOnlyTeams}
            onOpenPitchBoard={onOpenPitchBoard}
          />
          {MINI_LEAGUES_ENABLED && <MiniLeagueGameWidgets activeClubFilter={activeClubFilter} />}
          {userId && (
            <Suspense fallback={null}>
              <AccountRecoveryBanner
                userId={userId}
                onRecovered={onAccountRecovered}
              />
            </Suspense>
          )}
          <Suspense fallback={null}>
            <NativeAppDownloadBanner />
          </Suspense>
          {memberInviteOpen && (
            <Suspense fallback={null}>
              <HomeInviteFlow
                open={memberInviteOpen}
                onOpenChange={onMemberInviteOpenChange}
              />
            </Suspense>
          )}
          <LazyMount minHeight={60}>
            <UpcomingClassesWidget />
          </LazyMount>
          <LazyMount minHeight={48}>
            <ContactClubButton clubFilter={activeClubFilter} compact />
            <ContactCompetitionAdminsList clubFilter={activeClubFilter} compact />
          </LazyMount>
        </>
      )}
    </>
  );
}
