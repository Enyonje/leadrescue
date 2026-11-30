# LeadRescue AI

Standalone lead-recovery SaaS: React + Vite client, Express API, PostgreSQL. Includes direct email/WhatsApp delivery, scheduled follow-up jobs, agency workspaces, and Paddle subscription checkout/webhooks.

## Implemented

- Email/password auth, JWT sessions, password reset.
- Workspace-aware data isolation: every authenticated request resolves a workspace membership; leads, messages, and scheduled jobs are scoped by workspace.
- Agency workspace creation (Business/Agency), workspace switching, member roles, email invitations, invite acceptance, member removal.
- Lead CRUD, CSV import, lead scoring, pipeline/revenue statistics.
- AI-assisted message drafts with deterministic template fallback.
- Immediate email delivery through Resend.
- Immediate WhatsApp text delivery through Meta WhatsApp Cloud API.
- Future email/WhatsApp scheduling. A database-backed worker claims due jobs every 30 seconds; delivery outcomes are logged.
- Paddle Billing hosted checkout, server-side customer/transaction creation, signed webhook verification, idempotent event records, and subscription plan updates.
- Public SEO landing pages and React app.

## Important operating limits

- Email and WhatsApp sends are real external messages. The user must explicitly press Send or Schedule after reviewing the content.
- WhatsApp free-form text is only accepted during Meta's 24-hour customer-service window. For proactive/out-of-window messages, Meta requires an approved template. The app supports a configured approved one-variable template for proactive sends; without it, it uses free-form text and reports Meta's rejection as a failed delivery. It is not an unsolicited marketing-blast tool.
- Scheduled delivery requires the API/worker process to remain running. The SQL claim operation prevents duplicate claims across API instances; production should still monitor failed jobs.
- Resend currently advertises a free tier of 3,000 emails/month and 100/day; limits and terms can change.
- Paddle merchant approval, identity/business verification, product/price creation, and payout setup are external requirements. Code cannot approve a merchant account.
- AI generation is optional. Built-in templates work without an AI API key.
- No provider API keys or credentials are included in this ZIP.

## Run locally

Requires Node.js 18+ and PostgreSQL.

```bash
docker compose up -d
npm install
npm run setup
cp server/.env.example server/.env
# Edit server/.env: DATABASE_URL and JWT_SECRET are required.
npm run dev
```

Open `http://localhost:5173/app/`. Public pages are served by the API at `http://localhost:4000/`.

## Production deployment

1. Provision PostgreSQL and set `DATABASE_URL`; set `PGSSL=1` if required by your provider.
2. Set a random `JWT_SECRET` of at least 32 characters and `NODE_ENV=production`.
3. Set `APP_URL` and `SITE_URL` to the public app origin. Configure `CORS_ORIGINS` if frontend and API use different origins.
4. Run `npm run build`, then `npm start` for the API/SPA service.
5. Keep the API/worker running continuously. Check `/api/health`.
6. Configure provider credentials below. Never commit `.env` or API keys.

## Email (Resend)

1. Create a Resend account and API key.
2. Verify a domain you control in Resend.
3. Set `RESEND_API_KEY` and `MAIL_FROM` to an address on that verified domain.
4. Test with an address you control.

Without `RESEND_API_KEY`, outbound email and workspace invitations return a configuration error; the app never reports fake success. Resend pricing/limits: https://resend.com/pricing/.

## WhatsApp (Meta Cloud API)

1. Configure a Meta Business portfolio and WhatsApp Business Platform app.
2. Add/verify a WhatsApp Business phone number.
3. Obtain a production access token and phone-number ID.
4. Set `WHATSAPP_ACCESS_TOKEN`, `WHATSAPP_PHONE_NUMBER_ID`, and `WHATSAPP_GRAPH_VERSION`.
5. Test with opted-in recipients. For business-initiated/out-of-window sends, create an approved Meta template with one body variable (`{{1}}`) and set `WHATSAPP_TEMPLATE_NAME` plus `WHATSAPP_TEMPLATE_LANGUAGE`. If no template name is configured, the app sends free-form text, which Meta only accepts inside the 24-hour customer-service window.

Meta controls business verification, number approval, recipient opt-in, template approval, messaging limits, and charges. WhatsApp's 24-hour customer-service window rules apply.

## Paddle subscriptions

Paddle Billing is the configured provider. Lemon Squeezy announced that new sign-ups closed on November 16, 2026 and payment processing ends March 31, 2027; this project therefore does not depend on it.

1. Apply for a Paddle Billing merchant account and complete verification. Paddle lists Kenya as a supported supplier country, but account acceptance is still subject to its review.
2. Create four monthly recurring USD prices for Starter ($9), Growth ($19), Business ($49), and Agency ($99).
3. Set `PADDLE_PRICE_STARTER`, `PADDLE_PRICE_GROWTH`, `PADDLE_PRICE_BUSINESS`, and `PADDLE_PRICE_AGENCY` to the matching Paddle price IDs.
4. Create a Paddle API key with customer and transaction write permissions; set `PADDLE_API_KEY`.
5. Create a notification destination at `https://YOUR_DOMAIN/api/webhooks/paddle`, subscribe to subscription lifecycle events (created, updated, canceled, past_due), and set its endpoint secret as `PADDLE_WEBHOOK_SECRET`.
6. Test with sandbox API key and sandbox price IDs using `PADDLE_ENV=sandbox`. Switch to `production` and live price IDs only after approval and successful testing.

The backend creates a Paddle customer (ID stored on the user), creates a hosted checkout transaction, and grants paid access only after a verified subscription webhook. A checkout redirect alone never grants a plan. Paddle merchant approval is not guaranteed.

## Agency workspaces

- Every account receives a personal workspace.
- Business and Agency plans can create additional workspaces.
- Each workspace has isolated leads, messages, scheduled jobs, and memberships.
- Owners/admins can invite by email; invitees must sign in with the invited email and open the invite URL.

## API highlights

- `POST /api/leads/:id/send` — send now (`channel=email|whatsapp`, `text`, optional `subject`).
- `POST /api/leads/:id/schedule` — schedule delivery (`channel`, `text`, `scheduled_at`, optional `subject`).
- `GET /api/scheduled` — scheduled delivery status.
- `DELETE /api/scheduled/:id` — cancel a pending delivery.
- `GET /api/workspaces`, `POST /api/workspaces`, `GET /api/workspaces/:id/members`, `POST /api/workspaces/:id/invites`.
- `POST /api/billing/checkout` — create Paddle checkout.
- `POST /api/webhooks/paddle` — verify Paddle subscription webhooks.

Workspace-scoped requests accept `X-Workspace-Id`; server membership is checked on every authenticated request.

## Project structure

```text
server/src/index.js   API, auth, messaging, workspace, billing, delivery worker
server/src/db.js      PostgreSQL pool and additive schema migrations
server/src/mail.js    Resend and Meta WhatsApp transports
server/src/logic.js   scoring, stale detection and AI/template messages
server/src/landing.js public SEO pages
client/src/App.jsx    React application
client/src/api.js     API client and workspace header
```
