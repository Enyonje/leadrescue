// One-click industry presets. They tune tone, thresholds, fallback and digest. They never switch auto-send on: that stays the owner's explicit choice.
export const PRESETS = {
  'local-service': { name: 'Local service: missed-call text-back', blurb: 'Plumbers, clinics, salons, repairs. Reply to missed calls fast with a booking link.', connect: 'missed-call',
    settings: { ai_tone: 'Warm, brief and practical. Offer the booking link. Never quote prices.', autosend_min_confidence: 85, autosend_max_value: 300, autosend_daily_cap: 30, fallback_enabled: true, fallback_minutes: 2, digest_enabled: true, followup_sequence_enabled: true } },
  ecommerce: { name: 'E-commerce: abandoned cart', blurb: 'Remind shoppers about the exact items they left, without inventing discounts.', connect: 'shopify',
    settings: { ai_tone: 'Friendly and helpful. Mention the items left in the cart. Never invent discounts or promises.', autosend_min_confidence: 85, autosend_max_value: 500, autosend_daily_cap: 50, fallback_enabled: true, fallback_minutes: 5, digest_enabled: true, followup_sequence_enabled: false } },
  agency: { name: 'Agency: inbound qualifier', blurb: 'Answer new enquiries with one qualifying question, then offer a call.', connect: 'form',
    settings: { ai_tone: 'Professional and consultative. Ask one qualifying question about goals, budget or timeline, then offer a call.', autosend_min_confidence: 90, autosend_max_value: 200, autosend_daily_cap: 15, fallback_enabled: true, fallback_minutes: 2, digest_enabled: true, followup_sequence_enabled: true } },
};
export const PRESET_COLUMNS = ['ai_tone', 'autosend_min_confidence', 'autosend_max_value', 'autosend_daily_cap', 'fallback_enabled', 'fallback_minutes', 'digest_enabled', 'followup_sequence_enabled'];
