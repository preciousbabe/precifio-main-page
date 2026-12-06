const {
  getSupabase,
  json,
  parseBody,
  confirmPaymentAndDeliver
} = require("./_books");

const { getTransaction } = require("./_paddle");

// Called by books.js after Paddle redirects the buyer back to the site.
// The webhook normally does the work first, so this mostly reports status.
// If the webhook is slow, it asks Paddle directly (never trusts the browser).
exports.handler = async event => {
  if (event.httpMethod !== "POST") {
    return json(405, { error: "Method not allowed." });
  }

  try {
    const { tx_ref } = parseBody(event);

    if (!tx_ref) {
      return json(400, { error: "Missing payment reference." });
    }

    const supabase = getSupabase();

    const { data: order, error } = await supabase
      .from("book_orders")
      .select("*")
      .eq("tx_ref", tx_ref)
      .maybeSingle();

    if (error || !order) {
      return json(404, { error: "Purchase not found." });
    }

    if (order.status === "failed") {
      return json(400, { error: "This order is no longer valid." });
    }

    // Already paid and emailed (usually by the webhook).
    if (order.status === "paid" && order.access_email_sent_at) {
      return json(200, {
        ok: true,
        pending: false,
        message: "Payment confirmed. Check your email for your ebook access link."
      });
    }

    if (!order.paddle_transaction_id) {
      return json(200, { ok: true, pending: true });
    }

    const payment = await getTransaction(order.paddle_transaction_id);

    // Not paid yet: the frontend keeps polling.
    if (payment.status !== "paid" && payment.status !== "completed") {
      return json(200, { ok: true, pending: true });
    }

    try {
      await confirmPaymentAndDeliver(supabase, order, payment);
    } catch (err) {
      if (err.code === "PAYMENT_MISMATCH") {
        return json(400, {
          error: "Payment could not be confirmed. Please contact support if you were charged."
        });
      }

      if (err.code === "DIFFERENT_PAYMENT") {
        return json(400, {
          error: "This order is associated with a different payment."
        });
      }

      if (err.code === "EMAIL_FAILED") {
        return json(502, {
          error: "Your payment is confirmed, but we could not send the access email. Please refresh to retry or contact hello@precifio.app."
        });
      }

      if (err.code === "ACTIVATION_FAILED") {
        return json(500, {
          error: "Payment was verified but purchase activation failed. Contact support."
        });
      }

      throw err;
    }

    return json(200, {
      ok: true,
      pending: false,
      message: "Payment confirmed. Check your email for your ebook access link."
    });

  } catch (error) {
    console.error("Book verification error:", error);

    return json(500, {
      error: "Could not verify your payment. Please contact support if you were charged."
    });
  }
};
