// Server-rendered, crawlable marketing pages: /, /for/:industry, /sitemap.xml, /robots.txt
const SITE = () => (process.env.SITE_URL || process.env.APP_URL || 'https://leadrescue.nexusthecore.com' || 'http://localhost:4000').replace(/\/$/, '');

const INDUSTRIES = {
  'real-estate': {
    name: 'Real estate agencies',
    h1: 'Stop losing property enquiries to slow follow-up',
    intro: 'Buyers message several agents at once. Consistent follow-up—by email or WhatsApp—wins the viewing, listing, or closing.',
    pains: [
      'Portal and website enquiries that sit unanswered over the weekend',
      'Viewings that never get a clear next-step follow-up',
      'No visibility into commission stuck in silent leads',
    ],
  },
  ecommerce: {
    name: 'E-commerce stores',
    h1: 'Win back high-intent shoppers who asked questions and went quiet',
    intro: 'Bulk quotes, sizing/shipping questions, and custom orders carry strong buying intent. Timely follow-ups turn stalled chats into paid orders.',
    pains: [
      'Bulk and wholesale enquiries waiting days for a reply',
      'Shoppers who asked a question on WhatsApp or email and vanished',
      'No easy way to spot high-value inquiries going cold',
    ],
  },
  'marketing-agencies': {
    name: 'Digital marketing agencies',
    h1: 'Turn proposals that went quiet into signed retainers',
    intro: 'Agencies send plenty of proposals and lose retainers in the silence afterward. Track every prospect, schedule nudges, and manage client workspaces.',
    pains: [
      'Proposals sent followed by weeks of silence',
      'Discovery calls with no written next step',
      'Clients blaming lead quality when follow-up slips',
    ],
  },
  consultants: {
    name: 'Consultants',
    h1: 'Follow up consistently without becoming a full-time salesperson',
    intro: 'Solo consultants lose engagements between a strong intro call and a signed statement of work. Keep warm leads moving without manual spreadsheets.',
    pains: [
      'Good intro calls that never turn into proposals',
      'Warm referrals you meant to reply to last week',
      'Uneven revenue months from unfollowed pipeline',
    ],
  },
  'recruitment-agencies': {
    name: 'Recruitment agencies',
    h1: 'Keep every client and candidate conversation moving',
    intro: 'Placements depend on speed and timing. Missed follow-ups cost open roles and let candidates accept competing offers.',
    pains: [
      'Hiring manager briefs going cold before candidate shortlists go out',
      'Candidates left waiting without status updates',
      'Business-development leads forgotten between placements',
    ],
  },
  freelancers: {
    name: 'Freelancers',
    h1: 'Close more of the quotes you already spent hours writing',
    intro: 'Every estimate you send is revenue waiting on a decision. A calm, helpful follow-up a few days later often closes the project.',
    pains: [
      'Quotes sent with no follow-up after day two',
      'Past clients you never check in with for repeat work',
      'No clear log of who you contacted and when',
    ],
  },
  'software-companies': {
    name: 'Small software companies',
    h1: 'Follow up on demos and trials before prospects go cold',
    intro: 'Lean SaaS teams run demos and trials without enterprise CRM bloat. Catch every interested lead and send timely next steps.',
    pains: [
      'Demo requests dropping off after the initial call',
      'Trial signups who never get a helpful human check-in',
      'Founders tracking warm leads from memory or scattered notes',
    ],
  },
};

const FAQ = [
  [
    'What is LeadRescue AI?',
    'LeadRescue AI is a lead follow-up and recovery workspace. You add or import leads, see which ones are going cold and how much revenue is at risk, and send or schedule personalized email and WhatsApp follow-ups.',
  ],
  [
    'Do I need to connect a heavy CRM or inbox first?',
    'No. You can add leads manually, import a CSV, or paste conversation notes to get started in minutes without complex setup.',
  ],
  [
    'Is there a free plan?',
    'Yes. The free plan includes up to 10 leads with no credit card required. Paid plans start at $29 per month for 500 leads, with Pro and Agency plans for growing teams.',
  ],
  [
    'Can I send immediately or schedule follow-ups?',
    'Yes. You can review and edit AI-drafted email or WhatsApp messages to send right away, or schedule automatic delivery for a future time.',
  ],
];

const PLANS = [
  ['Free', 0, '10 leads · AI drafts & instant or manual sends'],
  ['Growth', 29, '500 leads · AI follow-up drafts · WhatsApp Web & email drafts'],
  ['Pro', 79, '2,500 leads · priority pipeline · scheduled email & WhatsApp follow-ups'],
  ['Agency', 199, 'Up to 10 client workspaces · team access · shared pipeline'],
];

const css = `*{box-sizing:border-box}body{margin:0;font:17px/1.6 system-ui,-apple-system,Segoe UI,Roboto,sans-serif;color:#14181f;background:#fff}
a{color:#0f766e}.w{max-width:980px;margin:0 auto;padding:0 20px}header{border-bottom:1px solid #e3e6ec}header .w{display:flex;justify-content:space-between;align-items:center;padding:14px 20px;gap:12px;flex-wrap:wrap}
.logo{font-weight:700;font-size:19px;text-decoration:none;color:#14181f}.logo span{color:#0f766e}nav a{margin-left:18px;text-decoration:none;color:#475467;font-size:15px}nav a:hover{color:#14181f}
.btn{display:inline-block;background:#0f766e;color:#fff;padding:12px 22px;border-radius:10px;text-decoration:none;font-weight:600}
.hero{text-align:center;padding:60px 0 36px}h1{font-size:clamp(30px,5vw,46px);line-height:1.15;margin:0 0 14px}.hero p{color:#475467;max-width:640px;margin:0 auto 22px;font-size:19px}
.sub-cta{display:block;margin-top:10px;font-size:14px;color:#667085}
h2{font-size:26px;margin:44px 0 12px}.g{display:grid;gap:16px;grid-template-columns:repeat(auto-fit,minmax(210px,1fr))}.c{border:1px solid #e3e6ec;border-radius:12px;padding:18px;background:#fff}.c h3{margin:0 0 6px;font-size:18px}
.sample{background:#f8fafc;border:1px solid #e3e6ec;border-radius:12px;padding:18px;color:#334155;font-size:15px}
.calc{background:#f7f8fa;border:1px solid #e3e6ec;border-radius:14px;padding:22px;margin-top:36px}.calc .r{display:flex;gap:12px;flex-wrap:wrap}.calc label{flex:1;min-width:140px;font-size:14px;color:#475467}.calc input{width:100%;padding:9px;border:1px solid #d0d5dd;border-radius:8px;font:inherit;background:#fff;margin-top:4px}
.big{font-size:34px;font-weight:700;color:#b42318}.p{font-size:30px;font-weight:700;margin:8px 0}.p small{font-size:14px;color:#667085;font-weight:400}
footer{border-top:1px solid #e3e6ec;margin-top:64px;padding:28px 0;color:#667085;font-size:15px}footer a{margin-right:14px}details{border-bottom:1px solid #e3e6ec;padding:12px 0}summary{font-weight:600;cursor:pointer}`;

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

const calc = `<div class="calc" id="calc"><h2 style="margin-top:0">Free quote-leak calculator</h2><div class="r">
<label>Enquiries / quotes per month<input id="a" type="number" value="50"></label><label>% never followed up<input id="b" type="number" value="40"></label>
<label>Average sale ($)<input id="c" type="number" value="250"></label><label>Close rate (%)<input id="d" type="number" value="20"></label></div>
<p>Estimated revenue leaking monthly: <span class="big" id="r"></span></p></div>
<script>function f(){var v=function(i){return +document.getElementById(i).value||0};document.getElementById('r').textContent='$'+Math.round(v('a')*v('b')/100*v('c')*v('d')/100).toLocaleString()}document.querySelectorAll('#calc input').forEach(function(i){i.addEventListener('input',f)});f()</script>`;

const sampleDraft = `<div class="sample"><strong>Sample follow-up draft:</strong> "Hi Alex — following up on the quote we sent earlier this week. Any questions on scope or timing before you decide? Happy to adjust options if anything changed."</div>`;

const features = [
  ['At-risk revenue tracker', 'Spot silent leads and see the exact dollar value sitting unanswered.'],
  ['AI email & WhatsApp drafts', 'Generate personalized follow-ups in seconds and send or schedule them.'],
  ['Priority lead scoring', 'Focus first on leads that are stale and worth the most.'],
  ['Recovered deal log', 'Track every dollar won back after a follow-up.'],
];

function home() {
  const body = `<div class="w"><section class="hero"><h1>Stop letting quoted leads go cold. Recover lost revenue on autopilot.</h1>
<p>Import unanswered leads in 60 seconds, see revenue at risk, and send or schedule personalized email and WhatsApp follow-ups.</p>
<a class="btn" href="/app/">Start Free — Import 10 Leads</a>
<span class="sub-cta">Free for up to 10 leads · No credit card required</span></section>
<div class="g">${features.map(f => `<div class="c"><h3>${f[0]}</h3>${f[1]}</div>`).join('')}</div>
<h2>How it works</h2><ol><li>Add leads manually, import a CSV, or paste conversation notes.</li><li>See which prospects went quiet and how much pipeline is at risk.</li><li>Send or schedule email and WhatsApp follow-ups and track recovered revenue.</li></ol>
${sampleDraft}
<h2>Built for</h2><p>${Object.entries(INDUSTRIES).map(([k, v]) => `<a href="/for/${k}">${v.name}</a>`).join(' · ')}</p>
${calc}
<h2 id="pricing">Simple pricing</h2><div class="g">${PLANS.map(p => `<div class="c"><h3>${p[0]}</h3><div class="p">$${p[1]}<small>/month</small></div>${p[2]}</div>`).join('')}</div>
<h2>Frequently asked questions</h2>${FAQ.map(([q, a]) => `<details><summary>${q}</summary><p>${a}</p></details>`).join('')}
<p style="text-align:center;margin-top:40px"><a class="btn" href="/app/">See Your At-Risk Leads Free</a></p></div>`;
  return layout({
    title: 'LeadRescue AI: Recover Lost Leads & Follow Up Automatically',
    desc: 'Import silent leads, see revenue at risk, and send or schedule AI-written email and WhatsApp follow-ups. Free for 10 leads.',
    path: '/', body,
    ld: [
      { '@context': 'https://schema.org', '@type': 'SoftwareApplication', name: 'LeadRescue AI', applicationCategory: 'BusinessApplication', operatingSystem: 'Web', offers: { '@type': 'Offer', price: '0', priceCurrency: 'USD' } },
      { '@context': 'https://schema.org', '@type': 'FAQPage', mainEntity: FAQ.map(([q, a]) => ({ '@type': 'Question', name: q, acceptedAnswer: { '@type': 'Answer', text: a } })) },
    ],
  });
}

function industry(slug) {
  const i = INDUSTRIES[slug];
  const body = `<div class="w"><section class="hero"><h1>${i.h1}</h1><p>${i.intro}</p>
<a class="btn" href="/app/">Start Free — Import 10 Leads</a>
<span class="sub-cta">Free for up to 10 leads · No credit card required</span></section>
<h2>Where ${i.name.toLowerCase()} lose sales</h2><div class="g">${i.pains.map(p => `<div class="c">${p}</div>`).join('')}</div>
<h2>How LeadRescue AI helps</h2><ul><li>Flags every silent lead along with its dollar value at risk</li><li>Drafts email and WhatsApp follow-ups you can send now or schedule</li><li>Tracks follow-up reminders and recovered revenue</li></ul>
${sampleDraft}${calc}
<p style="text-align:center;margin-top:32px"><a class="btn" href="/app/">Create a Free Account</a></p></div>`;
  return layout({
    title: `Lead Follow-Up Software for ${i.name} | LeadRescue AI`,
    desc: `${i.intro.split('. ')[0]}. Track cold leads and send or schedule AI follow-ups. Free for 10 leads.`.replace(/"/g, ''),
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