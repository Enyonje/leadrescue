import dns from 'node:dns/promises';
import net from 'node:net';

// Website review helpers. Only fetch public HTTPS websites; reject private/local destinations
// and re-check every redirect to reduce SSRF risk.
export const isPrivateAddress = address => {
  if (net.isIPv4(address)) {
    const [a,b] = address.split('.').map(Number);
    return a===0 || a===10 || a===127 || a>=224 || (a===169&&b===254) || (a===172&&b>=16&&b<=31) || (a===192&&b===168) || (a===100&&b>=64&&b<=127) || (a===198&&(b===18||b===19));
  }
  if (net.isIPv6(address)) {
    const x=address.toLowerCase();
    return x==='::1' || x==='::' || x.startsWith('fc') || x.startsWith('fd') || x.startsWith('fe8') || x.startsWith('fe9') || x.startsWith('fea') || x.startsWith('feb') || x.startsWith('::ffff:127.') || x.startsWith('::ffff:10.') || x.startsWith('::ffff:192.168.');
  }
  return true;
};
export async function validatePublicHttps(raw) {
  let u; try { u=new URL(raw); } catch { throw new Error('Enter a valid website URL.'); }
  if (u.protocol!=='https:' || !u.hostname || u.username || u.password || net.isIP(u.hostname)) throw new Error('Website analysis only supports public HTTPS domain names.');
  if (['localhost','localhost.localdomain'].includes(u.hostname.toLowerCase()) || u.hostname.endsWith('.local') || u.hostname.endsWith('.internal')) throw new Error('Local websites cannot be analyzed.');
  const addresses=await dns.lookup(u.hostname,{all:true,verbatim:true});
  if (!addresses.length || addresses.some(x=>isPrivateAddress(x.address))) throw new Error('This website does not resolve to a publicly reachable address.');
  return u;
}
export async function fetchPublicHtml(raw) {
  let current=raw;
  for(let hop=0;hop<4;hop++) {
    const u=await validatePublicHttps(current);
    const controller=new AbortController(); const timer=setTimeout(()=>controller.abort(),9000);
    let response;
    try { response=await fetch(u,{redirect:'manual',signal:controller.signal,headers:{'User-Agent':'LeadRescueSiteReview/1.0 (+https://leadrescue.nexusthecore.com)','Accept':'text/html,application/xhtml+xml'}}); }
    finally { clearTimeout(timer); }
    if([301,302,303,307,308].includes(response.status)) {
      const location=response.headers.get('location'); if(!location) throw new Error('Website redirected without a destination.');
      current=new URL(location,u).toString(); continue;
    }
    if(!response.ok) throw new Error(`Website returned HTTP ${response.status}.`);
    const type=response.headers.get('content-type')||'';
    if(!type.includes('text/html') && !type.includes('application/xhtml+xml')) throw new Error('The website did not return an HTML page.');
    const reader=response.body?.getReader(); if(!reader) throw new Error('Website response was empty.');
    const chunks=[]; let size=0;
    while(true){const {done,value}=await reader.read();if(done)break;size+=value.byteLength;if(size>1024*1024){await reader.cancel();throw new Error('Website page is larger than the 1 MB review limit.');}chunks.push(value);}
    return {url:u.toString(),html:new TextDecoder().decode(Buffer.concat(chunks))};
  }
  throw new Error('Website has too many redirects.');
}
export const htmlText = html => html.replace(/<script\b[\s\S]*?<\/script>/gi,' ').replace(/<style\b[\s\S]*?<\/style>/gi,' ').replace(/<[^>]+>/g,' ').replace(/&nbsp;|&#160;/gi,' ').replace(/&amp;/gi,'&').replace(/&quot;/gi,'"').replace(/&#39;|&apos;/gi,"'").replace(/\s+/g,' ').trim();
export function reviewWebsite(html,url) {
  const text=htmlText(html).toLowerCase();
  const title=(html.match(/<title[^>]*>([\s\S]*?)<\/title>/i)?.[1]||'').replace(/<[^>]+>/g,'').trim().slice(0,180);
  const description=(html.match(/<meta[^>]+name=["']description["'][^>]+content=["']([^"']*)/i)?.[1]||html.match(/<meta[^>]+content=["']([^"']*)["'][^>]+name=["']description["']/i)?.[1]||'').slice(0,300);
  const checks=[
    ['contact_path','Contact page or contact form',/(contact us|contact form|contact page|send us a message|get in touch)/i.test(text)],
    ['phone_visible','Phone number visible',/(\+?\d[\d\s().-]{7,}\d)/.test(text)],
    ['email_visible','Email address visible',/mailto:|[a-z0-9._%+-]+@[a-z0-9.-]+\.[a-z]{2,}/i.test(html)],
    ['whatsapp','WhatsApp contact link',/wa\.me\/|whatsapp\.com\/|api\.whatsapp/i.test(html)],
    ['lead_cta','Enquiry / quote / booking call-to-action',/(request a quote|get a quote|book now|book an appointment|free consultation|request information|send enquiry|submit inquiry|enquire now)/i.test(text)],
    ['form','HTML form present',/<form\b/i.test(html)],
    ['chat_widget','Chat or messaging widget reference',/(tawk\.to|intercom|crisp\.chat|livechat|tidio|hubspot.*chat)/i.test(html)],
    ['followup_signal','No public evidence of automated follow-up',false],
  ];
  const present=checks.filter(x=>x[2]).length;
  const gaps=checks.filter(x=>!x[2]).map(x=>x[1]);
  const fit=Math.min(95,Math.max(20,35+(checks.filter(x=>!x[2]&&x[0]!=='followup_signal').length*7)+( /(real estate|property|clinic|dental|hotel|automotive|car dealer|insurance|education|travel|furniture)/i.test(text+' '+url)?10:0)));
  return {url,title,description,reviewed_at:new Date().toISOString(),checks:checks.map(([key,label,found])=>({key,label,found})),observations:[`Detected ${present} of ${checks.length-1} visible website signals.`,`This is a public-page review only; it cannot establish whether enquiries are missed or whether follow-ups are automated.`],potential_gaps:gaps.filter(x=>x!=='No public evidence of automated follow-up'),fit_score:fit,disclaimer:'Automated heuristic review of one public page. Confirm every observation manually before using it in a sales conversation.'};
}


// ---- Contact discovery for the acquisition autopilot (public pages only, robots.txt respected) ----
const UA = 'LeadRescueSiteReview/1.0';
async function fetchText(raw, maxBytes = 200_000) {
  const u = await validatePublicHttps(raw);
  const c = new AbortController(); const t = setTimeout(() => c.abort(), 6000);
  try {
    const r = await fetch(u, { redirect: 'manual', signal: c.signal, headers: { 'User-Agent': UA } });
    if (!r.ok) return null;
    return (await r.text()).slice(0, maxBytes);
  } catch { return null; } finally { clearTimeout(t); }
}
/** Parse robots.txt rules for our agent (falls back to "*"). Missing robots.txt means allowed. */
export function robotsDisallows(txt, path) {
  const groups = []; let cur = null;
  for (const line of String(txt || '').split(/\r?\n/)) {
    const m = line.replace(/#.*/, '').match(/^\s*([a-z-]+)\s*:\s*(.*)\s*$/i); if (!m) continue;
    const k = m[1].toLowerCase(), v = m[2].trim();
    if (k === 'user-agent') { if (!cur || cur.rules.length) { cur = { agents: [], rules: [] }; groups.push(cur); } cur.agents.push(v.toLowerCase()); }
    else if (cur && (k === 'disallow' || k === 'allow')) cur.rules.push([k, v]);
  }
  const g = groups.find(x => x.agents.some(a => a !== '*' && UA.toLowerCase().includes(a))) || groups.find(x => x.agents.includes('*'));
  if (!g) return false;
  let best = null;
  for (const [k, v] of g.rules) if (v && path.startsWith(v) && (!best || v.length >= best[1].length)) best = [k, v];
  return Boolean(best && best[0] === 'disallow');
}
export async function robotsAllows(origin, path = '/') {
  const txt = await fetchText(`${origin}/robots.txt`);
  return !robotsDisallows(txt, path);
}
const JUNK = /(\.(png|jpe?g|gif|webp|svg|css|js)$)|example\.|sentry|wixpress|noreply|no-reply|donotreply|privacy@|dpo@|abuse@|postmaster@|@2x/i;
const ROLE = [/^(info|hello|contact|enquir|inquir|sales|office|admin|reception|bookings?|support)/i];
export function extractEmails(html) {
  const found = new Set();
  for (const m of String(html).matchAll(/mailto:([^"'?\s>]+)/gi)) found.add(decodeURIComponent(m[1]).toLowerCase());
  for (const m of String(html).matchAll(/[a-z0-9._%+-]+@[a-z0-9-]+(?:\.[a-z0-9-]+)*\.[a-z]{2,}/gi)) found.add(m[0].toLowerCase());
  return [...found].filter(e => /^\S+@\S+\.\S+$/.test(e) && !JUNK.test(e));
}
export function pickBestEmail(emails, host) {
  const root = String(host).replace(/^www\./, '');
  const score = e => (e.endsWith('@' + root) || e.split('@')[1].endsWith('.' + root) ? 10 : 0) + (ROLE[0].test(e.split('@')[0]) ? 5 : 0);
  return [...emails].sort((a, b) => score(b) - score(a))[0] || null;
}
/** Find one public business email on the site's own pages (home + contact page). Returns null if robots.txt disallows or none is published. */
export async function findContact(website) {
  let u; try { u = new URL(/^https?:/i.test(website) ? website : 'https://' + website); } catch { return null; }
  u.protocol = 'https:';
  if (!(await robotsAllows(u.origin, '/'))) return { blocked: true };
  const home = await fetchPublicHtml(u.origin + '/').catch(() => null);
  if (!home) return null;
  let emails = extractEmails(home.html), source = home.url;
  if (!emails.length) {
    const href = home.html.match(/href=["']([^"']*contact[^"']*)["']/i)?.[1];
    if (href) {
      let cu; try { cu = new URL(href, home.url); } catch { cu = null; }
      if (cu && cu.hostname === u.hostname && (await robotsAllows(u.origin, cu.pathname))) {
        const page = await fetchPublicHtml(cu.toString()).catch(() => null);
        if (page) { emails = extractEmails(page.html); source = page.url; }
      }
    }
  }
  const email = pickBestEmail(emails, u.hostname);
  return email ? { email, source_url: source, review: reviewWebsite(home.html, home.url) } : { review: reviewWebsite(home.html, home.url) };
}
