import { useState } from "react";
import { useNavigate } from "react-router-dom";
import {
  Plus,
  UserPlus,
  Users,
  Trophy,
  Calendar,
  MessageCircle,
  Users2,
  Building2,
  ImagePlus,
  Folder,
  Shield,
  Lock,
  Newspaper,
} from "lucide-react";
import {
  ResponsiveDialog,
  ResponsiveDialogContent,
  ResponsiveDialogHeader,
  ResponsiveDialogTitle,
  ResponsiveDialogDescription,
} from "@/components/ui/responsive-dialog";
import { CreateActionButton } from "@/components/CreateActionButton";
import { Separator } from "@/components/ui/separator";
import { Button } from "@/components/ui/button";
import ClubNewsComposer from "@/components/news/ClubNewsComposer";
import { useNewsPublishableClubs } from "@/features/news/useClubNews";

interface HomeQuickActionsFabProps {
  onInvite: () => void;
  onJoinTeam: () => void;
  hasTeams: boolean;
  canCreateTeam?: boolean;
  canCreateEvent?: boolean;
  canAccessVault?: boolean;
  isAppAdmin?: boolean;
  activeClubFilter?: string | null;
  activeClubName?: string | null;
  hasProContext?: boolean;
}

type ActionItem = {
  label: string;
  icon: typeof Plus;
  onClick: () => void;
  proLocked?: boolean;
};

export function HomeQuickActionsFab({
  onInvite,
  onJoinTeam,
  hasTeams,
  canCreateTeam = false,
  canCreateEvent = false,
  canAccessVault = false,
  isAppAdmin = false,
  activeClubFilter,
  hasProContext = false,
}: HomeQuickActionsFabProps) {
  const proLocked = !hasProContext && !isAppAdmin;

  const [open, setOpen] = useState(false);
  const [composerOpen, setComposerOpen] = useState(false);
  const navigate = useNavigate();
  const { data: publishableClubs = [] } = useNewsPublishableClubs();

  const close = () => setOpen(false);
  const go = (path: string) => {
    close();
    navigate(path);
  };

  // Primary — highest-frequency actions (weekly / monthly use)
  const primary: ActionItem[] = [
    // New-user primary CTAs: if they have no teams yet, surface the setup entry points at the top.
    ...(!hasTeams
      ? [
          {
            label: "Start a Club",
            icon: Building2,
            onClick: () => go("/clubs/new"),
          } as ActionItem,
          {
            label: "Start a Team",
            icon: Users2,
            onClick: () => go("/teams/new"),
          } as ActionItem,
        ]
      : []),
    {
      label: "Post Photo/Video",
      icon: ImagePlus,
      onClick: () => go("/media?upload=1"),
    },
    ...(canCreateEvent
      ? [
          {
            label: "New Event",
            icon: Calendar,
            onClick: () => go("/events/new"),
          } as ActionItem,
        ]
      : []),
    ...(publishableClubs.length > 0
      ? [
          {
            label: "Create News Post",
            icon: Newspaper,
            onClick: () => {
              close();
              setComposerOpen(true);
            },
          } as ActionItem,
        ]
      : []),
    {
      label: "Join Team / Request Access",
      icon: Users,
      onClick: () => {
        close();
        onJoinTeam();
      },
    },
    ...(canAccessVault
      ? [
          {
            label: "Club Files",
            icon: Folder,
            onClick: () => go("/vault"),
            proLocked,
          } as ActionItem,
        ]
      : []),
  ];

  // More — low-frequency administrative actions
  const more: ActionItem[] = [
    {
      label: "New Thread",
      icon: MessageCircle,
      onClick: () => go("/messages?new=picker"),
      proLocked,
    },
    ...(hasTeams
      ? [
          {
            label: "Invite Members",
            icon: UserPlus,
            onClick: () => {
              close();
              onInvite();
            },
          } as ActionItem,
        ]
      : []),
    ...(canCreateTeam
      ? [
          {
            label: "Create Team",
            icon: Users2,
            onClick: () => go("/teams/new"),
          } as ActionItem,
        ]
      : []),
    {
      label: "Create Competition",
      icon: Trophy,
      onClick: () => go("/competitions/new"),
      proLocked,
    },
    ...(!activeClubFilter
      ? [
          {
            label: "Start an Association",
            icon: Building2,
            onClick: () => go("/associations/new"),
            proLocked,
          } as ActionItem,

        ]
      : []),
    ...(isAppAdmin
      ? [
          {
            label: "Admin Tools",
            icon: Shield,
            onClick: () => go("/admin"),
          } as ActionItem,
        ]
      : []),
  ];

  const renderAction = (item: ActionItem) => (
    <Button
      key={item.label}
      type="button"
      variant="ghost"
      onClick={item.onClick}
      className="min-h-11 h-auto w-full justify-start gap-3 whitespace-normal px-2 py-2 text-left font-normal text-foreground"
    >
      <item.icon className="text-muted-foreground" aria-hidden="true" />
      <span className="min-w-0 flex-1">{item.label}</span>
      {item.proLocked && (
        <Lock className="text-muted-foreground" aria-label="Pro only" />
      )}
    </Button>
  );

  return (
    <>
      <CreateActionButton ariaLabel="Quick actions" onClick={() => setOpen(true)} />

      <ResponsiveDialog open={open} onOpenChange={setOpen}>
        <ResponsiveDialogContent className="max-w-sm max-h-[85dvh] overflow-y-auto gap-2">
          <ResponsiveDialogHeader className="text-left px-2 pt-3 pb-2">
            <ResponsiveDialogTitle className="text-base font-semibold">
              Quick Actions
            </ResponsiveDialogTitle>
            <ResponsiveDialogDescription className="sr-only">
              Club and team actions
            </ResponsiveDialogDescription>
          </ResponsiveDialogHeader>

          <div className="pb-2">
            {primary.map(renderAction)}
            <Separator className="my-2" />
            {more.map(renderAction)}
          </div>
        </ResponsiveDialogContent>
      </ResponsiveDialog>

      {composerOpen && (
        <ClubNewsComposer
          open={composerOpen}
          onOpenChange={setComposerOpen}
          defaultClubId={activeClubFilter}
        />
      )}
    </>
  );
}
