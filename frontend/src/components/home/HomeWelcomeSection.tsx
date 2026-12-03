import type { ReactNode } from "react";
import { Link } from "react-router-dom";
import { ChevronRight } from "lucide-react";
import { SecureImage } from "@/components/SecureImage";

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
  const showBanner = !!activeClubId && !!bannerUrl;
  const kicker = activeClubName ? (
    <p
      className={`truncate text-[11px] font-semibold uppercase tracking-[0.08em] ${
        showBanner ? "text-white/70" : "text-primary/80"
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
        showBanner ? "text-white" : "text-primary"
      }`}
    >
      View club <ChevronRight className="h-3.5 w-3.5" aria-hidden="true" />
    </Link>
  ) : null;

  if (showBanner) {
    return (
      <section className="relative overflow-hidden rounded-2xl" data-testid="home-welcome">
        <SecureImage src={bannerUrl!} alt="" className="absolute inset-0 h-full w-full object-cover" />
        <div className="absolute inset-0 bg-gradient-to-t from-black/70 via-black/35 to-black/10" aria-hidden="true" />
        <div className="relative flex min-h-[132px] items-end justify-between gap-3 p-4">
          <div className="min-w-0">
            {kicker}
            <h1 className="text-[22px] font-semibold leading-tight tracking-tight text-white">{greeting}</h1>
            <p className="mt-0.5 truncate text-[13px] text-white/80">{subtitle}</p>
            <div className="mt-2">{viewClub}</div>
          </div>
          {actions}
        </div>
      </section>
    );
  }

  return (
    <section
      className="rounded-2xl bg-primary/[0.07] px-4 py-4 dark:bg-primary/[0.10]"
      data-testid="home-welcome"
    >
      <div className="flex items-start justify-between gap-3">
        <div className="min-w-0">
          {kicker}
          <h1 className="text-[22px] font-semibold leading-tight tracking-tight text-foreground">{greeting}</h1>
          <p className="mt-0.5 truncate text-[13px] text-muted-foreground">{subtitle}</p>
          {viewClub && <div className="mt-2">{viewClub}</div>}
        </div>
        {actions}
      </div>
    </section>
  );
}
