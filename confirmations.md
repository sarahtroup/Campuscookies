# Campus Cookies payment confirmations

Deploy confirmations.mjs as a separate Cloudflare Worker. Leave the GitHub Pages site, checkout Worker and Square Online settings unchanged. A GitHub merge alone does not activate delivery.

1. Verify a sender domain in Resend with the organization's approval. This service receives the recipient email, first name, order number and pickup information. Use a sending-only API key. Keep all secrets in the Worker secret store.
2. Start with a sandbox Worker. Set SQUARE_ENV=sandbox, SQUARE_LOCATION_ID (same as sandbox checkout), MAIL_FROM (verified sender), TEST_TO (staff test inbox), and NOTIFICATION_URL (exact HTTPS Worker URL ending in /square). Add secrets SQUARE_ACCESS_TOKEN with Orders read permission and RESEND_API_KEY.
3. In the corresponding Square developer application create a sandbox webhook subscription for payment.created and payment.updated with that exact URL. Save its signature key as SQUARE_SIGNATURE_KEY in the Worker. Deploy and complete a sandbox checkout using fictional details. Confirm one message reaches TEST_TO, including after a redelivery. Verify Square preserves the reference, line item description, pickup note, date and recipient on the paid order. Check any separate Square receipts.
4. Only after verification, repeat with a separate production Worker, production credentials, URL, signature key and location. SQUARE_ENV=production routes to the pickup recipient. Enable production subscription after configuration. Disable the subscription to pause.
5. Monitor Worker 503 responses and Resend delivery failures. Square retries non-success responses. Resend deduplicates matching requests by order for 24 hours. Payments older than 23 hours, partial payments, and orders missing checkout markers are skipped. Review missed confirmations manually. Changing the checkout wording or pickup address requires updating the filters and template.

Run node --test confirmations.test.mjs with Node 22+ for offline checks. No real payment or email is sent by these tests.
