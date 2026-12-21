import { LEGAL_URLS } from "@/lib/legalLinks";

export function JuniorPrivacyNotice({ forClubStaff = false }: { forClubStaff?: boolean }) {
  return (
    <aside aria-label="Junior privacy" className="space-y-2 rounded-md border bg-muted/40 p-3 text-sm text-muted-foreground">
      <p className="font-medium text-foreground">How we use a junior player’s details</p>
      <p>
        Ignite and the club use these details to manage team membership and activities.
        Club and team members with permission may see the player’s name.
      </p>
      {forClubStaff ? (
        <p>Before adding a junior, check that you can add their details and that the parent or guardian has received the club’s privacy notice.</p>
      ) : (
        <p>If your name or a photo is wrong, or something makes you uncomfortable, tell an adult you trust. They can help you contact the club or Ignite.</p>
      )}
      <p>
        For help or a correction, email{" "}
        <a className="font-medium text-primary underline underline-offset-2" href="mailto:privacy@igniteclubhq.app">
          privacy@igniteclubhq.app
        </a>
        {" or read the "}
        <a className="font-medium text-primary underline underline-offset-2" href={LEGAL_URLS.privacy} target="_blank" rel="noopener noreferrer">
          Privacy Policy
        </a>
        .
      </p>
    </aside>
  );
}
