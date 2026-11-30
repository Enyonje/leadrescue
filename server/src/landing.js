// Server-rendered, crawlable marketing pages: / , /for/:industry , /sitemap.xml , /robots.txt
const SITE = () => (process.env.SITE_URL || 'http://localhost:4000').replace(/\/$/, '');

const INDUSTRIES = {
  'real-estate': { name: 'Real estate agencies', h1: 'Stop losing property enquiries to slow follow-up', intro: 'Buyers message several agents at once. The one who replies first, and keeps following up, usually wins the listing or the sale.', pains: ['Portal and website enquiries that sit unanswered over the weekend', 'Viewings that never get a next-step message', 'No view of how much commission is stuck in cold leads'] },
  ecommerce: { name: 'E-commerce stores', h1: 'Win back the shoppers who asked questions but never bought', intro: 'Pre-sale questions, bulk-order requests and quote enquiries are high-intent. A quick, personal follow-up often turns them into orders.', pains: ['Bulk and wholesale enquiries that never get a quote', 'Customers who asked about shipping or sizing and vanished', 'WhatsApp and email threads nobody owns'] },
  'marketing-agencies': { name: 'Digital marketing agencies', h1: 'Turn proposals that went quiet into signed clients', intro: 'Agencies send plenty of proposals and forget most follow-ups. Track every prospect and nudge them at the right moment.', pains: ['Proposals sent, then silence for weeks', 'Discovery calls with no written next step', 'No pipeline number to show the founder'] },
  consultants: { name: 'Consultants', h1: 'Follow up like a pro without becoming a full-time salesperson', intro: 'Solo consultants lose work in the gap between a good first call and a signed engagement. Make follow-up a habit, not a chore.', pains: ['Great intro calls that never become proposals', 'Referrals you meant to reply to last month', 'Feast-or-famine months caused by an uneven pipeline'] },
  'recruitment-agencies': { name: 'Recruitment agencies', h1: 'Keep every client and candidate conversation moving', intro: 'Placements depend on timing. Missed follow-ups mean missed vacancies and candidates who accept another offer.', pains: ['Client briefs that go cold before you submit candidates', 'Candidates left without updates', 'Business-development leads forgotten between placements'] },
  freelancers: { name: 'Freelancers', h1: 'Get paid for the work you already earned the chance to win', intro: 'Every quote you send is a potential project. A friendly nudge a few days later is often all it takes.', pains: ['Quotes sent and never answered', 'Past clients you never check in with', 'No record of who you contacted and when'] },
  'software-companies': { name: 'Small software companies', h1: 'Follow up on demos and trials before they go cold', intro: 'Early-stage teams run demos and trials without a system. Catch every interested prospect and send a relevant next step.', pains: ['Demo requests that drop off after the call', 'Trial users who never hear from a human', 'Founders chasing leads from memory'] },
};

const FAQ = [
  ['What is LeadRescue AI?', 'LeadRescue AI is a lead follow-up tool. You add or import your leads, it shows who has gone cold and writes ready-to-send email and WhatsApp follow-ups.'],
  ['Do I need to connect my CRM or inbox?', 'No. You can add leads manually, import a CSV or paste a conversation. Integrations are not required to get started.'],
  ['Is there a free plan?', 'Yes. The free plan includes 10 leads and basic follow-ups. Paid plans start at $9 per month.'],
  ['Can it send messages automatically?', 'Today it drafts messages for you to review and send by email or WhatsApp, so every message stays personal and under your control.'],
];

const css = `*{box-sizing:border-box}body{margin:0;font:17px/1.6 system-ui,-apple-system,Segoe UI,Roboto,sans-serif;color:#14181f;background:#fff}
a{color:#0f766e}.w{max-width:960px;margin:0 auto;padding:0 20px}header{border-bottom:1px solid #e3e6ec}header .w{display:flex;justify-content:space-between;align-items:center;padding:14px 20px}
.logo{font-weight:700;font-size:19px;text-decoration:none;color:#14181f}.logo span{color:#0f766e}nav a{margin-left:18px;text-decoration:none;color:#475467;font-size:15px}
.btn{display:inline-block;background:#0f766e;color:#fff;padding:12px 22px;border-radius:10px;text-decoration:none;font-weight:600}
.hero{text-align:center;padding:64px 0 40px}h1{font-size:clamp(30px,5vw,48px);line-height:1.15;margin:0 0 14px}.hero p{color:#475467;max-width:620px;margin:0 auto 24px;font-size:19px}
h2{font-size:28px;margin:48px 0 12px}.g{display:grid;gap:16px;grid-template-columns:repeat(auto-fit,minmax(210px,1fr))}.c{border:1px solid #e3e6ec;border-radius:12px;padding:18px}.c h3{margin:0 0 6px;font-size:18px}
.calc{background:#f7f8fa;border-radius:14px;padding:22px}.calc .r{display:flex;gap:12px;flex-wrap:wrap}.calc label{flex:1;min-width:140px;font-size:14px;color:#475467}.calc input{width:100%;padding:9px;border:1px solid #d0d5dd;border-radius:8px;font:inherit}
.big{font-size:34px;font-weight:700;color:#b42318}.p{font-size:30px;font-weight:700}.p small{font-size:14px;color:#667085;font-weight:400}
footer{border-top:1px solid #e3e6ec;margin-top:64px;padding:28px 0;color:#667085;font-size:15px}footer a{margin-right:14px}details{border-bottom:1px solid #e3e6ec;padding:12px 0}summary{font-weight:600;cursor:pointer}`;

const PLANS = [['Free', 0, '10 leads, basic follow-ups'], ['Starter', 9, '100 leads'], ['Growth', 19, '500 leads, AI assistance'], ['Business', 49, '2,000 leads, automation'], ['Agency', 99, '20,000 leads (single workspace)']];

function layout({ title, desc, path, body, ld = [] }) {
  const url = SITE() + path;
  return `<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1">
<title>${title}</title><meta name="description" content="${desc}"><link rel="canonical" href="${url}">
<meta property="og:type" content="website"><meta property="og:title" content="${title}"><meta property="og:description" content="${desc}"><meta property="og:url" content="${url}"><meta name="twitter:card" content="summary">
<link rel="icon" href="data:image/svg+xml,<svg xmlns=%22http://www.w3.org/2000/svg%22 viewBox=%220 0 100 100%22><text y=%22.9em%22 font-size=%2290%22>🛟</text></svg>">
${ld.map(o => `<script type="application/ld+json">${JSON.stringify(o)}</script>`).join('\n')}<style>${css}</style></head><body>
<header><div class="w"><a class="logo" href="/">Lead<span>Rescue</span> AI</a><nav><a href="/#pricing">Pricing</a><a href="/app/">Log in</a></nav></div></header>
<main>${body}</main>
<footer><div class="w"><p><a href="/">Home</a>${Object.entries(INDUSTRIES).map(([k, v]) => `<a href="/for/${k}">${v.name}</a>`).join('')}</p><p>© ${new Date().getFullYear()} LeadRescue AI</p></div></footer></body></html>`;
}

const calc = `<div class="calc" id="calc"><h2 style="margin-top:0">Free sales-leak calculator</h2><div class="r">
<label>Enquiries per month<input id="a" type="number" value="50"></label><label>% never followed up<input id="b" type="number" value="40"></label>
<label>Average sale ($)<input id="c" type="number" value="200"></label><label>Close rate (%)<input id="d" type="number" value="20"></label></div>
<p>Sales you may be losing: <span class="big" id="r"></span> per month</p></div>
<script>function f(){var v=function(i){return +document.getElementById(i).value||0};document.getElementById('r').textContent='$'+Math.round(v('a')*v('b')/100*v('c')*v('d')/100).toLocaleString()}document.querySelectorAll('#calc input').forEach(function(i){i.addEventListener('input',f)});f()</script>`;

const features = [['Lead recovery', 'See which prospects nobody followed up with.'], ['AI follow-ups', 'Personal email and WhatsApp drafts in seconds.'], ['Lead scoring', 'Focus on the prospects most likely to buy.'], ['Revenue tracker', 'Know exactly how much you recovered.']];

function home() {
  const body = `<div class="w"><section class="hero"><h1>Your business is losing customers. We’ll help you find them.</h1>
<p>LeadRescue AI shows which leads went cold and writes the follow-up for you. No integrations needed.</p><a class="btn" href="/app/">Start free, 10 leads</a></section>
<div class="g">${features.map(f => `<div class="c"><h3>${f[0]}</h3>${f[1]}</div>`).join('')}</div>
<h2>How it works</h2><ol><li>Add leads manually, import a CSV or paste a conversation.</li><li>See who has gone quiet and what each lead is worth.</li><li>Send the ready-written email or WhatsApp follow-up and track what you recover.</li></ol>
<h2>Built for</h2><p>${Object.entries(INDUSTRIES).map(([k, v]) => `<a href="/for/${k}">${v.name}</a>`).join(' · ')}</p>
${calc}
<h2 id="pricing">Simple pricing</h2><div class="g">${PLANS.map(p => `<div class="c"><h3>${p[0]}</h3><div class="p">$${p[1]}<small>/month</small></div>${p[2]}</div>`).join('')}</div>
<h2>Frequently asked questions</h2>${FAQ.map(([q, a]) => `<details><summary>${q}</summary><p>${a}</p></details>`).join('')}
<p style="text-align:center;margin-top:40px"><a class="btn" href="/app/">Rescue your first lead</a></p></div>`;
  return layout({
    title: 'LeadRescue AI: Recover Lost Leads and Follow Up Automatically',
    desc: 'Find leads that went cold, get AI-written email and WhatsApp follow-ups, and track the revenue you recover. Free for 10 leads.',
    path: '/', body,
    ld: [
      { '@context': 'https://schema.org', '@type': 'SoftwareApplication', name: 'LeadRescue AI', applicationCategory: 'BusinessApplication', operatingSystem: 'Web', offers: { '@type': 'Offer', price: '0', priceCurrency: 'USD' } },
      { '@context': 'https://schema.org', '@type': 'FAQPage', mainEntity: FAQ.map(([q, a]) => ({ '@type': 'Question', name: q, acceptedAnswer: { '@type': 'Answer', text: a } })) },
    ],
  });
}

function industry(slug) {
  const i = INDUSTRIES[slug];
  const body = `<div class="w"><section class="hero"><h1>${i.h1}</h1><p>${i.intro}</p><a class="btn" href="/app/">Start free, 10 leads</a></section>
<h2>Where ${i.name.toLowerCase()} lose sales</h2><div class="g">${i.pains.map(p => `<div class="c">${p}</div>`).join('')}</div>
<h2>How LeadRescue AI helps</h2><ul><li>Flags every lead that has gone quiet, with the value at risk</li><li>Writes a personal email or WhatsApp follow-up for each one</li><li>Reminds you when to follow up and tracks recovered revenue</li></ul>
${calc}<p style="text-align:center;margin-top:32px"><a class="btn" href="/app/">Create a free account</a></p></div>`;
  return layout({
    title: `Lead Follow-Up Software for ${i.name} | LeadRescue AI`,
    desc: `${i.intro.split('. ')[0]}. Track cold leads and send AI-written follow-ups. Free for 10 leads.`.replace(/"/g, ''),
    path: `/for/${slug}`, body,
  });
}

export function mountLanding(app) {
  app.get('/', (_, res) => res.type('html').send(home()));
  app.get('/for/:slug', (req, res, next) => (INDUSTRIES[req.params.slug] ? res.type('html').send(industry(req.params.slug)) : next()));
  app.get('/robots.txt', (_, res) => res.type('text').send(`User-agent: *\nAllow: /\nDisallow: /api/\nDisallow: /app/\n\nSitemap: ${SITE()}/sitemap.xml\n`));
  app.get('/sitemap.xml', (_, res) => {
    const urls = ['/', ...Object.keys(INDUSTRIES).map(k => `/for/${k}`)];
    res.type('xml').send(`<?xml version="1.0" encoding="UTF-8"?><urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9">${urls.map(u => `<url><loc>${SITE()}${u}</loc></url>`).join('')}</urlset>`);
  });
}
