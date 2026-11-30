export const workspace = { get: () => localStorage.getItem('lr_workspace'), set: id => id ? localStorage.setItem('lr_workspace', String(id)) : localStorage.removeItem('lr_workspace') };

export const tok = {
  get: () => localStorage.getItem('lr_token'),
  set: t => (t ? localStorage.setItem('lr_token', t) : localStorage.removeItem('lr_token')),
};

export async function api(path, { method = 'GET', body } = {}) {
  const r = await fetch('/api' + path, {
    method,
    headers: { 'Content-Type': 'application/json', ...(tok.get() ? { Authorization: 'Bearer ' + tok.get() } : {}), ...(workspace.get() ? { 'X-Workspace-Id': workspace.get() } : {}) },
    body: body ? JSON.stringify(body) : undefined,
  });
  const data = await r.json().catch(() => ({}));
  if (!r.ok) throw Object.assign(new Error(data.error || 'Request failed'), { status: r.status });
  return data;
}

// Minimal CSV parser (handles quoted fields). First row = headers.
export function parseCsv(text) {
  const rows = [];
  let row = [], cell = '', q = false;
  for (let i = 0; i < text.length; i++) {
    const c = text[i];
    if (q) {
      if (c === '"' && text[i + 1] === '"') { cell += '"'; i++; }
      else if (c === '"') q = false;
      else cell += c;
    } else if (c === '"') q = true;
    else if (c === ',') { row.push(cell.trim()); cell = ''; }
    else if (c === '\n' || c === '\r') {
      if (c === '\r' && text[i + 1] === '\n') i++;
      row.push(cell.trim()); cell = '';
      if (row.some(Boolean)) rows.push(row);
      row = [];
    } else cell += c;
  }
  row.push(cell.trim());
  if (row.some(Boolean)) rows.push(row);
  const head = (rows.shift() || []).map(h => h.replace(/^\uFEFF/, '').trim().toLowerCase());
  return rows.map(r => {
    const o = {};
    head.forEach((h, i) => (o[h] = r[i]));
    return {
      name: o.name, contact: o.contact || o.email || o.phone || '', value: o.value, status: o.status,
      notes: o.notes, last_contact: o.last_contact,
    };
  });
}
