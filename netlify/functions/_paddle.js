const crypto = require("crypto");

// Set PADDLE_ENV=sandbox while testing, then production when you go live.
function apiBase() {
  return process.env.PADDLE_ENV === "sandbox"
    ? "https://sandbox-api.paddle.com"
    : "https://api.paddle.com";
}

async function paddleFetch(path, { method = "GET", body } = {}) {
  const key = process.env.PADDLE_API_KEY;

  if (!key) {
    throw new Error("PADDLE_API_KEY is missing.");
  }

  const response = await fetch(`${apiBase()}${path}`, {
    method,
    headers: {
      Authorization: `Bearer ${key}`,
      "Content-Type": "application/json"
    },
    body: body ? JSON.stringify(body) : undefined
  });

  const result = await response.json().catch(() => ({}));

  if (!response.ok) {
    const error = new Error(
      result?.error?.detail || `Paddle request failed (${response.status}).`
    );
    error.status = response.status;
    error.paddle = result?.error;
    throw error;
  }

  return result.data;
}

// Paddle amounts are strings in the smallest currency unit ("499" = $4.99).
function toMinorUnits(amount) {
  return Math.round(Number(amount) * 100);
}

// Returns the Paddle customer ID for an email, creating the customer if needed.
async function getOrCreateCustomer(email) {
  const existing = await paddleFetch(
    `/customers?email=${encodeURIComponent(email)}`
  );

  const match = Array.isArray(existing)
    ? existing.find(c => String(c.email).toLowerCase() === email)
    : null;

  if (match) return match.id;

  try {
    const created = await paddleFetch("/customers", {
      method: "POST",
      body: { email }
    });
    return created.id;
  } catch (error) {
    // Paddle answers 409 and names the existing customer in the message.
    const found = String(error.message || "").match(/ctm_[a-z0-9]{26}/);
    if (error.status === 409 && found) return found[0];
    throw error;
  }
}

// Creates a one-off transaction with a non-catalog price and product,
// so prices stay defined in code (see BOOKS in _books.js).
async function createTransaction({
  customerId,
  name,
  description,
  amount,
  currency,
  taxCategory,
  customData
}) {
  return paddleFetch("/transactions", {
    method: "POST",
    body: {
      collection_mode: "automatic",
      customer_id: customerId,
      currency_code: currency,
      custom_data: customData,
      items: [
        {
          quantity: 1,
          price: {
            description,
            unit_price: {
              amount: String(toMinorUnits(amount)),
              currency_code: currency
            },
            product: {
              name,
              description,
              tax_category: taxCategory
            }
          }
        }
      ]
    }
  });
}

function getTransaction(transactionId) {
  return paddleFetch(`/transactions/${encodeURIComponent(transactionId)}`);
}

// Paddle-Signature header looks like: ts=1671552777;h1=<hex hmac>
// The signed text is `${ts}:${rawBody}`, keyed with the endpoint secret.
function verifyWebhookSignature(rawBody, header, toleranceSeconds = 300) {
  const secret = process.env.PADDLE_WEBHOOK_SECRET;

  if (!secret || !header) return false;

  const parts = Object.fromEntries(
    String(header)
      .split(";")
      .map(part => part.split("="))
      .filter(pair => pair.length === 2)
  );

  const ts = parts.ts;
  const h1 = parts.h1;

  if (!ts || !h1) return false;

  const age = Math.abs(Date.now() / 1000 - Number(ts));
  if (!Number.isFinite(age) || age > toleranceSeconds) return false;

  const expected = crypto
    .createHmac("sha256", secret)
    .update(`${ts}:${rawBody}`)
    .digest("hex");

  try {
    return crypto.timingSafeEqual(
      Buffer.from(h1, "hex"),
      Buffer.from(expected, "hex")
    );
  } catch {
    return false;
  }
}

module.exports = {
  toMinorUnits,
  getOrCreateCustomer,
  createTransaction,
  getTransaction,
  verifyWebhookSignature
};
