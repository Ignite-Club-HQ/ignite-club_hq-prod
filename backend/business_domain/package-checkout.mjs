// Isolated test worker. Supply the private principal's actor and a server-managed
// mapping of verified club IDs to Stripe test accounts. Never expose to a browser.
export function sandboxPayments({
  Stripe,
  key,
  actor,
  accounts,
  returnUrl,
  namespace,
}) {
  if (
    !/^sk_test_[A-Za-z0-9]+$/.test(key) ||
    !/^[a-z0-9-]{1,64}$/.test(namespace) ||
    new URL(returnUrl).protocol !== "https:"
  )
    throw Error("Test configuration required");
  const stripe = new Stripe(key);
  async function context(id) {
    const order = await actor.sandbox_order(id);
    const { listing } = order;
    const account = accounts.get(listing.club);
    if (
      !/^acct_[A-Za-z0-9]+$/.test(account) ||
      listing.id !== id ||
      listing.fee <= 0n ||
      listing.offer.gross <= listing.fee ||
      listing.offer.gross > 99999999n
    )
      throw Error("Invalid club or package");
    return { order, account, listing, reference: namespace + "-" + String(id) };
  }
  return {
    async create(id) {
      const { order, account, listing, reference } = await context(id);
      if (order.reference.length) throw Error("Already settled");
      const session = await stripe.checkout.sessions.create(
        {
          mode: "payment",
          client_reference_id: reference,
          success_url: returnUrl,
          cancel_url: returnUrl,
          line_items: [
            {
              quantity: 1,
              price_data: {
                currency: "aud",
                unit_amount: Number(listing.offer.gross),
                product_data: { name: listing.offer.title },
              },
            },
          ],
          payment_intent_data: {
            application_fee_amount: Number(listing.fee),
            metadata: { package: reference },
          },
        },
        { stripeAccount: account, idempotencyKey: reference },
      );
      if (session.livemode !== false || !session.id.startsWith("cs_test_"))
        throw Error("Test checkout required");
      return session;
    },
    // Read settlement directly from Stripe. Never trust the return URL or a posted amount.
    async reconcile(id, sessionId) {
      if (!/^cs_test_[A-Za-z0-9]+$/.test(sessionId))
        throw Error("Test session required");
      const { account, listing, reference } = await context(id);
      const session = await stripe.checkout.sessions.retrieve(
        sessionId,
        { expand: ["payment_intent"] },
        { stripeAccount: account },
      );
      const intent = session.payment_intent;
      if (
        session.id !== sessionId ||
        session.livemode !== false ||
        session.mode !== "payment" ||
        session.client_reference_id !== reference ||
        session.payment_status !== "paid" ||
        session.currency !== "aud" ||
        session.amount_total !== Number(listing.offer.gross) ||
        intent?.livemode !== false ||
        intent.status !== "succeeded" ||
        intent.currency !== "aud" ||
        intent.metadata?.package !== reference ||
        intent.amount_received !== session.amount_total ||
        intent.application_fee_amount !== Number(listing.fee)
      )
        throw Error("Unconfirmed package payment");
      await actor.sandbox_receipt(
        id,
        sessionId,
        listing.offer.gross,
        listing.fee,
      );
    },
  };
}
