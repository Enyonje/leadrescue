import { q } from './db.js';
import { encryptJson, decryptJson } from './secrets.js';

export const CONNECTOR_KINDS = ['whatsapp', 'meta', 'shopify', 'hubspot', 'pipedrive'];

export async function getConnector(workspaceId, kind) {
  const { rows } = await q('SELECT config_enc FROM connectors WHERE workspace_id=$1 AND kind=$2', [workspaceId, kind]);
  if (!rows[0]) return null;
  try { return decryptJson(rows[0].config_enc); } catch { return null; }
}

export async function saveConnector(workspaceId, kind, config, keyHint = null) {
  await q(`INSERT INTO connectors(workspace_id,kind,config_enc,key_hint) VALUES($1,$2,$3,$4)
    ON CONFLICT(workspace_id,kind) DO UPDATE SET config_enc=EXCLUDED.config_enc,key_hint=EXCLUDED.key_hint,updated_at=now()`, [workspaceId, kind, encryptJson(config), keyHint]);
}

export const deleteConnector = (workspaceId, kind) => q('DELETE FROM connectors WHERE workspace_id=$1 AND kind=$2', [workspaceId, kind]);

export async function listConnectorStatus(workspaceId) {
  const { rows } = await q('SELECT kind,key_hint,updated_at FROM connectors WHERE workspace_id=$1', [workspaceId]);
  return Object.fromEntries(rows.map(r => [r.kind, { connected: true, hint: r.key_hint, updated_at: r.updated_at }]));
}

/** What can this workspace actually send with right now? Used by the confidence engine and the UI. */
export async function sendingCapabilities(workspaceId) {
  const wa = await getConnector(workspaceId, 'whatsapp');
  const email = !!process.env.RESEND_API_KEY;
  const waReady = !!((wa?.access_token && wa?.phone_number_id) || (process.env.WHATSAPP_ACCESS_TOKEN && process.env.WHATSAPP_PHONE_NUMBER_ID));
  return { email, whatsapp: waReady, whatsapp_template: !!(wa?.template_name || process.env.WHATSAPP_TEMPLATE_NAME), wa_creds: wa };
}
