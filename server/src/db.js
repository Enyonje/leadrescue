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
    ALTER TABLE workspaces ADD COLUMN IF NOT EXISTS currency TEXT NOT NULL DEFAULT 'USD';
    ALTER TABLE workspaces ADD COLUMN IF NOT EXISTS followup_sequence_enabled BOOLEAN NOT NULL DEFAULT false;
    ALTER TABLE workspaces ADD COLUMN IF NOT EXISTS ai_tone TEXT NOT NULL DEFAULT 'Friendly, professional and concise';
    CREATE TABLE IF NOT EXISTS followup_sequence_runs (id BIGSERIAL PRIMARY KEY, workspace_id INT NOT NULL REFERENCES workspaces(id) ON DELETE CASCADE, lead_id INT NOT NULL REFERENCES leads(id) ON DELETE CASCADE, started_at TIMESTAMPTZ NOT NULL DEFAULT now(), UNIQUE(workspace_id,lead_id));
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
      error TEXT, created_at TIMESTAMPTZ NOT NULL DEFAULT now(), updated_at TIMESTAMPTZ NOT NULL DEFAULT now(),
      UNIQUE(workspace_id,lead_id,channel)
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
  `);
}