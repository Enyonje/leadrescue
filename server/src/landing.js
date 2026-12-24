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
  ['What is LeadRescue AI?', 'LeadRescue AI is a WhatsApp + email revenue-recovery engine. It captures leads from missed calls, web forms, WhatsApp, email, Meta lead ads and Shopify checkouts, drafts a context-aware reply in seconds, and tracks the exact revenue each rescued conversation brings back.'],
  ['Will it message my customers without asking me?', 'Only if you turn it on. By default nothing goes out until you approve it with one tap. With confidence-based auto-send enabled, routine low-value replies (a missed-call check-in, a booking link) send immediately, while high-ticket, sensitive or low-confidence drafts wait for your approval. You set the thresholds and a daily cap.'],
  ['How fast is the first reply?', 'Missed calls, form submissions and inbound WhatsApp messages create a draft the moment they arrive, and with auto-send on they can be answered in well under a minute. Response time is measured and shown on your dashboard.'],
  ['Do I need to connect a heavy CRM or inbox first?', 'No. Start by forwarding or BCC-ing email, pasting a webhook URL into your website form or phone system, or importing a CSV. HubSpot, Pipedrive, Shopify, Meta Lead Ads and the WhatsApp Cloud API connect with a token and no code.'],
  ['How do you prove ROI?', 'A win only counts as recovered revenue if it happens after a message LeadRescue helped send. The dashboard shows recovered revenue, revenue still in play, response time before and after, and which channel leaks the most warm deals.'],
  ['Is this the same as other products called Lead Rescue?', 'No. Several unrelated tools share the name, for example for HVAC contractors or car dealerships. LeadRescue AI by Nexus Core is built specifically for WhatsApp-first and email revenue recovery for service businesses, agencies and online shops.'],
  ['Is there a free plan, and a no-subscription option?', 'Yes to both. Free includes 10 leads. Pay-as-you-recover has no monthly fee: start with 10 free credits and buy packs only when you need them, with one credit per message sent. Paid plans start at $9 per month.'],
];

const PLANS = [
  ['Free', 0, '10 leads · AI drafts & 1-tap approval'],
  ['Pay-as-you-recover', 0, 'No monthly fee · 10 free credits · 1 credit per message sent · packs from $9'],
  ['Starter', 9, '100 leads · every feature included'],
  ['Growth', 19, '500 leads · every feature included'],
  ['Business', 49, '2,500 leads · client workspaces'],
  ['Agency', 99, '2,500 leads · up to 10 client workspaces · team access'],
];

const USE_CASES = {
  'whatsapp-lead-recovery': { h1: 'WhatsApp lead recovery: reply to every enquiry before a competitor does', intro: 'Most CRMs treat WhatsApp as an afterthought. LeadRescue AI is built WhatsApp-first: inbound messages create leads automatically, replies are drafted with the last messages as context, and every recovered deal is tracked.', points: ['Inbound WhatsApp Cloud API messages become leads with no copy-paste', 'Free-form replies inside the 24-hour window, approved templates outside it', 'A customer reply instantly stops follow-ups so you never double-message'] },
  'missed-call-text-back': { h1: 'Missed-call text-back: check in within 60 seconds', intro: 'When a call goes unanswered, the caller is already dialling your competitor. Point your phone system at LeadRescue and a WhatsApp check-in is drafted (or sent, if you allow it) the moment the call is missed.', points: ['Works with Twilio-style status callbacks and any system that can call a webhook', 'Callers become leads with the call time recorded', 'Speed-to-lead is measured so you can see the improvement'] },
  'abandoned-checkout-recovery': { h1: 'Abandoned checkout recovery over email and WhatsApp', intro: 'Connect Shopify and every abandoned checkout becomes a lead with the exact items and total. LeadRescue waits so it never interrupts a live checkout, then drafts a reminder that mentions what was left behind.', points: ['Signed Shopify webhooks, no app install needed', 'A completed order closes the loop and counts as recovered revenue', 'Auto-send only when confidence is high, otherwise one-tap approval'] },
};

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
<footer><div class="w"><p><a href="/">Home</a>${Object.entries(INDUSTRIES).map(([k, v]) => `<a href="/for/${k}">${v.name}</a>`).join('')}${Object.entries(COMPETITORS).map(([k, v]) => `<a href="/vs/${k}">vs ${v.name}</a>`).join('')}<a href="/tools/lost-revenue-calculator">Revenue calculator</a><a href="/tools/speed-to-lead-grader">Speed grader</a></p><p>© ${new Date().getFullYear()} LeadRescue AI</p></div></footer><script>try{var r=new URLSearchParams(location.search).get('ref');if(r)document.querySelectorAll('a[href^="/app"],a[href^="/demo"]').forEach(function(a){var u=new URL(a.getAttribute('href'),location.origin);u.searchParams.set('ref',r);a.setAttribute('href',u.pathname+u.search+u.hash)})}catch(e){}</script></body></html>`;
}

const calc = `<div class="calc" id="calc"><h2 style="margin-top:0">Free quote-leak calculator</h2><div class="r">
<label>Enquiries / quotes per month<input id="a" type="number" value="50"></label><label>% never followed up<input id="b" type="number" value="40"></label>
<label>Average sale ($)<input id="c" type="number" value="250"></label><label>Close rate (%)<input id="d" type="number" value="20"></label></div>
<p>Estimated revenue leaking monthly: <span class="big" id="r"></span></p></div>
<script>function f(){var v=function(i){return +document.getElementById(i).value||0};document.getElementById('r').textContent='$'+Math.round(v('a')*v('b')/100*v('c')*v('d')/100).toLocaleString()}document.querySelectorAll('#calc input').forEach(function(i){i.addEventListener('input',f)});f()</script>`;

const sampleDraft = `<div class="sample"><strong>Sample follow-up draft:</strong> "Hi Alex — following up on the quote we sent earlier this week. Any questions on scope or timing before you decide? Happy to adjust options if anything changed."</div>`;

const features = [
  ['Tiered autonomy', 'Auto-send routine, low-risk replies. Pause high-ticket or sensitive leads in a one-tap approval queue.'],
  ['Speed-to-lead triggers', 'Missed calls, web forms, WhatsApp and email enquiries get a context-aware reply in seconds.'],
  ['Zero-friction capture', 'WhatsApp Cloud API, email forwarding, Meta Lead Ads, Shopify, HubSpot and Pipedrive. No copy-paste.'],
  ['Daily win digest', 'One email each morning: messages sent, replies, calls booked, revenue recovered and drafts waiting for you.'],
  ['Channel fallback', 'No reply to the email in a couple of minutes? A WhatsApp follow-up is drafted for the same lead.'],
  ['Recovered revenue counter', 'Every win after a rescue message is attributed, so you can see what LeadRescue paid back.'],
];

function home() {
  const body = `<div class="w"><section class="hero"><h1>Recover the revenue hiding in unanswered WhatsApp and email leads</h1>
<p>LeadRescue AI answers missed calls, forms and enquiries in seconds, rescues quotes that went quiet, and shows the exact revenue it brought back.</p>
<form action="/demo" method="get" style="display:flex;gap:8px;max-width:560px;margin:0 auto 14px;flex-wrap:wrap"><input name="url" placeholder="yourbusiness.com" aria-label="Your website" style="flex:1;min-width:200px;padding:12px;border:1px solid #d0d5dd;border-radius:10px;font:inherit"><button class="btn" style="border:0;cursor:pointer;font:inherit;font-weight:600">Test it on my business</button></form> <a class="btn" style="background:#fff;color:#0f766e;border:1px solid #0f766e" href="/app/">Start free</a>
<span class="sub-cta">Free for 10 leads · Or pay-as-you-recover with no monthly fee · Nothing sends without your say-so unless you switch auto-send on</span></section>
<div class="g">${features.map(f => `<div class="c"><h3>${f[0]}</h3>${f[1]}</div>`).join('')}</div>
<h2>How it works</h2><ol><li><b>Capture.</b> Missed calls, web forms, WhatsApp, email, Meta lead ads and Shopify checkouts flow in on their own.</li><li><b>Reply in seconds.</b> The AI drafts a message using the last messages, deal stage or cart contents. Routine ones can send themselves, big ones wait for one tap.</li><li><b>Prove it.</b> Replies, bookings and wins after a rescue are attributed to dollars (or shillings) on your dashboard.</li></ol>
${sampleDraft}
<h2>Built for WhatsApp-first markets</h2><p>East Africa, the Middle East, Latin America, Europe and global e-commerce and agencies, where customers message on WhatsApp and a late reply loses the sale. Most US-centric CRMs bolt WhatsApp on as an afterthought; here it is the primary channel, alongside email.</p>
<p>${Object.entries(USE_CASES).map(([k]) => `<a href="/use/${k}">${k.replace(/-/g, ' ')}</a>`).join(' · ')}</p>
<h2>Built for</h2><p>${Object.entries(INDUSTRIES).map(([k, v]) => `<a href="/for/${k}">${v.name}</a>`).join(' · ')}</p>
${calc}
<h2 id="pricing">Simple, low-risk pricing</h2><div class="g">${PLANS.map(p => `<div class="c"><h3>${p[0]}</h3><div class="p">${p[1] ? '$' + p[1] + '<small>/month</small>' : '$0<small>/month</small>'}</div>${p[2]}</div>`).join('')}</div>
<h2>Frequently asked questions</h2>${FAQ.map(([q, a]) => `<details><summary>${q}</summary><p>${a}</p></details>`).join('')}
<p style="text-align:center;margin-top:40px"><a class="btn" href="/demo">Try the live demo</a></p></div>`;
  return layout({
    title: 'LeadRescue AI: WhatsApp + Email Revenue Recovery for Missed Leads',
    desc: 'Answer missed calls, forms and WhatsApp enquiries in seconds, rescue quotes that went quiet, and see the exact revenue recovered. Try the live demo free.',
    path: '/', body,
    ld: [
      { '@context': 'https://schema.org', '@type': 'SoftwareApplication', name: 'LeadRescue AI', applicationCategory: 'BusinessApplication', operatingSystem: 'Web', description: 'WhatsApp and email lead recovery with speed-to-lead automation and revenue attribution.', offers: { '@type': 'Offer', price: '0', priceCurrency: 'USD' } },
      { '@context': 'https://schema.org', '@type': 'FAQPage', mainEntity: FAQ.map(([q, a]) => ({ '@type': 'Question', name: q, acceptedAnswer: { '@type': 'Answer', text: a } })) },
    ],
  });
}

function useCase(slug) {
  const u = USE_CASES[slug];
  const body = `<div class="w"><section class="hero"><h1>${u.h1}</h1><p>${u.intro}</p><a class="btn" href="/demo">Try the live demo</a></section>
<div class="g">${u.points.map(p => `<div class="c">${p}</div>`).join('')}</div>${sampleDraft}
<p style="text-align:center;margin-top:32px"><a class="btn" href="/app/">Start free</a></p></div>`;
  return layout({ title: `${u.h1.split(':')[0]} | LeadRescue AI`, desc: u.intro.slice(0, 155).replace(/"/g, ''), path: `/use/${slug}`, body });
}

// Interactive sandbox: five realistic overdue leads, in-browser drafting and approval. Nothing is sent; no AI call is made (so it cannot be abused).
function demo() {
  const leads = [
    { n: 'Alex Morgan', c: 'alex@example.com', ch: 'email', v: 1250, s: 'Quote sent', d: 9, note: 'Asked for a revised proposal on the office fit-out. Wants delivery before month end.', conf: 62, why: 'High-ticket lead and an active quote: a person should look at this one.' },
    { n: 'Grace Wanjiku', c: '+254 712 345 678', ch: 'whatsapp', v: 850, s: 'Contacted', d: 4, note: 'Asked about the premium package and payment options.', conf: 71, why: 'Mentions payment options. Approval recommended.' },
    { n: 'Daniel Kim', c: 'daniel@example.com', ch: 'email', v: 2400, s: 'New', d: 5, note: 'Referred by a customer. Wants pricing and an implementation timeline.', conf: 58, why: 'High-ticket lead above the auto-send limit.' },
    { n: 'Amina Hassan', c: '+971 50 123 4567', ch: 'whatsapp', v: 320, s: 'Contacted', d: 3, note: 'Asked if the Thursday slot for a site visit was still open.', conf: 93, why: 'Routine, low-value, booking-link reply.' },
    { n: 'Carlos Mendes', c: 'carlos@example.com', ch: 'email', v: 180, s: 'New', d: 6, note: 'Wanted delivery time to Nairobi for a bulk order.', conf: 91, why: 'Routine low-value question.' },
  ];
  const body = `<div class="w"><section class="hero" style="padding-bottom:12px"><h1>Live demo: rescue five overdue leads</h1>
<p>Draft, approve and "send" below. It is a sandbox: nothing is actually sent and no account is needed.</p></section>
<div class="dm-top"><div><small>Sandbox revenue recovered</small><div class="dm-big" id="rec">$0</div></div><div><small>At risk right now</small><div class="dm-big" style="color:#b42318" id="risk">$0</div></div>
<label class="dm-auto"><input type="checkbox" id="auto"> Auto-send leads with confidence ≥ 85 and value ≤ $500</label></div>
<div id="list"></div>
<p style="text-align:center;margin-top:32px"><a class="btn" href="/app/">Like it? Start free and connect your real leads</a><span class="sub-cta">WhatsApp, email, missed calls, forms, Shopify, Meta Lead Ads and CRMs connect in minutes.</span></p></div>
<style>.dm-top{display:flex;gap:24px;align-items:flex-end;flex-wrap:wrap;background:#f7f8fa;border:1px solid #e3e6ec;border-radius:14px;padding:16px 20px;margin-bottom:16px}.dm-big{font-size:32px;font-weight:700;color:#0f766e}.dm-auto{font-size:14px;color:#475467;margin-left:auto}
.dm-card{border:1px solid #e3e6ec;border-radius:12px;padding:16px;margin-bottom:12px}.dm-h{display:flex;justify-content:space-between;gap:10px;flex-wrap:wrap;align-items:center}.dm-chip{font-size:12px;border-radius:99px;padding:2px 10px;background:#eef2f6;color:#475467;margin-right:6px}
.dm-ok{background:#dcfae6;color:#067647}.dm-warn{background:#fef0c7;color:#93370d}.dm-card textarea{width:100%;min-height:110px;margin-top:10px;font:15px/1.5 inherit;border:1px solid #d0d5dd;border-radius:8px;padding:10px}
.dm-card button{font:inherit;font-weight:600;border-radius:8px;padding:8px 14px;border:1px solid #0f766e;background:#fff;color:#0f766e;cursor:pointer;margin:8px 8px 0 0}.dm-card button.p{background:#0f766e;color:#fff}.dm-note{font-size:14px;color:#475467;margin-top:8px}</style>
<script>(function(){
var L=${JSON.stringify(leads)};var rec=0,state={};var BIZ='Acme',HOST='acme.example';try{var q=new URLSearchParams(location.search).get('url')||'';if(q){var uu=new URL(/^https?:/.test(q)?q:'https://'+q);HOST=uu.hostname.replace(/^www\\./,'');BIZ=HOST.split('.')[0];BIZ=BIZ.charAt(0).toUpperCase()+BIZ.slice(1)}}catch(e){}
var fmt=function(n){return '$'+Math.round(n).toLocaleString()};
function draft(l){return draft0(l).replace(/Acme/g,BIZ).replace('acme.example',HOST)}
function draft0(l){var f=l.n.split(' ')[0];
 if(l.ch==='whatsapp')return 'Hi '+f+', it\\'s Acme. '+(l.n==='Amina Hassan'?'Yes, Thursday is still open for the site visit. Want me to lock in 10am? You can pick a time here: acme.example/book':'Following up on your question about the '+(l.v>500?'premium package. Happy to walk you through payment options. Would a quick call today suit you?':'order.'));
 if(l.n==='Alex Morgan')return 'Subject: Your revised proposal\\n\\nHi Alex,\\n\\nFollowing up on the revised fit-out proposal. If anything about scope or timing needs changing to deliver before month end, tell me and I will update it today.\\n\\nWould you like to go ahead?\\n\\nBest regards,\\nAcme';
 if(l.n==='Daniel Kim')return 'Subject: Pricing and timeline\\n\\nHi Daniel,\\n\\nThanks for the referral. I have your pricing and an implementation timeline ready. Can I send them over, or would a 15-minute call be easier?\\n\\nBest regards,\\nAcme';
 return 'Subject: Delivery to Nairobi\\n\\nHi '+f+',\\n\\nFollowing up on your bulk order question. Delivery to Nairobi is quick once confirmed. Want me to send the exact timing?\\n\\nBest regards,\\nAcme';}
function risk(){var t=0;L.forEach(function(l,i){if(!state[i]||state[i].st<2)t+=l.v});document.getElementById('risk').textContent=fmt(t)}
function send(i,auto){var s=state[i];if(s.st>=1)return;s.st=1;s.t=(auto?1.8:3+Math.random()*6).toFixed(1);render();
 setTimeout(function(){s.st=1.5;render()},900)}
function win(i){var s=state[i];if(s.st>=2)return;s.st=2;rec+=L[i].v;document.getElementById('rec').textContent=fmt(rec);risk();render()}
function render(){var h='';L.forEach(function(l,i){var s=state[i]||(state[i]={st:0,txt:''});var autoOk=l.conf>=85&&l.v<=500;
 h+='<div class="dm-card"><div class="dm-h"><div><b>'+l.n+'</b> <span class="dm-chip">'+l.ch+'</span><span class="dm-chip">'+l.s+' · silent '+l.d+'d</span><span class="dm-chip">'+fmt(l.v)+'</span></div>'+
 (s.txt?'<span class="dm-chip '+(autoOk?'dm-ok':'dm-warn')+'">Confidence '+l.conf+'</span>':'')+'</div><div class="dm-note">'+l.note+'</div>';
 if(s.st===0){ if(!s.txt)h+='<button class="p" data-a="d" data-i="'+i+'">Draft with AI</button>';
  else h+='<textarea data-i="'+i+'">'+s.txt+'</textarea><div class="dm-note">'+(autoOk?'Routine and low-value: eligible to auto-send.':'Needs approval: '+l.why)+'</div><button class="p" data-a="s" data-i="'+i+'">Approve &amp; send</button>';}
 else if(s.st<2){h+='<div class="dm-note">Sent in '+s.t+'s (simulated).</div>'+(s.st===1.5?'<div class="dm-note">Simulated reply: "Yes please, let\\'s do it."</div><button class="p" data-a="w" data-i="'+i+'">Mark as won (+'+fmt(l.v)+')</button>':'');}
 else h+='<div class="dm-note" style="color:#067647"><b>Won.</b> '+fmt(l.v)+' recovered after the rescue message.</div>';
 h+='</div>'});document.getElementById('list').innerHTML=h;risk()}
document.getElementById('list').addEventListener('click',function(e){var b=e.target.closest('button');if(!b)return;var i=+b.dataset.i,s=state[i];
 if(b.dataset.a==='d'){s.txt=draft(L[i]);render();if(document.getElementById('auto').checked&&L[i].conf>=85&&L[i].v<=500)send(i,true)}
 if(b.dataset.a==='s'){var t=document.querySelector('textarea[data-i="'+i+'"]');if(t)s.txt=t.value;send(i)}
 if(b.dataset.a==='w')win(i)});
document.getElementById('auto').addEventListener('change',function(){if(this.checked)L.forEach(function(l,i){var s=state[i];if(s&&s.txt&&s.st===0&&l.conf>=85&&l.v<=500)send(i,true)})});
render()})()</script>`;
  return layout({ title: 'Live Demo: Rescue 5 Overdue Leads | LeadRescue AI', desc: 'Try LeadRescue AI with five realistic overdue leads: AI drafting, one-tap approval and confidence-based auto-send. No signup.', path: '/demo', body });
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

const COMPETITORS = {
  podium: { name: 'Podium', built: 'a messaging and reviews suite for local businesses', pricing: 'Check their site for current pricing; sales-led onboarding is common in this category.' },
  'chili-piper': { name: 'Chili Piper', built: 'inbound lead routing and meeting booking for sales teams', pricing: 'Check their site for current pricing; demo-led buying is common in this category.' },
  intercom: { name: 'Intercom', built: 'a customer messaging platform for support and engagement', pricing: 'Check their site for current pricing; usage-based add-ons are common in this category.' },
};
INDUSTRIES.shopify = { name: 'Shopify stores', h1: 'Recover abandoned checkouts and pre-sale questions on WhatsApp and email', intro: 'Connect Shopify with a signed webhook. Abandoned checkouts become leads with the exact cart, and a paid order closes the loop as recovered revenue.', pains: ['Abandoned checkouts nobody follows up on', 'Sizing and shipping questions that go unanswered overnight', 'No proof of which reminders actually brought a sale back'] };
INDUSTRIES['dental-clinics'] = { name: 'Dental clinics', h1: 'Answer missed calls and booking enquiries before the patient calls the next clinic', intro: 'Patients who reach voicemail often try another clinic. A fast check-in with a booking link keeps the appointment with you.', pains: ['Missed calls during procedures and lunch breaks', 'Enquiries sent after hours that wait until morning', 'Quotes for treatment plans that go quiet'] };

function vs(slug) {
  const c = COMPETITORS[slug];
  const rows = [
    ['Try before you commit', 'Live sandbox with no signup, plus 10 free leads', 'Check ' + c.name + "'s current trial or demo process"],
    ['Primary channels', 'WhatsApp and email, plus missed-call, form, Shopify and Meta Lead Ads triggers', 'Check ' + c.name + "'s supported channels"],
    ['Who approves messages', 'You, by one tap, or automatic above a confidence score you set', 'Varies by plan and product'],
    ['Revenue proof', 'Wins count only after a LeadRescue-assisted message', 'Check ' + c.name + "'s reporting"],
    ['Pricing model', 'Free tier, pay-as-you-recover credits, or monthly plans', c.pricing],
  ];
  const body = '<div class="w"><section class="hero"><h1>LeadRescue AI vs ' + c.name + ': recover leads without a long setup</h1><p>' + c.name + ' is ' + c.built + '. LeadRescue AI does one job: reply to missed and quiet leads fast and prove the revenue it recovers.</p><a class="btn" href="/demo">Try the live demo</a></section>' +
    '<div style="overflow-x:auto"><table class="cmp"><tr><th></th><th>LeadRescue AI</th><th>' + c.name + '</th></tr>' + rows.map(r => '<tr><td><b>' + r[0] + '</b></td><td>' + r[1] + '</td><td>' + r[2] + '</td></tr>').join('') + '</table></div>' +
    '<p class="sub-cta">Competitor details change often. Verify them on ' + c.name + "'s own website before you decide.</p>" +
    '<p style="text-align:center;margin-top:32px"><a class="btn" href="/app/">Start free</a></p></div><style>.cmp{width:100%;border-collapse:collapse;margin-top:8px}.cmp th,.cmp td{border:1px solid #e3e6ec;padding:10px;text-align:left;font-size:15px;vertical-align:top}.cmp th{background:#f7f8fa}</style>';
  return layout({ title: 'LeadRescue AI vs ' + c.name + ' | Lead Follow-Up Comparison', desc: 'Compare LeadRescue AI with ' + c.name + ' on setup, channels, approvals and revenue proof.', path: '/vs/' + slug, body });
}

const TOOLS = {
  'lost-revenue-calculator': { h1: 'Lost revenue calculator: what slow replies cost you each month', intro: 'Enter your lead volume, deal value and how often leads get no reply. Everything runs in your browser.', script: 'function f(){var v=function(i){return +document.getElementById(i).value||0};var m=v("a")*v("b")/100*v("c")*v("d")/100;document.getElementById("o").textContent="$"+Math.round(m).toLocaleString()+" per month, $"+Math.round(m*12).toLocaleString()+" per year"}' },
  'speed-to-lead-grader': { h1: 'Speed-to-lead grader: how fast do you reply to new leads?', intro: 'Enter your typical first-reply time. You get a grade based on the general finding that conversion falls sharply as response time grows. This is a rough guide, not a measurement of your site.', script: 'function f(){var m=(+document.getElementById("a").value||0)*(document.getElementById("u").value==="h"?60:1);var g=m<=5?"A: excellent":m<=30?"B: good":m<=120?"C: leaking leads":m<=1440?"D: most warm leads cool off":"F: leads are going elsewhere";document.getElementById("o").textContent=g}' },
};
function tool(slug) {
  const t = TOOLS[slug];
  const inputs = slug === 'speed-to-lead-grader'
    ? '<label>Typical first reply time<input id="a" type="number" value="4"></label><label>Unit<select id="u" style="width:100%;padding:9px;margin-top:4px"><option value="h">hours</option><option value="m">minutes</option></select></label>'
    : '<label>Leads per month<input id="a" type="number" value="80"></label><label>% getting no timely reply<input id="b" type="number" value="35"></label><label>Average deal value ($)<input id="c" type="number" value="300"></label><label>Close rate on replied leads (%)<input id="d" type="number" value="20"></label>';
  const body = '<div class="w"><section class="hero"><h1>' + t.h1 + '</h1><p>' + t.intro + '</p></section><div class="calc" id="calc"><div class="r">' + inputs + '</div><p>Result: <span class="big" id="o"></span></p><a class="btn" href="/demo">See how LeadRescue AI closes the gap</a></div></div><script>' + t.script + ';document.querySelectorAll("#calc input,#calc select").forEach(function(i){i.addEventListener("input",f)});f()</script>';
  return layout({ title: t.h1.split(':')[0] + ' | LeadRescue AI', desc: t.intro.slice(0, 155), path: '/tools/' + slug, body });
}

export function mountLanding(app) {
  app.get("/vs/:slug", (req, res, next) => (COMPETITORS[req.params.slug] ? res.type("html").send(vs(req.params.slug)) : next()));
  app.get("/tools/:slug", (req, res, next) => (TOOLS[req.params.slug] ? res.type("html").send(tool(req.params.slug)) : next()));
  app.get('/', (_, res) => res.type('html').send(home()));
  app.get('/demo', (_, res) => res.type('html').send(demo()));
  app.get('/use/:slug', (req, res, next) => (USE_CASES[req.params.slug] ? res.type('html').send(useCase(req.params.slug)) : next()));
  app.get('/for/:slug', (req, res, next) => (INDUSTRIES[req.params.slug] ? res.type('html').send(industry(req.params.slug)) : next()));
  app.get('/robots.txt', (_, res) => res.type('text').send(`User-agent: *\nAllow: /\nDisallow: /api/\nDisallow: /app/\n\nSitemap: ${SITE()}/sitemap.xml\n`));
  app.get('/sitemap.xml', (_, res) => {
    const urls = ['/', '/demo', ...Object.keys(COMPETITORS).map(k => `/vs/${k}`), ...Object.keys(TOOLS).map(k => `/tools/${k}`), ...Object.keys(USE_CASES).map(k => `/use/${k}`), ...Object.keys(INDUSTRIES).map(k => `/for/${k}`)];
    res.type('xml').send(`<?xml version="1.0" encoding="UTF-8"?><urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9">${urls.map(u => `<url><loc>${SITE()}${u}</loc></url>`).join('')}</urlset>`);
  });
}