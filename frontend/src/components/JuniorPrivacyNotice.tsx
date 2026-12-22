import { LEGAL_URLS } from "@/lib/legalLinks";

export function JuniorPrivacyNotice({ forClubStaff = false, forExpressionOfInterest = false }: {
  forClubStaff?: boolean;
  forExpressionOfInterest?: boolean;
}) {
  return (
    <aside aria-label="Junior privacy" className="space-y-2 rounded-md border bg-muted/40 p-3 text-sm text-muted-foreground">
      <p className="font-medium text-foreground">How we use a junior player’s details</p>
      {forExpressionOfInterest ? (
        <p>Ignite and the club use these details to respond to your expression of interest and organise team placement. Club staff who handle registrations can see what you submit.</p>
      ) : (
        <p>Ignite and the club use these details to manage team membership and activities. People with access to the team may see the player’s name.</p>
      )}
      {forClubStaff ? (
        <p>Before adding a junior, check who has authority to act for them. Tell the parent or guardian where you got the details, who can see them and how to ask for a correction.</p>
      ) : (
        <p>Only share details you have authority to provide. Young players can ask a trusted adult for help correcting their details or reporting a photo.</p>
      )}
      <p>Photo permission is a separate choice. Contact the club to refuse or withdraw permission. The player can still take part.</p>
      <p>
        To ask what information is held, request a correction or get help, email{" "}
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
