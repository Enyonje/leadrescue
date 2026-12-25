import pg from 'pg';
import 'dotenv/config';

pg.types.setTypeParser(1082, v => v);             // DATE -> 'YYYY-MM-DD'
pg.types.setTypeParser(1700, v => parseFloat(v)); // NUMERIC -> number

export const pool = new pg.Pool({
  connectionString: process.env.DATABASE_URL,
  ssl: process.env.PGSSL === '1' ? { rejectUnauthorized: false } : undefined,
  max: Number(process.env.PG_POOL_MAX || 10),
  idleTimeoutMillis: Number(process.env.PG_IDLE_TIMEOUT_MS || 10000),
  connectionTimeoutMillis: Number(process.env.PG_CONN_TIMEOUT_MS || 10000),
});

pool.on('error', (err) => {
  console.error('Unexpected idle Postgres client error:', err.message);
});

export const q = (text, params) => pool.query(text, params);

export async function migrate() {
  await q(`
    CREATE TABLE IF NOT EXISTS users (
      id SERIAL PRIMARY KEY,
      email TEXT UNIQUE NOT NULL,
      password_hash TEXT NOT NULL,
      biz TEXT NOT NULL DEFAULT 'Your business',
      plan TEXT NOT NULL DEFAULT 'free',
      created_at TIMESTAMPTZ NOT NULL DEFAULT now()
    );
    CREATE TABLE IF NOT EXISTS leads (
      id SERIAL PRIMARY KEY,
      user_id INT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
      name TEXT NOT NULL,
      contact TEXT NOT NULL DEFAULT '',
      value NUMERIC NOT NULL DEFAULT 0,
      status TEXT NOT NULL DEFAULT 'new',
      notes TEXT NOT NULL DEFAULT '',
      last_contact DATE NOT NULL DEFAULT CURRENT_DATE,
      next_followup DATE,
      followed BOOLEAN NOT NULL DEFAULT false,
      recovered BOOLEAN NOT NULL DEFAULT false,
      created_at TIMESTAMPTZ NOT NULL DEFAULT now()
    );
    ALTER TABLE users ADD COLUMN IF NOT EXISTS reset_hash TEXT, ADD COLUMN IF NOT EXISTS reset_expires TIMESTAMPTZ, ADD COLUMN IF NOT EXISTS paddle_customer_id TEXT;
    CREATE TABLE IF NOT EXISTS workspaces (
      id SERIAL PRIMARY KEY, name TEXT NOT NULL, owner_user_id INT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
      plan TEXT NOT NULL DEFAULT 'free', created_at TIMESTAMPTZ NOT NULL DEFAULT now()
    );
    CREATE TABLE IF NOT EXISTS workspace_members (
      workspace_id INT NOT NULL REFERENCES workspaces(id) ON DELETE CASCADE,
      user_id INT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
      role TEXT NOT NULL DEFAULT 'member' CHECK (role IN ('owner','admin','member')),
      joined_at TIMESTAMPTZ NOT NULL DEFAULT now(), PRIMARY KEY(workspace_id,user_id)
    );
    ALTER TABLE workspaces ADD COLUMN IF NOT EXISTS currency TEXT NOT NULL DEFAULT 'USD';
    ALTER TABLE workspaces ADD COLUMN IF NOT EXISTS followup_sequence_enabled BOOLEAN NOT NULL DEFAULT false;
    ALTER TABLE workspaces ADD COLUMN IF NOT EXISTS ai_tone TEXT NOT NULL DEFAULT 'Friendly, professional and concise';
    CREATE TABLE IF NOT EXISTS followup_sequence_runs (id BIGSERIAL PRIMARY KEY, workspace_id INT NOT NULL REFERENCES workspaces(id) ON DELETE CASCADE, lead_id INT NOT NULL REFERENCES leads(id) ON DELETE CASCADE, started_at TIMESTAMPTZ NOT NULL DEFAULT now(), UNIQUE(workspace_id,lead_id));
    ALTER TABLE leads ADD COLUMN IF NOT EXISTS workspace_id INT REFERENCES workspaces(id) ON DELETE CASCADE;
    ALTER TABLE leads ADD COLUMN IF NOT EXISTS opted_out BOOLEAN NOT NULL DEFAULT false;
    ALTER TABLE leads ADD COLUMN IF NOT EXISTS replied_at TIMESTAMPTZ;
    CREATE TABLE IF NOT EXISTS workspace_invites (
      id SERIAL PRIMARY KEY, workspace_id INT NOT NULL REFERENCES workspaces(id) ON DELETE CASCADE,
      email TEXT NOT NULL, role TEXT NOT NULL DEFAULT 'member' CHECK (role IN ('admin','member')),
      token_hash TEXT NOT NULL UNIQUE, expires_at TIMESTAMPTZ NOT NULL, accepted_at TIMESTAMPTZ,
      created_by INT NOT NULL REFERENCES users(id), created_at TIMESTAMPTZ NOT NULL DEFAULT now()
    );
    CREATE TABLE IF NOT EXISTS message_logs (
      id SERIAL PRIMARY KEY, workspace_id INT NOT NULL REFERENCES workspaces(id) ON DELETE CASCADE,
      lead_id INT REFERENCES leads(id) ON DELETE SET NULL, user_id INT REFERENCES users(id) ON DELETE SET NULL,
      channel TEXT NOT NULL CHECK (channel IN ('email','whatsapp')), recipient TEXT NOT NULL,
      subject TEXT, body TEXT NOT NULL, provider_id TEXT, status TEXT NOT NULL DEFAULT 'sent',
      error TEXT, created_at TIMESTAMPTZ NOT NULL DEFAULT now()
    );
    CREATE TABLE IF NOT EXISTS scheduled_messages (
      id BIGSERIAL PRIMARY KEY, workspace_id INT NOT NULL REFERENCES workspaces(id) ON DELETE CASCADE,
      lead_id INT NOT NULL REFERENCES leads(id) ON DELETE CASCADE, user_id INT REFERENCES users(id) ON DELETE SET NULL,
      channel TEXT NOT NULL CHECK (channel IN ('email','whatsapp')), recipient TEXT NOT NULL, subject TEXT,
      body TEXT NOT NULL, scheduled_at TIMESTAMPTZ NOT NULL, status TEXT NOT NULL DEFAULT 'pending'
        CHECK (status IN ('pending','processing','sent','failed','cancelled')),
      attempts INT NOT NULL DEFAULT 0, error TEXT, created_at TIMESTAMPTZ NOT NULL DEFAULT now(), sent_at TIMESTAMPTZ,
      draft_id BIGINT
    );
    ALTER TABLE scheduled_messages ADD COLUMN IF NOT EXISTS draft_id BIGINT;
    CREATE INDEX IF NOT EXISTS scheduled_messages_due_idx ON scheduled_messages(status,scheduled_at);
    CREATE TABLE IF NOT EXISTS outreach_drafts (
      id BIGSERIAL PRIMARY KEY, workspace_id INT NOT NULL REFERENCES workspaces(id) ON DELETE CASCADE,
      lead_id INT NOT NULL REFERENCES leads(id) ON DELETE CASCADE, user_id INT REFERENCES users(id) ON DELETE SET NULL,
      channel TEXT NOT NULL CHECK (channel IN ('email','whatsapp')), recipient TEXT NOT NULL, subject TEXT, body TEXT NOT NULL,
      status TEXT NOT NULL DEFAULT 'draft' CHECK (status IN ('draft','processing','scheduled','sent','failed','cancelled')),
      error TEXT, created_at TIMESTAMPTZ NOT NULL DEFAULT now(), updated_at TIMESTAMPTZ NOT NULL DEFAULT now()
    );
    CREATE INDEX IF NOT EXISTS outreach_drafts_workspace_idx ON outreach_drafts(workspace_id,status,created_at DESC);
    CREATE TABLE IF NOT EXISTS billing_events (
      id SERIAL PRIMARY KEY, provider_event_id TEXT UNIQUE NOT NULL, event_name TEXT NOT NULL,
      user_id INT REFERENCES users(id) ON DELETE SET NULL, workspace_id INT REFERENCES workspaces(id) ON DELETE SET NULL,
      payload JSONB NOT NULL, created_at TIMESTAMPTZ NOT NULL DEFAULT now()
    );
    CREATE TABLE IF NOT EXISTS subscriptions (
      id SERIAL PRIMARY KEY, user_id INT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
      workspace_id INT REFERENCES workspaces(id) ON DELETE CASCADE, provider TEXT NOT NULL DEFAULT 'paddle',
      provider_subscription_id TEXT UNIQUE, customer_id TEXT, variant_id TEXT, plan TEXT NOT NULL,
      status TEXT NOT NULL DEFAULT 'pending', renews_at TIMESTAMPTZ, created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
      updated_at TIMESTAMPTZ NOT NULL DEFAULT now()
    );
    ALTER TABLE subscriptions ALTER COLUMN provider SET DEFAULT 'paddle';
    INSERT INTO workspaces(name,owner_user_id,plan)
      SELECT biz,id,plan FROM users u WHERE NOT EXISTS (SELECT 1 FROM workspaces w WHERE w.owner_user_id=u.id);
    INSERT INTO workspace_members(workspace_id,user_id,role)
      SELECT w.id,w.owner_user_id,'owner' FROM workspaces w
      ON CONFLICT DO NOTHING;
    UPDATE leads l SET workspace_id=w.id FROM workspaces w
      WHERE l.workspace_id IS NULL AND w.owner_user_id=l.user_id;
    ALTER TABLE leads ALTER COLUMN workspace_id SET NOT NULL;
    CREATE INDEX IF NOT EXISTS leads_workspace_idx ON leads(workspace_id);
    CREATE INDEX IF NOT EXISTS workspace_members_user_idx ON workspace_members(user_id);
    CREATE INDEX IF NOT EXISTS message_logs_workspace_idx ON message_logs(workspace_id,created_at DESC);

    -- ===== v2: tiered autonomy, zero-friction ingestion, revenue attribution, credits =====
    -- Workspace: autonomy rules, ingestion token, credits, booking link, declared baseline.
    ALTER TABLE workspaces ADD COLUMN IF NOT EXISTS autosend_enabled BOOLEAN NOT NULL DEFAULT false;
    ALTER TABLE workspaces ADD COLUMN IF NOT EXISTS autosend_min_confidence INT NOT NULL DEFAULT 85;
    ALTER TABLE workspaces ADD COLUMN IF NOT EXISTS autosend_max_value NUMERIC NOT NULL DEFAULT 500;
    ALTER TABLE workspaces ADD COLUMN IF NOT EXISTS autosend_daily_cap INT NOT NULL DEFAULT 25;
    ALTER TABLE workspaces ADD COLUMN IF NOT EXISTS autopilot_cold_enabled BOOLEAN NOT NULL DEFAULT false;
    ALTER TABLE workspaces ADD COLUMN IF NOT EXISTS booking_url TEXT NOT NULL DEFAULT '';
    ALTER TABLE workspaces ADD COLUMN IF NOT EXISTS baseline_response_hours NUMERIC;
    ALTER TABLE workspaces ADD COLUMN IF NOT EXISTS ingest_token TEXT;
    ALTER TABLE workspaces ADD COLUMN IF NOT EXISTS credits INT NOT NULL DEFAULT 0;
    ALTER TABLE workspaces ADD COLUMN IF NOT EXISTS digest_enabled BOOLEAN NOT NULL DEFAULT false;
    ALTER TABLE workspaces ADD COLUMN IF NOT EXISTS digest_hour INT NOT NULL DEFAULT 15;
    ALTER TABLE workspaces ADD COLUMN IF NOT EXISTS digest_last_sent DATE;
    ALTER TABLE workspaces ADD COLUMN IF NOT EXISTS fallback_enabled BOOLEAN NOT NULL DEFAULT false;
    ALTER TABLE workspaces ADD COLUMN IF NOT EXISTS fallback_minutes INT NOT NULL DEFAULT 2;
    CREATE UNIQUE INDEX IF NOT EXISTS workspaces_ingest_token_idx ON workspaces(ingest_token) WHERE ingest_token IS NOT NULL;

    -- Leads: provenance, response timing and attribution anchors.
    ALTER TABLE leads ADD COLUMN IF NOT EXISTS source TEXT NOT NULL DEFAULT 'manual';
    ALTER TABLE leads ADD COLUMN IF NOT EXISTS received_at TIMESTAMPTZ;
    ALTER TABLE leads ADD COLUMN IF NOT EXISTS first_response_at TIMESTAMPTZ;
    ALTER TABLE leads ADD COLUMN IF NOT EXISTS rescue_sent_at TIMESTAMPTZ;
    ALTER TABLE leads ADD COLUMN IF NOT EXISTS rescue_overdue_days INT;
    ALTER TABLE leads ADD COLUMN IF NOT EXISTS rescue_channel TEXT;
    ALTER TABLE leads ADD COLUMN IF NOT EXISTS booked_at TIMESTAMPTZ;
    ALTER TABLE leads ADD COLUMN IF NOT EXISTS won_at TIMESTAMPTZ;
    ALTER TABLE leads ADD COLUMN IF NOT EXISTS external_id TEXT;
    ALTER TABLE leads ADD COLUMN IF NOT EXISTS context JSONB NOT NULL DEFAULT '{}'::jsonb;
    -- Legacy rows: anything already followed up counts as an attribution anchor.
    UPDATE leads SET rescue_sent_at=COALESCE(replied_at,created_at) WHERE followed AND rescue_sent_at IS NULL;
    CREATE INDEX IF NOT EXISTS leads_workspace_contact_idx ON leads(workspace_id,lower(contact));

    -- Drafts: confidence + provenance. Replace the all-time UNIQUE with "one OPEN draft per lead/channel".
    ALTER TABLE outreach_drafts DROP CONSTRAINT IF EXISTS outreach_drafts_workspace_id_lead_id_channel_key;
    ALTER TABLE outreach_drafts ADD COLUMN IF NOT EXISTS confidence INT;
    ALTER TABLE outreach_drafts ADD COLUMN IF NOT EXISTS confidence_reasons JSONB NOT NULL DEFAULT '[]'::jsonb;
    ALTER TABLE outreach_drafts ADD COLUMN IF NOT EXISTS blockers JSONB NOT NULL DEFAULT '[]'::jsonb;
    ALTER TABLE outreach_drafts ADD COLUMN IF NOT EXISTS trigger TEXT NOT NULL DEFAULT 'manual';
    ALTER TABLE outreach_drafts ADD COLUMN IF NOT EXISTS ai_source TEXT NOT NULL DEFAULT 'template';
    ALTER TABLE outreach_drafts ADD COLUMN IF NOT EXISTS auto_sent BOOLEAN NOT NULL DEFAULT false;
    ALTER TABLE outreach_drafts ADD COLUMN IF NOT EXISTS send_after TIMESTAMPTZ;
    ALTER TABLE outreach_drafts ADD COLUMN IF NOT EXISTS sent_at TIMESTAMPTZ;
    CREATE UNIQUE INDEX IF NOT EXISTS outreach_drafts_one_open_idx ON outreach_drafts(workspace_id,lead_id,channel)
      WHERE status IN ('draft','processing','scheduled','failed');

    -- Conversation thread (inbound + outbound) used for "smart thread context".
    CREATE TABLE IF NOT EXISTS lead_messages (
      id BIGSERIAL PRIMARY KEY, workspace_id INT NOT NULL REFERENCES workspaces(id) ON DELETE CASCADE,
      lead_id INT NOT NULL REFERENCES leads(id) ON DELETE CASCADE,
      direction TEXT NOT NULL CHECK (direction IN ('in','out')), channel TEXT NOT NULL,
      subject TEXT, body TEXT NOT NULL, provider_id TEXT, created_at TIMESTAMPTZ NOT NULL DEFAULT now()
    );
    CREATE INDEX IF NOT EXISTS lead_messages_lead_idx ON lead_messages(lead_id,created_at DESC);
    CREATE UNIQUE INDEX IF NOT EXISTS lead_messages_provider_idx ON lead_messages(workspace_id,provider_id) WHERE provider_id IS NOT NULL;

    -- Revenue attribution: one row per (lead, milestone) reached AFTER a LeadRescue-assisted message.
    CREATE TABLE IF NOT EXISTS recovery_events (
      id BIGSERIAL PRIMARY KEY, workspace_id INT NOT NULL REFERENCES workspaces(id) ON DELETE CASCADE,
      lead_id INT NOT NULL REFERENCES leads(id) ON DELETE CASCADE,
      kind TEXT NOT NULL CHECK (kind IN ('replied','booked','won')), value NUMERIC NOT NULL DEFAULT 0,
      channel TEXT, hours_after_rescue NUMERIC, created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
      UNIQUE(lead_id,kind)
    );
    CREATE INDEX IF NOT EXISTS recovery_events_ws_idx ON recovery_events(workspace_id,kind,created_at DESC);

    -- Connector credentials (AES-256-GCM encrypted JSON).
    CREATE TABLE IF NOT EXISTS connectors (
      workspace_id INT NOT NULL REFERENCES workspaces(id) ON DELETE CASCADE, kind TEXT NOT NULL,
      config_enc TEXT NOT NULL, key_hint TEXT, created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
      updated_at TIMESTAMPTZ NOT NULL DEFAULT now(), PRIMARY KEY(workspace_id,kind)
    );

    -- Recovery-credit ledger (pay-as-you-recover tier). ref makes grants idempotent.
    CREATE TABLE IF NOT EXISTS credit_ledger (
      id BIGSERIAL PRIMARY KEY, workspace_id INT NOT NULL REFERENCES workspaces(id) ON DELETE CASCADE,
      delta INT NOT NULL, reason TEXT NOT NULL, ref TEXT UNIQUE, amount_cents INT,
      created_at TIMESTAMPTZ NOT NULL DEFAULT now()
    );
    CREATE INDEX IF NOT EXISTS credit_ledger_ws_idx ON credit_ledger(workspace_id,created_at DESC);
    CREATE TABLE IF NOT EXISTS sales_prospects (
      id BIGSERIAL PRIMARY KEY,
      workspace_id INT NOT NULL REFERENCES workspaces(id) ON DELETE CASCADE,
      company TEXT NOT NULL,
      website TEXT NOT NULL DEFAULT '',
      contact_name TEXT NOT NULL DEFAULT '',
      email TEXT NOT NULL DEFAULT '',
      phone TEXT NOT NULL DEFAULT '',
      niche TEXT NOT NULL DEFAULT '',
      estimated_value NUMERIC NOT NULL DEFAULT 249,
      stage TEXT NOT NULL DEFAULT 'researching' CHECK (stage IN ('researching','qualified','contacted','replied','meeting','proposal','won','lost')),
      source TEXT NOT NULL DEFAULT 'manual',
      notes TEXT NOT NULL DEFAULT '',
      next_followup DATE,
      last_contact_at TIMESTAMPTZ,
      created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
      updated_at TIMESTAMPTZ NOT NULL DEFAULT now()
    );
    CREATE INDEX IF NOT EXISTS sales_prospects_workspace_stage_idx ON sales_prospects(workspace_id,stage,updated_at DESC);
    CREATE INDEX IF NOT EXISTS sales_prospects_followup_idx ON sales_prospects(workspace_id,next_followup) WHERE next_followup IS NOT NULL;
    ALTER TABLE sales_prospects ADD COLUMN IF NOT EXISTS website_analysis JSONB;
    ALTER TABLE sales_prospects ADD COLUMN IF NOT EXISTS analyzed_at TIMESTAMPTZ;
    ALTER TABLE sales_prospects ADD COLUMN IF NOT EXISTS fit_score INT;
    CREATE TABLE IF NOT EXISTS sales_prospect_activities (
      id BIGSERIAL PRIMARY KEY,
      workspace_id INT NOT NULL REFERENCES workspaces(id) ON DELETE CASCADE,
      prospect_id BIGINT NOT NULL REFERENCES sales_prospects(id) ON DELETE CASCADE,
      kind TEXT NOT NULL CHECK (kind IN ('note','email','linkedin','call','meeting','stage_change')),
      body TEXT NOT NULL DEFAULT '',
      created_at TIMESTAMPTZ NOT NULL DEFAULT now()
    );
    CREATE INDEX IF NOT EXISTS sales_prospect_activities_idx ON sales_prospect_activities(workspace_id,prospect_id,created_at DESC);
    ALTER TABLE sales_prospect_activities DROP CONSTRAINT IF EXISTS sales_prospect_activities_kind_check;
    ALTER TABLE sales_prospect_activities ADD CONSTRAINT sales_prospect_activities_kind_check CHECK (kind IN ('note','email','linkedin','call','meeting','stage_change','reply','proposal'));
    ALTER TABLE sales_prospects ADD COLUMN IF NOT EXISTS outreach_opted_out_at TIMESTAMPTZ;
    ALTER TABLE sales_prospects ADD COLUMN IF NOT EXISTS outreach_permission_basis TEXT NOT NULL DEFAULT '';
    ALTER TABLE sales_prospects ADD COLUMN IF NOT EXISTS won_at TIMESTAMPTZ;
    UPDATE sales_prospects SET won_at=updated_at WHERE stage='won' AND won_at IS NULL;
    CREATE TABLE IF NOT EXISTS sales_outreach_queue (
      id BIGSERIAL PRIMARY KEY,
      workspace_id INT NOT NULL REFERENCES workspaces(id) ON DELETE CASCADE,
      prospect_id BIGINT NOT NULL REFERENCES sales_prospects(id) ON DELETE CASCADE,
      channel TEXT NOT NULL CHECK(channel IN ('email','linkedin','call')),
      step_no INT NOT NULL CHECK(step_no BETWEEN 1 AND 5),
      scheduled_at TIMESTAMPTZ NOT NULL,
      status TEXT NOT NULL DEFAULT 'scheduled' CHECK(status IN ('scheduled','sent','cancelled','skipped')),
      subject TEXT NOT NULL DEFAULT '', body TEXT NOT NULL DEFAULT '',
      created_at TIMESTAMPTZ NOT NULL DEFAULT now(), updated_at TIMESTAMPTZ NOT NULL DEFAULT now(),
      UNIQUE(workspace_id,prospect_id,channel,step_no)
    );
    CREATE INDEX IF NOT EXISTS sales_outreach_due_idx ON sales_outreach_queue(workspace_id,scheduled_at) WHERE status='scheduled';
    ALTER TABLE sales_prospects ADD COLUMN IF NOT EXISTS auto_status TEXT NOT NULL DEFAULT '';
    ALTER TABLE sales_prospects ADD COLUMN IF NOT EXISTS contact_source_url TEXT NOT NULL DEFAULT '';
    ALTER TABLE sales_prospects ADD COLUMN IF NOT EXISTS converted_user_id INT REFERENCES users(id) ON DELETE SET NULL;
    CREATE TABLE IF NOT EXISTS acq_settings (
      workspace_id INT PRIMARY KEY REFERENCES workspaces(id) ON DELETE CASCADE,
      enabled BOOLEAN NOT NULL DEFAULT false, config JSONB NOT NULL DEFAULT '{}'::jsonb,
      last_run_at TIMESTAMPTZ, updated_at TIMESTAMPTZ NOT NULL DEFAULT now()
    );
    ALTER TABLE acq_settings ADD COLUMN IF NOT EXISTS last_summary JSONB;
    ALTER TABLE users ADD COLUMN IF NOT EXISTS lifecycle_opt_out BOOLEAN NOT NULL DEFAULT false;
    CREATE TABLE IF NOT EXISTS lifecycle_events (
      id BIGSERIAL PRIMARY KEY, user_id INT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
      kind TEXT NOT NULL, created_at TIMESTAMPTZ NOT NULL DEFAULT now(), UNIQUE(user_id, kind)
    );
    CREATE TABLE IF NOT EXISTS feedback (
      id BIGSERIAL PRIMARY KEY, user_id INT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
      score INT NOT NULL CHECK (score BETWEEN 1 AND 5), source TEXT NOT NULL DEFAULT 'checkin', created_at TIMESTAMPTZ NOT NULL DEFAULT now()
    );
    CREATE TABLE IF NOT EXISTS sales_installations (
      id BIGSERIAL PRIMARY KEY,
      workspace_id INT NOT NULL REFERENCES workspaces(id) ON DELETE CASCADE,
      prospect_id BIGINT NOT NULL REFERENCES sales_prospects(id) ON DELETE RESTRICT,
      package_name TEXT NOT NULL DEFAULT 'Growth installation',
      agreed_amount NUMERIC NOT NULL CHECK (agreed_amount >= 0),
      currency TEXT NOT NULL DEFAULT 'USD',
      status TEXT NOT NULL DEFAULT 'onboarding' CHECK(status IN ('onboarding','in_progress','completed','paused','cancelled')),
      start_date DATE NOT NULL DEFAULT CURRENT_DATE,
      target_date DATE,
      scope TEXT NOT NULL DEFAULT '',
      notes TEXT NOT NULL DEFAULT '',
      created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
      updated_at TIMESTAMPTZ NOT NULL DEFAULT now(),
      UNIQUE(workspace_id,prospect_id)
    );
    CREATE INDEX IF NOT EXISTS sales_installations_workspace_idx ON sales_installations(workspace_id,status,created_at DESC);
    CREATE TABLE IF NOT EXISTS sales_installation_tasks (
      id BIGSERIAL PRIMARY KEY,
      workspace_id INT NOT NULL REFERENCES workspaces(id) ON DELETE CASCADE,
      installation_id BIGINT NOT NULL REFERENCES sales_installations(id) ON DELETE CASCADE,
      title TEXT NOT NULL,
      details TEXT NOT NULL DEFAULT '',
      status TEXT NOT NULL DEFAULT 'pending' CHECK(status IN ('pending','in_progress','done','skipped')),
      sort_order INT NOT NULL DEFAULT 0,
      completed_at TIMESTAMPTZ,
      updated_at TIMESTAMPTZ NOT NULL DEFAULT now()
    );
    CREATE INDEX IF NOT EXISTS sales_installation_tasks_idx ON sales_installation_tasks(workspace_id,installation_id,sort_order);
    CREATE TABLE IF NOT EXISTS sales_installation_payments (
      id BIGSERIAL PRIMARY KEY,
      workspace_id INT NOT NULL REFERENCES workspaces(id) ON DELETE CASCADE,
      installation_id BIGINT NOT NULL REFERENCES sales_installations(id) ON DELETE CASCADE,
      amount NUMERIC NOT NULL CHECK(amount > 0),
      currency TEXT NOT NULL DEFAULT 'USD',
      method TEXT NOT NULL DEFAULT 'bank_transfer' CHECK(method IN ('bank_transfer','mobile_money','card','cash','other')),
      reference TEXT NOT NULL DEFAULT '',
      paid_at TIMESTAMPTZ NOT NULL DEFAULT now(),
      notes TEXT NOT NULL DEFAULT '',
      created_at TIMESTAMPTZ NOT NULL DEFAULT now()
    );
    CREATE INDEX IF NOT EXISTS sales_installation_payments_idx ON sales_installation_payments(workspace_id,installation_id,paid_at DESC);

  `);
}