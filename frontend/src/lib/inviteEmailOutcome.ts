/** Provider acceptance is not proof that an email reached the recipient's inbox. */
export function inviteEmailOutcome(delivery: unknown) {
  if (delivery === "sent") return {
    sent: true,
    title: "Invitation email accepted",
    description: "The email service accepted the invitation. If it doesn't arrive, check junk mail or share the link.",
  };
  if (delivery && typeof delivery === "object" && "failed" in delivery) {
    const reason = String(delivery.failed);
    return {
      sent: false,
      title: "Invite created — email not confirmed",
      description: reason.includes("not set up")
        ? "Invitation email isn't set up for this club yet. Share the invitation link instead."
        : "We couldn't confirm the invitation email was sent. Share the invitation link instead.",
    };
  }
  return { sent: false, title: "Invite created", description: "Share the invitation link." };
}