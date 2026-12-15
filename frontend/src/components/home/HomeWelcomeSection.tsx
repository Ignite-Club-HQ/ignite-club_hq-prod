import { useState, type ReactNode } from "react";
import { Link } from "react-router-dom";
import { ChevronRight } from "lucide-react";
import { useSignedPhotoUrl } from "@/hooks/useSignedPhotoUrl";

interface HomeWelcomeSectionProps {
  greeting: ReactNode;
  activeClubId: string | null;
  activeClubName: string | null;
  /** Optional club panoramic banner; only shown when the selected club enabled it. */
  bannerUrl?: string | null;
  actions?: ReactNode;
}

/**
 * Adaptive Home welcome: Ignite-tinted for My Ignite, club-tinted (the club
 * theme drives --primary) for a selected club, and photographic only when the
 * selected club supplies an enabled banner.
 */
export function HomeWelcomeSection({
  greeting,
  activeClubId,
  activeClubName,
  bannerUrl,
  actions,
}: HomeWelcomeSectionProps) {
  const { signedUrl, isLoading } = useSignedPhotoUrl(activeClubId ? bannerUrl : null);
  const [imageFailed, setImageFailed] = useState(false);
  const showBanner = !!activeClubId && !!bannerUrl && !!signedUrl && !isLoading && !imageFailed;
  const kicker = activeClubName ? (
    <p
      className={`truncate text-[11px] font-semibold uppercase tracking-[0.08em] ${
        showBanner ? "home-banner-accent" : "text-primary/80"
      }`}
    >
      {activeClubName}
    </p>
  ) : null;
  const subtitle = "Here's what's coming up";

  const viewClub = activeClubId ? (
    <Link
      to={`/clubs/${activeClubId}`}
      className={`inline-flex items-center gap-0.5 text-[13px] font-medium transition-opacity hover:opacity-80 ${
        showBanner ? "home-banner-accent" : "text-primary"
      }`}
    >
      View club <ChevronRight className="h-3.5 w-3.5" aria-hidden="true" />
    </Link>
  ) : null;

  if (showBanner && signedUrl) {
    return (
      <section className="relative overflow-hidden rounded-2xl border border-border/70 dark:border-transparent" data-testid="home-welcome">
        <img src={signedUrl} alt="" fetchPriority="high" loading="eager" decoding="async" className="absolute inset-0 h-full w-full object-cover" onError={() => setImageFailed(true)} />
        <div className="home-banner-overlay absolute inset-0" aria-hidden="true" />
        <div className="relative flex min-h-[116px] items-end justify-between gap-3 px-4 py-3">
          <div className="min-w-0">
            {kicker}
            <h1 className="home-banner-foreground text-[20px] font-semibold leading-tight">{greeting}</h1>
            <p className="home-banner-muted mt-0.5 text-[13px]">{subtitle}</p>
            <div className="mt-1.5">{viewClub}</div>
          </div>
          <div className="shrink-0">{actions}</div>
        </div>
      </section>
    );
  }

  return (
    <section
      className="rounded-2xl bg-primary/[0.07] px-4 py-3.5 dark:bg-primary/[0.10]"
      data-testid="home-welcome"
    >
      <div className="flex items-start justify-between gap-3">
        <div className="min-w-0">
          {kicker}
          <h1 className="text-[22px] font-semibold leading-tight text-foreground">{greeting}</h1>
          <p className="mt-0.5 truncate text-[13px] text-muted-foreground">{subtitle}</p>
          {viewClub && <div className="mt-2">{viewClub}</div>}
        </div>
        {actions}
      </div>
    </section>
  );
}
