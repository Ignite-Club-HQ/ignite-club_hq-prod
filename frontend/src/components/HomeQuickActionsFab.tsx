import { resolveAuthBackend } from "@/live/authBackendMode";
import { useState } from "react";
import { useNavigate } from "react-router-dom";
import { Plus, Users, Calendar, ImagePlus, Newspaper } from "lucide-react";
import {
  ResponsiveDialog,
  ResponsiveDialogContent,
  ResponsiveDialogHeader,
  ResponsiveDialogTitle,
  ResponsiveDialogDescription,
} from "@/components/ui/responsive-dialog";
import { CreateActionButton } from "@/components/CreateActionButton";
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
};

export function HomeQuickActionsFab({
  onJoinTeam,
  canCreateEvent = false,
  activeClubFilter,
}: HomeQuickActionsFabProps) {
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
    {
      label: resolveAuthBackend() === "icp" ? "Post Photo" : "Post Photo/Video",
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
  ];

  const renderAction = (item: ActionItem) => (
    <Button
      key={item.label}
      type="button"
      variant="ghost"
      onClick={item.onClick}
      className="min-h-11 h-auto w-full justify-start gap-3 whitespace-normal px-2 py-2 text-left text-base font-normal text-foreground"
    >
      <item.icon className="text-muted-foreground" aria-hidden="true" />
      <span className="min-w-0 flex-1">{item.label}</span>
    </Button>
  );

  return (
    <>
      <CreateActionButton className="h-9 w-9 shadow-sm" ariaLabel="Quick actions" onClick={() => setOpen(true)} />

      <ResponsiveDialog open={open} onOpenChange={setOpen}>
        <ResponsiveDialogContent className="md:max-w-sm md:max-h-[85dvh] md:overflow-y-auto gap-2" scrollWithoutDragging>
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
