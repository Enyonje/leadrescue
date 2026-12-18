// HubSpot + Pipedrive: read-only lookups used to ground drafts in real deal stages,
// and "import stalled open deals" so reps never retype pipeline into LeadRescue.
const T = 5000;
async function jf(url, opts = {}) {
  const r = await fetch(url, { ...opts, signal: AbortSignal.timeout(T) });
  const d = await r.json().catch(() => ({}));
  if (!r.ok) throw new Error(`${new URL(url).hostname} ${r.status}: ${d.message || d.error || 'request failed'}`);
  return d;
}

// ---------- HubSpot (private app token) ----------
const hs = token => ({ Authorization: `Bearer ${token}`, 'Content-Type': 'application/json' });
const HS = 'https://api.hubapi.com';
const stageCache = new Map();
async function hsStageLabels(token) {
  const hit = stageCache.get(token);
  if (hit && Date.now() - hit.at < 600000) return hit.map;
  const d = await jf(`${HS}/crm/v3/pipelines/deals`, { headers: hs(token) });
  const map = {};
  for (const p of d.results || []) for (const s of p.stages || []) map[s.id] = s.label;
  stageCache.set(token, { at: Date.now(), map });
  return map;
}

export async function hubspotDealForEmail(token, email) {
  const c = await jf(`${HS}/crm/v3/objects/contacts/search`, { method: 'POST', headers: hs(token),
    body: JSON.stringify({ filterGroups: [{ filters: [{ propertyName: 'email', operator: 'EQ', value: email }] }], limit: 1 }) });
  const id = c.results?.[0]?.id; if (!id) return null;
  const a = await jf(`${HS}/crm/v3/objects/contacts/${id}/associations/deals`, { headers: hs(token) });
  const ids = (a.results || []).map(x => ({ id: x.id || x.toObjectId })).slice(0, 10);
  if (!ids.length) return null;
  const d = await jf(`${HS}/crm/v3/objects/deals/batch/read`, { method: 'POST', headers: hs(token),
    body: JSON.stringify({ properties: ['dealname', 'amount', 'dealstage', 'hs_is_closed', 'hs_lastmodifieddate'], inputs: ids }) });
  const open = (d.results || []).filter(x => x.properties?.hs_is_closed !== 'true')
    .sort((x, y) => String(y.properties?.hs_lastmodifieddate).localeCompare(String(x.properties?.hs_lastmodifieddate)))[0];
  if (!open) return null;
  const labels = await hsStageLabels(token).catch(() => ({}));
  const p = open.properties;
  return { source: 'hubspot', title: p.dealname, amount: Number(p.amount) || 0, stage: labels[p.dealstage] || p.dealstage };
}

export async function hubspotStalledDeals(token, limit = 25, staleDays = 3) {
  const d = await jf(`${HS}/crm/v3/objects/deals/search`, { method: 'POST', headers: hs(token), body: JSON.stringify({
    filterGroups: [{ filters: [{ propertyName: 'hs_is_closed', operator: 'EQ', value: 'false' }, { propertyName: 'hs_lastmodifieddate', operator: 'LT', value: String(Date.now() - staleDays * 864e5) }] }],
    properties: ['dealname', 'amount', 'dealstage', 'hs_lastmodifieddate'], sorts: [{ propertyName: 'hs_lastmodifieddate', direction: 'ASCENDING' }], limit }) });
  const deals = d.results || []; if (!deals.length) return [];
  const assoc = await jf(`${HS}/crm/v4/associations/deals/contacts/batch/read`, { method: 'POST', headers: hs(token), body: JSON.stringify({ inputs: deals.map(x => ({ id: x.id })) }) });
  const dealToContact = {};
  for (const r of assoc.results || []) if (r.to?.[0]) dealToContact[r.from.id] = r.to[0].toObjectId;
  const cids = [...new Set(Object.values(dealToContact))].map(String);
  const contacts = cids.length ? await jf(`${HS}/crm/v3/objects/contacts/batch/read`, { method: 'POST', headers: hs(token), body: JSON.stringify({ properties: ['email', 'phone', 'firstname', 'lastname'], inputs: cids.map(id => ({ id })) }) }) : { results: [] };
  const cmap = Object.fromEntries((contacts.results || []).map(c => [String(c.id), c.properties]));
  const labels = await hsStageLabels(token).catch(() => ({}));
  return deals.map(x => {
    const c = cmap[String(dealToContact[x.id])] || {};
    return { external_id: `hubspot:${x.id}`, name: [c.firstname, c.lastname].filter(Boolean).join(' ') || x.properties.dealname, contact: c.email || c.phone || '', value: Number(x.properties.amount) || 0,
      last_contact: String(x.properties.hs_lastmodifieddate || '').slice(0, 10), deal: { source: 'hubspot', title: x.properties.dealname, amount: Number(x.properties.amount) || 0, stage: labels[x.properties.dealstage] || x.properties.dealstage } };
  }).filter(x => x.contact);
}

// ---------- Pipedrive (personal API token) ----------
const PD = 'https://api.pipedrive.com/v1';
const pd = cfg => ({ 'x-api-token': cfg.api_token });
const stageNames = new Map();
async function pdStage(cfg, id) {
  const k = `${cfg.api_token}:${id}`;
  if (stageNames.has(k)) return stageNames.get(k);
  const d = await jf(`${PD}/stages/${id}`, { headers: pd(cfg) }).catch(() => ({}));
  const n = d.data?.name || String(id); stageNames.set(k, n); return n;
}

export async function pipedriveDealForEmail(cfg, email) {
  const s = await jf(`${PD}/persons/search?term=${encodeURIComponent(email)}&fields=email&exact_match=true&limit=1`, { headers: pd(cfg) });
  const pid = s.data?.items?.[0]?.item?.id; if (!pid) return null;
  const d = await jf(`${PD}/persons/${pid}/deals?status=open&sort=update_time%20DESC&limit=1`, { headers: pd(cfg) });
  const deal = d.data?.[0]; if (!deal) return null;
  return { source: 'pipedrive', title: deal.title, amount: Number(deal.value) || 0, currency: deal.currency, stage: await pdStage(cfg, deal.stage_id) };
}

export async function pipedriveStalledDeals(cfg, limit = 25, staleDays = 3) {
  const d = await jf(`${PD}/deals?status=open&sort=update_time%20ASC&limit=${Math.min(100, limit * 3)}`, { headers: pd(cfg) });
  const cutoff = Date.now() - staleDays * 864e5; const out = [];
  for (const x of d.data || []) {
    if (new Date(String(x.update_time).replace(' ', 'T') + 'Z').getTime() > cutoff) continue;
    const p = x.person_id || {};
    const contact = p.email?.find?.(e => e.primary)?.value || p.email?.[0]?.value || p.phone?.[0]?.value || '';
    if (!contact) continue;
    out.push({ external_id: `pipedrive:${x.id}`, name: p.name || x.title, contact, value: Number(x.value) || 0, last_contact: String(x.update_time).slice(0, 10),
      deal: { source: 'pipedrive', title: x.title, amount: Number(x.value) || 0, currency: x.currency, stage: await pdStage(cfg, x.stage_id) } });
    if (out.length >= limit) break;
  }
  return out;
}

export async function verifyCrm(kind, cfg) {
  if (kind === 'hubspot') await jf(`${HS}/crm/v3/objects/contacts?limit=1`, { headers: hs(cfg.access_token) });
  else if (kind === 'pipedrive') await jf(`${PD}/users/me`, { headers: pd(cfg) });
  else throw new Error('Unknown CRM');
}

/** Best-effort deal lookup across whichever CRMs the workspace connected. Never throws. */
export async function lookupDeal(connectors, email) {
  if (!email) return null;
  try { if (connectors.hubspot?.access_token) { const d = await hubspotDealForEmail(connectors.hubspot.access_token, email); if (d) return d; } } catch (e) { console.warn('HubSpot lookup:', e.message); }
  try { if (connectors.pipedrive?.api_token) { const d = await pipedriveDealForEmail(connectors.pipedrive, email); if (d) return d; } } catch (e) { console.warn('Pipedrive lookup:', e.message); }
  return null;
}
