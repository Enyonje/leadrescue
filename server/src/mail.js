// Resend transactional email transport. A missing key is a hard error for sends (never fake success).
export async function sendMail(to, subject, html, text, { headers, replyTo } = {}) {
  const key = process.env.RESEND_API_KEY;
  if (!key) throw new Error('Email sending is not configured. Add RESEND_API_KEY and verify MAIL_FROM.');
  const r = await fetch('https://api.resend.com/emails', {
    method: 'POST', headers: { Authorization: `Bearer ${key}`, 'Content-Type': 'application/json' },
    body: JSON.stringify({ from: process.env.MAIL_FROM || 'LeadRescue <onboarding@resend.dev>', to: [to], subject, html, text, ...(headers ? { headers } : {}), ...(replyTo ? { reply_to: replyTo } : {}) }),
  });
  const data = await r.json().catch(() => ({}));
  if (!r.ok) throw new Error(`Resend ${r.status}: ${data.message || JSON.stringify(data)}`);
  return { id: data.id, provider: 'resend' };
}

export async function sendWhatsApp(to, body, creds = {}) {
  const token = creds.access_token || process.env.WHATSAPP_ACCESS_TOKEN;
  const phoneId = creds.phone_number_id || process.env.WHATSAPP_PHONE_NUMBER_ID;
  const version = creds.graph_version || process.env.WHATSAPP_GRAPH_VERSION || 'v27.0';
  if (!token || !phoneId) throw new Error('WhatsApp sending is not configured. Connect WhatsApp in the Connect tab (or set WHATSAPP_ACCESS_TOKEN and WHATSAPP_PHONE_NUMBER_ID).');
  const phone = String(to || '').replace(/\D/g, '');
  if (phone.length < 8 || phone.length > 15) throw new Error('Lead contact must contain a valid international phone number with country code.');
  if (String(body||'').length > 1024) throw new Error('WhatsApp text must be 1,024 characters or fewer.');
  // Free-form text is only accepted inside Meta's 24h window; callers pass inWindow=true when the lead just messaged us.
  const templateName = creds.in_window ? '' : (creds.template_name || process.env.WHATSAPP_TEMPLATE_NAME);
  const lang = creds.template_language || process.env.WHATSAPP_TEMPLATE_LANGUAGE || 'en';
  const payload=templateName ? { messaging_product:'whatsapp',recipient_type:'individual',to:phone,type:'template',template:{name:templateName,language:{code:lang},components:[{type:'body',parameters:[{type:'text',text:body}]}]}} : { messaging_product:'whatsapp',recipient_type:'individual',to:phone,type:'text',text:{preview_url:false,body} };
  const r = await fetch(`https://graph.facebook.com/${version}/${phoneId}/messages`, {
    method: 'POST', headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json' },
    body: JSON.stringify(payload),
  });
  const data = await r.json().catch(() => ({}));
  if (!r.ok) throw new Error(`WhatsApp ${r.status}: ${data.error?.message || JSON.stringify(data)}`);
  return { id: data.messages?.[0]?.id, provider: 'whatsapp-cloud-api' };
}
