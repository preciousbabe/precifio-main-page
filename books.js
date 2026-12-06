
document.addEventListener("DOMContentLoaded", () => {
    const modal = document.getElementById("bookCheckout");
    const form = document.getElementById("bookCheckoutForm");
    const emailInput = document.getElementById("bookCustomerEmail");
    const bookIdInput = document.getElementById("selectedBookId");
    const bookTitle = document.getElementById("selectedBookTitle");
    const submitButton = document.getElementById("bookCheckoutSubmit");
    const errorBox = document.getElementById("bookCheckoutError");
    const statusBox = document.getElementById("bookPaymentStatus");

    if (!modal || !form) return;

    function showModal(bookId, title) {
        bookIdInput.value = bookId;
        bookTitle.textContent = title;
        errorBox.textContent = "";

        modal.classList.add("active");
        modal.setAttribute("aria-hidden", "false");

        emailInput.focus();
    }

    function closeModal() {
        modal.classList.remove("active");
        modal.setAttribute("aria-hidden", "true");
    }

    document.querySelectorAll(".book-buy-button").forEach(button => {
        button.addEventListener("click", () => {
            showModal(
                button.dataset.bookId,
                button.dataset.bookTitle
            );
        });
    });

    document.getElementById("closeBookCheckout")
        ?.addEventListener("click", closeModal);

    modal.addEventListener("click", event => {
        if (event.target === modal) {
            closeModal();
        }
    });

    document.addEventListener("keydown", event => {
        if (event.key === "Escape") closeModal();
    });

    let paddleReady = false;

    function resetSubmitButton() {
        submitButton.disabled = false;
        submitButton.textContent = "Continue to Secure Payment";
    }

    function openPaddleCheckout(result) {
        if (!window.Paddle) {
            throw new Error(
                "The payment window could not load. Disable any ad blocker and try again."
            );
        }

        if (!paddleReady) {
            if (result.environment === "sandbox") {
                Paddle.Environment.set("sandbox");
            }

            Paddle.Initialize({
                token: result.client_token,
                eventCallback: event => {
                    // Buyer closed the checkout without paying.
                    if (event.name === "checkout.closed") {
                        resetSubmitButton();
                    }
                }
            });

            paddleReady = true;
        }

        const successUrl =
            `${window.location.origin}${window.location.pathname}` +
            `?tx_ref=${encodeURIComponent(result.tx_ref)}`;

        Paddle.Checkout.open({
            transactionId: result.transaction_id,
            settings: {
                displayMode: "overlay",
                successUrl
            }
        });
    }

    // Start Paddle checkout.
    form.addEventListener("submit", async event => {
        event.preventDefault();

        errorBox.textContent = "";

        const bookId = bookIdInput.value;
        const email = emailInput.value.trim();

        if (!bookId || !email) {
            errorBox.textContent =
                "Please select a book and enter your email.";
            return;
        }

        submitButton.disabled = true;
        submitButton.textContent = "Preparing secure checkout...";

        try {
            const response = await fetch(
                "/.netlify/functions/book-checkout",
                {
                    method: "POST",
                    headers: {
                        "Content-Type": "application/json"
                    },
                    body: JSON.stringify({
                        bookId,
                        email
                    })
                }
            );

            const result = await response.json();

            if (!response.ok || !result.transaction_id) {
                throw new Error(
                    result.error || "Could not start checkout."
                );
            }

            openPaddleCheckout(result);

        } catch (error) {
            errorBox.textContent =
                error.message || "Something went wrong.";

            submitButton.disabled = false;
            submitButton.textContent =
                "Continue to Secure Payment";
        }
    });

    // Handle the redirect back from Paddle.
    // The webhook usually confirms the payment first; we poll for it.
    async function verifyReturnedPayment() {
        const params = new URLSearchParams(window.location.search);
        const txRef = params.get("tx_ref");

        if (!txRef) return;

        closeModal();

        statusBox.hidden = false;
        statusBox.classList.remove("error");
        statusBox.textContent =
            "Payment received. Confirming your purchase...";

        const maxAttempts = 15;

        for (let attempt = 0; attempt < maxAttempts; attempt++) {
            try {
                const response = await fetch(
                    "/.netlify/functions/book-verify",
                    {
                        method: "POST",
                        headers: {
                            "Content-Type": "application/json"
                        },
                        body: JSON.stringify({ tx_ref: txRef })
                    }
                );

                const result = await response.json();

                if (!response.ok) {
                    throw new Error(
                        result.error || "Payment verification failed."
                    );
                }

                if (!result.pending) {
                    statusBox.textContent =
                        "Your payment has been confirmed! " +
                        "Your ebook access link has been sent to your email. " +
                        "Please check your inbox and spam folder.";

                    history.replaceState({}, "", window.location.pathname);
                    return;
                }

            } catch (error) {
                statusBox.classList.add("error");

                statusBox.textContent =
                    error.message +
                    " If you were charged, do not pay again. " +
                    "Refresh this page to retry verification, or contact hello@precifio.app.";

                // Keep tx_ref in the URL so a refresh retries verification.
                return;
            }

            await new Promise(resolve => setTimeout(resolve, 2000));
        }

        statusBox.textContent =
            "Your payment is still being confirmed. This can take a minute. " +
            "Refresh this page to check again, or look for your access email. " +
            "If you were charged, do not pay again.";
    }

    verifyReturnedPayment();
});
