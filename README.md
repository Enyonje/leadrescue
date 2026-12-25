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

## What's new: tiered autonomy, zero-friction ingestion, revenue proof

**Fix:** the Action Center rendered blank because `App.jsx` had the `actions` tab but never rendered it. It is now a real page (review queue with confidence scores, Gone Cold, Scheduled, Activity) and shows onboarding when the workspace is empty. Fresh databases also failed to migrate (`ALTER TABLE workspaces` ran before `CREATE TABLE workspaces`); fixed.

**Tiered autonomy** (Settings → Autonomy). Off by default. When on, each draft gets a 0-100 confidence score; routine, low-value replies above your threshold send automatically, everything else waits for one-tap approval with reasons shown. Hard blockers always force approval: lead value above your limit, complaint/dispute language, discounts/guarantees/legal wording, lead already replied, messaged in the last 12h, missing provider config, no credits, WhatsApp outside the 24h window without an approved template. Daily cap included. CSV imports never auto-send. Optional autopilot drafts nudges for leads silent 3+ days.

**Ingestion** (Connect tab). Every workspace gets a secret token; webhook URLs live under `/api/ingest/<token>/`: `missed-call` (Twilio-style callbacks), `form`, `email` (forward/BCC; Resend/Postmark/Mailgun/SendGrid shapes), `lead` (Zapier/Make), `whatsapp` (Cloud API, HMAC verified, each workspace connects its own number), `meta` (Lead Ads, fetched via Graph API), `shopify` (HMAC verified; abandoned checkouts are held, paid orders mark the lead won). HubSpot and Pipedrive (token) enrich drafts with the real deal stage and can import stalled deals. Credentials are AES-256-GCM encrypted (`CONNECTOR_SECRET`, defaults to `JWT_SECRET`). Gmail/Outlook OAuth is not included; email forwarding/BCC covers it without an OAuth app.

**Context.** Drafts use the last 5 messages, cart contents, form text and CRM deal stage, and the AI prompt forbids inventing prices or promises.

**Attribution.** A reply, booking or win counts only if it happens after a LeadRescue-assisted message. Dashboard: live recovered-revenue counter, in-play revenue, ROI multiple, response time before/after (median), rescue funnel, and which channel leaks the most.

**Pricing tier.** "Pay-as-you-recover": no subscription, 10 free credits, 1 credit per message actually sent (refunded on failure), packs via Paddle one-time prices (`PADDLE_PRICE_CREDITS_25/100/300`).

**SEO.** `client/vercel.json` previously rewrote `/`, `/for/*`, `/sitemap.xml` to the SPA shell. It now proxies them to the server-rendered pages, plus `/demo` (interactive sandbox) and `/use/*`.

Tests: `cd server && npm test` (set `DATABASE_URL` to a scratch Postgres to include the integration flows).

## What's new in v3: pricing, daily digest, channel fallback, presets, acquisition pages

- **Pricing is now one set everywhere:** Starter $9 (100 leads), Growth $19 (500), Business $49 (2,500, can create client workspaces), Agency $99 (2,500, up to 10 client workspaces). Plans differ by lead limit and workspaces only; every feature is included. `pro` is kept as a hidden legacy alias of Business. Create four Paddle prices to match and set `PADDLE_PRICE_STARTER/GROWTH/BUSINESS/AGENCY`.
- **Daily win digest** (Settings → Autonomy): one email per workspace per UTC day at or after the chosen hour, covering the last 24h (sent, replies, bookings and wins after a rescue message, revenue recovered, drafts awaiting approval). Skipped on days with no activity. Requires `RESEND_API_KEY`; there is a "Send me a test digest" button. SMS is not included (it needs an SMS provider). Worker interval: `DIGEST_INTERVAL_MS` (default 10 min).
- **Email to WhatsApp fallback:** forms, Shopify checkouts and Meta lead ads now keep the phone number as `alt_phone` when an email is the primary contact. If the emailed lead has not replied within N minutes (default 2), one WhatsApp draft is created. It uses the normal confidence and blocker rules, so it usually waits in the approval queue (recent-contact and WhatsApp-template rules apply).
- **Industry presets:** local service (missed-call text-back), e-commerce (abandoned cart), agency (inbound qualifier). They set tone, thresholds, fallback and digest. They never turn auto-send on.
- **Acquisition pages:** hero URL box, `/vs/podium|chili-piper|intercom`, `/for/shopify`, `/for/dental-clinics`, `/tools/lost-revenue-calculator`, `/tools/speed-to-lead-grader`. Fill in verified competitor facts before publishing.

## v4: autonomous journey (landing page to a satisfied customer)

**Acquisition autopilot** (operator only, Autopilot tab, default OFF). Every 15 minutes it: discovers businesses (Google Places, needs `GOOGLE_MAPS_API_KEY`; otherwise use CSV import), reviews their public site (SSRF-guarded, robots.txt respected), finds one business email published on the company's own site, scores fit, and sends a 3-email sequence (day 0, 4, 9). Safety rules enforced on every send: email only, weekdays and working hours (UTC window is configurable), daily cap, sender identity and postal address in every email, one-click unsubscribe (`/u/:token` plus `List-Unsubscribe` headers), no further mail after an opt-out, a reply stage, or a signup. Signups are matched to prospects by tracking link (`?ref=`), exact email, or company domain (never free-mail domains), marked Won, and outreach stops. The only manual step is reading replies in the reply-to inbox and moving that prospect to "Replied" (there is no inbound-mail integration for prospects).

**Customer success autopilot** (everyone). A first-win checklist on the dashboard ("Send me a test rescue" creates a real lead from the customer's own email so they receive a real drafted reply), then automatic emails: welcome, day-1 test nudge, day-2 approval nudge, day-3 connect nudge, day-7 satisfaction check-in (one-click 1-5 rating, summarised for the operator), day-14 win-back. Each is sent once, only when relevant, and carries an unsubscribe link.

**Access control.** `/api/sales-*` (CRM, discovery, revenue, onboarding, sales kit) and `/api/acquisition*` are operator-only. Previously every customer could see these tabs and call discovery, spending your Google Maps key.

## v4.1: Sales Pipeline and Autopilot are now connected

- **Imported prospects are adopted automatically.** Anyone you upload or add by hand is picked up by the autopilot: with an email and a lawful-basis note they are sequenced and emailed; with only a website, the autopilot finds a public email; imports skip the website-fit filter because you chose them. Set one default basis note (Autopilot tab) to unblock a whole list at once.
- **Nothing is silent any more.** The Autopilot tab shows whether it can send right now (off, weekend, outside the window, cap reached, missing sender details or RESEND_API_KEY), what the last run did, how many emails are due, and each prospect that is not being contacted with the reason.
- **Send now.** Email steps in the Sales Pipeline queue have a real "Send now" (compliant footer and unsubscribe included). "Mark as sent" remains for messages you send yourself.
- **The scheduler survives sleeping hosts.** Timers die when a free host sleeps. Set `CRON_SECRET` and ping `/api/cron/tick?key=...` every 5-10 minutes; the server also runs a catch-up 20 seconds after every start.
- Sending window is configurable (UTC hours), weekdays only. Enabling no longer requires discovery settings.
