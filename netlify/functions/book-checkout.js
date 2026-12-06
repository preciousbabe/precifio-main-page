
const {
  BOOKS,
  getSupabase,
  json,
  parseBody
} = require("./_books");

const crypto = require("crypto");
const { getOrCreateCustomer, createTransaction } = require("./_paddle");

exports.handler = async event => {
  if (event.httpMethod !== "POST") {
    return json(405, { error: "Method not allowed." });
  }

  try {
    const { bookId, email } = parseBody(event);

    const book = BOOKS[bookId];

    if (!book) {
      return json(400, { error: "Invalid book selected." });
    }

    const customerEmail = String(email || "")
      .trim()
      .toLowerCase();

    const emailRegex = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;

    if (!emailRegex.test(customerEmail)) {
      return json(400, { error: "Enter a valid email address." });
    }

    const supabase = getSupabase();

    const txRef = `PRECIFIO-BOOK-${crypto.randomUUID()}`;

    const { data: order, error: orderError } = await supabase
      .from("book_orders")
      .insert({
        book_id: bookId,
        book_title: book.title,
        email: customerEmail,
        amount: book.price,
        currency: book.currency,
        tx_ref: txRef,
        status: "pending"
      })
      .select()
      .single();

    if (orderError) {
      console.error("Order creation error:", orderError);
      return json(500, { error: "Could not create your order." });
    }

    try {
      const customerId = await getOrCreateCustomer(customerEmail);

      const transaction = await createTransaction({
        customerId,
        name: book.title,
        description: `${book.title} - ${book.volume}`,
        amount: book.price,
        currency: book.currency,
        taxCategory: "ebooks",
        customData: {
          kind: "book",
          order_id: order.id,
          tx_ref: txRef,
          book_id: bookId
        }
      });

      // Remember which Paddle transaction belongs to this order.
      await supabase
        .from("book_orders")
        .update({ paddle_transaction_id: transaction.id })
        .eq("id", order.id);

      return json(200, {
        ok: true,
        transaction_id: transaction.id,
        tx_ref: txRef,
        client_token: process.env.PADDLE_CLIENT_TOKEN,
        environment: process.env.PADDLE_ENV === "sandbox"
          ? "sandbox"
          : "production"
      });

    } catch (paddleError) {
      await supabase
        .from("book_orders")
        .update({ status: "failed" })
        .eq("id", order.id);

      console.error("Paddle checkout error:", paddleError.paddle || paddleError);

      return json(502, {
        error: "Could not start payment. Please try again."
      });
    }

  } catch (error) {
    console.error("Book checkout error:", error);

    return json(500, {
      error: "Something went wrong while preparing checkout."
    });
  }
};
