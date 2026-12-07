export const PLAN_LIMITS = { free: 10, starter: 100, growth: 500, pro: 2500, business: 2500, agency: 2500 };
export const STATUSES = ['new', 'contacted', 'quote sent', 'won', 'lost'];
export const daysSince = d => Math.max(0, Math.floor((Date.now() - new Date(d)) / 864e5));
export const isOpen = l => l.status !== 'won' && l.status !== 'lost';
export const isStale = l => isOpen(l) && daysSince(l.last_contact) >= 3;

export function score(l) {
  let s = 30;
  const v = Number(l.value) || 0;
  s += v >= 1000 ? 25 : v >= 300 ? 15 : v > 0 ? 5 : 0;
  s += l.status === 'quote sent' ? 20 : l.status === 'contacted' ? 10 : 0;
  const d = daysSince(l.last_contact);
  s += d <= 3 ? 15 : d > 14 ? -10 : 0;
  s += (l.notes || '').length > 30 ? 10 : 0;
  return Math.max(0, Math.min(100, s));
}

export const decorate = l => ({ ...l, score: score(l), stale: isStale(l), days_silent: daysSince(l.last_contact) });

export function templateMessage(l, biz, channel) {
  const first = (l.name || 'there').split(' ')[0];
  const quote = l.status === 'quote sent';
  const d = daysSince(l.last_contact);
  const ref = l.notes ? ` about ${l.notes.slice(0, 60).replace(/\s+\S*$/, '')}` : '';
  if (channel === 'whatsapp') {
    return quote
      ? `Hi ${first}! It's ${biz}. Just checking you got the quote we sent ${d} days ago. Happy to adjust anything or answer questions. Shall we get you started this week?`
      : `Hi ${first}, it's ${biz} 👋 I'm following up on your enquiry${ref}. Is it still something you're looking for? I can help today.`;
  }
  return quote
    ? `Subject: Your quote from ${biz}\n\nHi ${first},\n\nI wanted to follow up on the quote we sent ${d} days ago. If anything needs changing (scope, timing or price), tell me and I'll update it quickly.\n\nWould you like to go ahead? I can lock in a start date this week.\n\nBest regards,\n${biz}`
    : `Subject: Following up on your enquiry\n\nHi ${first},\n\nThanks for getting in touch${ref}. I realise I haven't followed up properly, and I'd like to fix that. Are you still interested? A short reply is all I need to get things moving.\n\nBest regards,\n${biz}`;
}

// Uses any OpenAI-compatible API if AI_API_KEY is set; otherwise (or on error) falls back to templates.
export async function aiMessage(l, biz, channel, tone = 'Friendly, professional and concise') {
  const { AI_API_KEY, AI_API_URL, AI_MODEL } = process.env;
  if (!AI_API_KEY) return { text: templateMessage(l, biz, channel), source: 'template' };
  try {
    const prompt = `Write a short ${channel === 'whatsapp' ? 'WhatsApp message' : 'sales email (include a Subject line)'} from "${biz}" following up with a prospect. Brand voice: ${String(tone || 'Friendly and professional').slice(0,300)}.
Prospect: ${l.name}. Status: ${l.status}. Days since last contact: ${daysSince(l.last_contact)}. Potential value: $${l.value}. Context/notes: ${l.notes || 'none'}.
End with one clear, easy next step. Output only the message.`;
    const r = await fetch(AI_API_URL || 'https://api.openai.com/v1/chat/completions', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${AI_API_KEY}` },
      body: JSON.stringify({ model: AI_MODEL || 'gpt-4o-mini', messages: [{ role: 'user', content: prompt }], max_tokens: 300 }),
    });
    if (!r.ok) throw new Error(`AI ${r.status}`);
    const data = await r.json();
    const text = data.choices?.[0]?.message?.content?.trim();
    if (!text) throw new Error('empty');
    return { text, source: 'ai' };
  } catch (e) {
    console.warn('AI fallback:', e.message);
    return { text: templateMessage(l, biz, channel), source: 'template' };
  }
}
