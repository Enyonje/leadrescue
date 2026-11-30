# LeadRescue AI — implementation notes

This build adds the previously missing commercial workflows:

1. **Outbound email:** Resend API transport, delivery result/error logging, and send-now action.
2. **Outbound WhatsApp:** Meta WhatsApp Cloud API transport, send-now action, and clear provider errors. Free-form messages are subject to Meta's 24-hour customer-service window; approved template delivery is not included in this release.
3. **Automatic follow-ups:** future scheduled email/WhatsApp jobs, cancellation endpoint, and a database-backed worker that runs every 30 seconds while the API is online.
4. **Agency workspaces:** additive PostgreSQL migrations, default personal workspace backfill, membership checks, workspace-scoped leads/messages/jobs, creation, switching, invites, invite acceptance, member listing/removal.
5. **Subscriptions:** Paddle Billing customer creation, hosted checkout transaction creation, signed webhook verification, event idempotency, subscription state/plan updates.

## Deployment requirements still outside source code

The app is not live-configured merely by adding this code. You must provision and verify the external accounts, create product price IDs, and set the secrets in the hosting provider. No secrets are bundled. Run the sandbox tests and a real provider-approved test transaction before launch.

Lemon Squeezy was removed as the target provider because its official documentation now says new sign-ups are closed and processing ends March 31, 2027. Paddle is wired instead; it supports merchants in Kenya according to its supported-country list, subject to account review.

## Validation

- Server JavaScript syntax checks are required before packaging.
- Frontend production build and PostgreSQL migration/integration tests must be run in an environment with npm dependencies and a PostgreSQL server available.
