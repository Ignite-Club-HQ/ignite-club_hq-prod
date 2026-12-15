import { useState, type ComponentProps } from "react";
import { useQueryClient } from "@tanstack/react-query";
import { ImagePlus } from "lucide-react";
import { Button } from "@/components/ui/button";
import { HomeWelcomeSection } from "./HomeWelcomeSection";
import { HomeBannerDialog } from "./HomeBannerDialog";
import { EMPTY_HOME_BANNER, homeBannerImage } from "./homeBannerPolicy";
import { homeBannerKey, useHomeBanner } from "./useHomeBanner";

interface Props extends Omit<ComponentProps<typeof HomeWelcomeSection>, "bannerUrl"> {
  userId?: string;
  canManageBanner: boolean;
  clubHasPro: boolean;
}

export function HomeClubWelcome({ userId, canManageBanner, clubHasPro, actions, ...props }: Props) {
  const banner = useHomeBanner(userId, props.activeClubId);
  const client = useQueryClient();
  const [editing, setEditing] = useState(false);
  return <>
    <HomeWelcomeSection key={`${props.activeClubId ?? "my-ignite"}:${banner.data?.imageUrl ?? "none"}:${banner.data?.enabled ?? false}`} {...props} bannerUrl={banner.isError ? null : homeBannerImage(props.activeClubId, banner.data, clubHasPro)} actions={
      <div className="flex shrink-0 items-center gap-1">
        {canManageBanner && <Button variant="ghost" size="icon" className="home-banner-control h-8 w-8 rounded-full" aria-label="Club Home banner" title="Club Home banner" onClick={() => setEditing(true)}><ImagePlus className="h-4 w-4" /></Button>}
        {actions}
      </div>
    } />
    {editing && props.activeClubId && canManageBanner && (banner.isPending || banner.isPlaceholderData ?
      <p role="status" className="text-sm text-muted-foreground">Loading club banner…</p> : banner.isError ?
      <div role="alert" className="flex items-center gap-2 text-sm text-destructive">Couldn't load the club banner.<Button variant="ghost" size="sm" onClick={() => void banner.refetch()}>Try again</Button><Button variant="ghost" size="sm" onClick={() => setEditing(false)}>Close</Button></div> :
      <HomeBannerDialog key={props.activeClubId} clubId={props.activeClubId} initial={banner.data ?? EMPTY_HOME_BANNER} onClose={() => setEditing(false)} onSaved={settings => {
        client.setQueryData(homeBannerKey(userId, props.activeClubId), settings);
        void client.invalidateQueries({ queryKey: ["club-home-banner"] });
      }} />)}
  </>;
}