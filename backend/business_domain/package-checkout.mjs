// Server-only, Stripe test mode. Configure a dedicated Connect webhook endpoint.
// The authenticated worker pulls canister orders. No browser supplies an amount,
// destination, order owner, webhook result or refund instruction.
export function sandboxPayments({
  Stripe,
  key,
  actor,
  accounts,
  returnUrl,
  namespace,
  webhookSecret,
  clock = Date.now,
}) {
  if (
    !/^sk_test_[A-Za-z0-9]+$/.test(key) ||
    !/^[a-z0-9-]{1,64}$/.test(namespace) ||
    new URL(returnUrl).protocol !== "https:" ||
    !webhookSecret?.startsWith("whsec_")
  )
    throw Error("Test configuration required");
  const stripe = new Stripe(key);
  const accountFor = (club) => accounts.get(club);
  async function context(id) {
    const order = await actor.sandbox_order(id);
    const s = await actor.sandbox_status(id);
    const l = order.listing;
    const account = s.account || accountFor(l.club);
    if (
      !/^acct_[A-Za-z0-9]+$/.test(account) ||
      l.id !== id ||
      s.id !== id ||
      s.revision !== l.revision ||
      l.fee <= 0n ||
      l.offer.gross <= l.fee ||
      l.offer.gross > 99999999n
    )
      throw Error("Invalid club or package");
    return {
      order,
      s,
      l,
      account,
      ref: namespace + "-" + id + "-" + l.revision,
      options: { stripeAccount: account },
    };
  }
  async function create(id) {
    const { order, s, l, account, ref, options } = await context(id);
    if (order.reference.length || !["Creating", "Reserved"].includes(s.state))
      throw Error("Already processed");
    const start = Number(order.created / 1000000000n);
    const elapsed = Math.floor(clock() / 1000) - start;
    if (elapsed >= 900 && s.state === "Reserved")
      return actor.expire_checkout(id, l.revision, "");
    // A lost response can be recovered using the original Stripe idempotency key.
    // Stop well before provider key eviction. Never free an uncertain checkout.
    if (elapsed >= 7200 || account !== accountFor(l.club))
      throw Error("Operator reconciliation required");
    const seller = await stripe.accounts.retrieve(account);
    if (
      seller.id !== account ||
      !seller.details_submitted ||
      !seller.charges_enabled ||
      !seller.payouts_enabled ||
      seller.capabilities?.card_payments !== "active"
    )
      throw Error("Connected account not ready");
    await actor.begin_checkout(id, l.revision, account);
    const session = await stripe.checkout.sessions.create(
      {
        mode: "payment",
        payment_method_types: ["card"],
        client_reference_id: ref,
        success_url: returnUrl,
        cancel_url: returnUrl,
        metadata: { package: ref },
        line_items: [
          {
            quantity: 1,
            price_data: {
              currency: "aud",
              unit_amount: Number(l.offer.gross),
              product_data: { name: l.offer.title },
            },
          },
        ],
        payment_intent_data: {
          application_fee_amount: Number(l.fee),
          metadata: { package: ref },
        },
      },
      { ...options, idempotencyKey: ref },
    );
    if (
      session.livemode !== false ||
      !/^cs_test_[A-Za-z0-9]+$/.test(session.id) ||
      !session.url?.startsWith(
        "https://checkout.stripe.com/c/pay/" + session.id,
      )
    )
      throw Error("Invalid test session");
    await actor.bind_checkout(id, l.revision, session.id, session.url);
  }

  async function reconcile(id) {
    const { s, l, ref, options } = await context(id);
    if (!/^cs_test_[A-Za-z0-9]+$/.test(s.session))
      throw Error("Missing checkout");
    const session = await stripe.checkout.sessions.retrieve(
      s.session,
      { expand: ["payment_intent.latest_charge"] },
      options,
    );
    if (
      session.id !== s.session ||
      session.livemode !== false ||
      session.mode !== "payment" ||
      session.client_reference_id !== ref ||
      session.currency !== "aud" ||
      session.amount_total !== Number(l.offer.gross)
    )
      throw Error("Session mismatch");
    if (session.status === "expired" && session.payment_status === "unpaid") {
      await actor.expire_checkout(id, l.revision, s.session);
      return;
    }
    if (session.status === "open" && session.payment_status === "unpaid")
      return;
    const intent = session.payment_intent,
      charge = intent?.latest_charge;
    if (
      session.status !== "complete" ||
      session.payment_status !== "paid" ||
      intent?.livemode !== false ||
      intent.status !== "succeeded" ||
      intent.currency !== "aud" ||
      intent.metadata?.package !== ref ||
      intent.amount_received !== session.amount_total ||
      intent.application_fee_amount !== Number(l.fee) ||
      charge?.livemode !== false ||
      !charge.paid ||
      charge.payment_intent !== intent.id ||
      charge.currency !== "aud" ||
      charge.amount !== session.amount_total ||
      !charge.application_fee
    )
      throw Error("Unconfirmed package payment");
    const fee = await stripe.applicationFees.retrieve(charge.application_fee);
    if (
      fee.livemode !== false ||
      fee.id !== charge.application_fee ||
      fee.charge !== charge.id ||
      fee.account !== options.stripeAccount ||
      fee.amount !== Number(l.fee) ||
      fee.currency !== "aud"
    )
      throw Error("Fee mismatch");
    if (s.state === "Open")
      await actor.sandbox_receipt(id, s.session, l.offer.gross, l.fee);
    const version = s.state === "Open" ? s.version + 1n : s.version;
    await actor.reconcile_adjustment(
      id,
      version,
      s.session,
      BigInt(charge.amount_refunded),
      BigInt(fee.amount_refunded),
      Boolean(charge.disputed),
    );
    return charge;
  }

  async function refundApproved(id) {
    const charge = await reconcile(id);
    const { s, ref, options } = await context(id);
    if (
      !charge ||
      s.state !== "Refund approved" ||
      charge.disputed ||
      charge.amount_refunded !== 0
    )
      throw Error("Explicit full refund approval required");
    await stripe.refunds.create(
      { charge: charge.id, refund_application_fee: true },
      { ...options, idempotencyKey: ref + "-refund" },
    );
    await reconcile(id);
  }

  async function webhook(rawBody, signature) {
    const event = stripe.webhooks.constructEvent(
      rawBody,
      signature,
      webhookSecret,
    );
    if (event.livemode !== false || !event.account)
      throw Error("Test Connect event required");
    const obj = event.data.object;
    const checkout = event.type.startsWith("checkout.session.");
    const dispute = event.type.startsWith("charge.dispute.");
    if (!checkout && !dispute && event.type !== "charge.refunded") return;
    const source = dispute
      ? await stripe.charges.retrieve(
          obj.charge,
          {},
          { stripeAccount: event.account },
        )
      : obj;
    const ref = checkout
      ? source.client_reference_id
      : source.metadata?.package;
    if (!ref?.startsWith(namespace + "-")) return;
    const match = /^([1-9][0-9]{0,5})-([1-9][0-9]{0,12})$/.exec(
      ref.slice(namespace.length + 1),
    );
    if (!match) throw Error("Invalid reference");
    const id = BigInt(match[1]);
    const ctx = await context(id);
    if (
      ctx.ref !== ref ||
      ctx.account !== event.account ||
      (checkout && ctx.s.session !== source.id)
    )
      throw Error("Event mismatch");
    // Duplicate or out-of-order deliveries read the latest provider state.
    await reconcile(id);
  }
  async function sweep() {
    const failed = [];
    for (const id of await actor.sandbox_queue()) {
      try {
        const s = await actor.sandbox_status(id);
        if (["Creating", "Reserved"].includes(s.state)) await create(id);
        else if (s.state !== "Refunded") await reconcile(id);
      } catch {
        failed.push(id);
      }
    }
    return failed;
  }
  return { create, reconcile, refundApproved, webhook, sweep };
}
