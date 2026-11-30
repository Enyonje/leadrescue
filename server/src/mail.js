// Resend transactional email transport. A missing key is a hard error for sends (never fake success).
export async function sendMail(to, subject, html, text) {
  const key = process.env.RESEND_API_KEY;
  if (!key) throw new Error('Email sending is not configured. Add RESEND_API_KEY and verify MAIL_FROM.');
  const r = await fetch('https://api.resend.com/emails', {
    method: 'POST', headers: { Authorization: `Bearer ${key}`, 'Content-Type': 'application/json' },
    body: JSON.stringify({ from: process.env.MAIL_FROM || 'LeadRescue <onboarding@resend.dev>', to: [to], subject, html, text }),
  });
  const data = await r.json().catch(() => ({}));
  if (!r.ok) throw new Error(`Resend ${r.status}: ${data.message || JSON.stringify(data)}`);
  return { id: data.id, provider: 'resend' };
}

export async function sendWhatsApp(to, body) {
  const token = process.env.WHATSAPP_ACCESS_TOKEN;
  const phoneId = process.env.WHATSAPP_PHONE_NUMBER_ID;
  const version = process.env.WHATSAPP_GRAPH_VERSION || 'v27.0';
  if (!token || !phoneId) throw new Error('WhatsApp sending is not configured. Add WHATSAPP_ACCESS_TOKEN and WHATSAPP_PHONE_NUMBER_ID.');
  const phone = String(to || '').replace(/\D/g, '');
  if (phone.length < 8 || phone.length > 15) throw new Error('Lead contact must contain a valid international phone number with country code.');
  if (String(body||'').length > 1024) throw new Error('WhatsApp text must be 1,024 characters or fewer.');
  const templateName=process.env.WHATSAPP_TEMPLATE_NAME;
  const payload=templateName ? { messaging_product:'whatsapp',recipient_type:'individual',to:phone,type:'template',template:{name:templateName,language:{code:process.env.WHATSAPP_TEMPLATE_LANGUAGE||'en'},components:[{type:'body',parameters:[{type:'text',text:body}]}]}} : { messaging_product:'whatsapp',recipient_type:'individual',to:phone,type:'text',text:{preview_url:false,body} };
  const r = await fetch(`https://graph.facebook.com/${version}/${phoneId}/messages`, {
    method: 'POST', headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json' },
    body: JSON.stringify(payload),
  });
  const data = await r.json().catch(() => ({}));
  if (!r.ok) throw new Error(`WhatsApp ${r.status}: ${data.error?.message || JSON.stringify(data)}`);
  return { id: data.messages?.[0]?.id, provider: 'whatsapp-cloud-api' };
}
