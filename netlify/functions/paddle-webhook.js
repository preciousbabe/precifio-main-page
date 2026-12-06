// netlify/functions/paddle-webhook.js
// One webhook for BOTH products on the same Paddle account.
// Routes by the transaction's custom_data.kind:
//   "book"    -> book order (mark paid + send access email)
//   "credits" -> credit purchase for the notes app

const { createClient } = require("@supabase/supabase-js");

const {
  getSupabase,
  confirmPaymentAndDeliver
} = require("./_books");

const { verifyWebhookSignature, toMinorUnits } = require("./_paddle");

const CREDIT_BUNDLES = {
  buy50: { credits: 50, price: 1.99 },
  buy200: { credits: 200, price: 4.99 },
  buy500: { credits: 500, price: 9.99 },
  buy1200: { credits: 1200, price: 19.99 }
};

exports.handler = async event => {
  try {
    // Signature is computed over the raw body, so don't re-serialise it.
    const rawBody = event.isBase64Encoded
      ? Buffer.from(event.body || "", "base64").toString("utf8")
      : event.body || "";

    const signature =
      event.headers["paddle-signature"] || event.headers["Paddle-Signature"];

    if (!verifyWebhookSignature(rawBody, signature)) {
      return { statusCode: 401, body: "Invalid signature" };
    }

    let payload;
    try {
      payload = JSON.parse(rawBody);
    } catch {
      return { statusCode: 400, body: "Invalid payload" };
    }

    if (
      payload.event_type !== "transaction.completed" &&
      payload.event_type !== "transaction.paid"
    ) {
      return { statusCode: 200, body: "Ignored" };
    }

    const transaction = payload.data;
    const kind = transaction?.custom_data?.kind;

    if (kind === "book") return handleBookOrder(transaction);
    if (kind === "credits") return handleCreditPurchase(transaction);

    console.warn("Paddle webhook: unknown kind", transaction?.id);
    return { statusCode: 200, body: "Unknown transaction type" };

  } catch (err) {
    console.error("Paddle webhook error:", err);
    return { statusCode: 500, body: "Server error" };
  }
};

// ─────────────────────────────────────────────
// BOOK ORDERS
// ─────────────────────────────────────────────
async function handleBookOrder(transaction) {
  const supabase = getSupabase();

  const { data: order } = await supabase
    .from("book_orders")
    .select("*")
    .eq("id", transaction.custom_data.order_id)
    .maybeSingle();

  if (!order || order.status === "failed") {
    return { statusCode: 200, body: "Order not found" };
  }

  try {
    await confirmPaymentAndDeliver(supabase, order, transaction);
  } catch (err) {
    if (err.code === "PAYMENT_MISMATCH" || err.code === "DIFFERENT_PAYMENT") {
      console.error("Webhook ignored:", err.code, transaction.id);
      return { statusCode: 200, body: err.code };
    }

    // Activation or email problem: non-200 makes Paddle retry.
    console.error("Webhook delivery problem:", err.code || err);
    return { statusCode: 500, body: "Delivery failed, please retry." };
  }

  return { statusCode: 200, body: "OK" };
}

// ─────────────────────────────────────────────
// CREDIT PURCHASES (notes app)
// custom_data: { kind: "credits", bundle: "buy50", user_id: "<uuid>" }
// ─────────────────────────────────────────────
async function handleCreditPurchase(transaction) {
  const supabaseAdmin = createClient(
    process.env.SUPABASE_URL,
    process.env.SUPABASE_SERVICE_ROLE_KEY
  );

  const { bundle, user_id } = transaction.custom_data;
  const plan = CREDIT_BUNDLES[bundle];

  if (!plan || !user_id) {
    console.warn("No credit mapping found:", transaction.id, bundle);
    return { statusCode: 200, body: "No credits granted" };
  }

  const subtotal = Number(transaction.details?.totals?.subtotal);

  if (
    subtotal !== toMinorUnits(plan.price) ||
    transaction.currency_code !== "USD"
  ) {
    console.error("Price mismatch:", bundle, subtotal, transaction.currency_code);
    return { statusCode: 400, body: "Invalid payment amount" };
  }

  const { data: user, error: fetchError } = await supabaseAdmin
    .from("users")
    .select("id, ai_credits_remaining, ai_credits_total")
    .eq("id", user_id)
    .single();

  if (fetchError || !user) {
    console.error("User not found:", fetchError);
    return { statusCode: 404, body: "User not found" };
  }

  // The Paddle transaction ID is the idempotency key.
  const { data: existing } = await supabaseAdmin
    .from("credit_transactions")
    .select("id")
    .eq("external_ref", transaction.id)
    .maybeSingle();

  if (existing) {
    console.warn("Transaction already processed:", transaction.id);
    return { statusCode: 200, body: "Already processed" };
  }

  await supabaseAdmin
    .from("users")
    .update({
      ai_credits_remaining: user.ai_credits_remaining + plan.credits,
      ai_credits_total: user.ai_credits_total + plan.credits,
      ai_credits_last_grant: new Date().toISOString()
    })
    .eq("id", user.id);

  await supabaseAdmin.from("credit_transactions").insert({
    user_id: user.id,
    change: plan.credits,
    reason: "purchase",
    external_ref: transaction.id
  });

  return {
    statusCode: 200,
    body: JSON.stringify({ granted: true, credits: plan.credits })
  };
}
