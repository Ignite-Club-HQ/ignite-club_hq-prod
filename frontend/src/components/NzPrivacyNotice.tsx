import { LEGAL_URLS } from "@/lib/legalLinks";

export type NzPrivacyNoticeData = {
  version: string;
  club_name: string;
  proof: [] | [{ version: string; acknowledged_at_ms: bigint }];
};

const supportEmail = "privacy@igniteclubhq.app";

export function NzPrivacyNotice({ notice, kind }: {
  notice: NzPrivacyNoticeData;
  kind: "junior" | "invite";
}) {
  return (
    <aside aria-label="New Zealand privacy notice" className="space-y-2 rounded-md border bg-muted/40 p-3 text-left text-sm">
      <h2 className="font-medium">{kind === "junior" ? "How the club got your player’s details" : "Why you received this invitation"}</h2>
      {kind === "junior" ? (
        <p>
          {notice.club_name} supplied the player’s details so club staff can manage team membership and activities.
          Staff with roster access and people who can see the team roster may see the player’s name.
          You can explain this notice to the player. Photo permission is a separate choice.
        </p>
      ) : (
        <p>
          {notice.club_name} supplied your invitation details so you can join the club or team.
          Club staff who manage membership can see the details needed to issue the invitation.
        </p>
      )}
      <p>
        {notice.club_name} and Ignite Club HQ Pty Ltd handle these details.
        To contact either organisation about the information, or to ask to see or correct it, email{" "}
        <a className="underline" href={`mailto:${supportEmail}`}>{supportEmail}</a>.
        {" "}<a className="underline" href={LEGAL_URLS.privacy} target="_blank" rel="noopener noreferrer">Privacy Policy</a>
      </p>
      {kind === "invite" && <p>When you join from this screen, we record that this notice was shown to you.</p>}
    </aside>
  );
}
