// Per-transmission incident extraction via the homelab LLM, with geocoding
// and proximity-based immediate alerts.

import { log } from './util.js';
import { chatJson } from './llm.js';

export const EXTRACT_SYSTEM = `\
You analyze public-safety radio transmissions (police, fire, EMS dispatch).
Given a transcript of one transmission, extract incident details.

Respond with ONLY a JSON object, no prose:
{
  "is_incident": true or false,
  "type": "short incident category or null",
  "location_text": "street address, intersection, or place as spoken, or null",
  "summary": "one sentence describing what is happening",
  "urgency": "high" or "med" or "low"
}

Rules:
- is_incident is true only for real-world events being dispatched or worked
  (crashes, fires, medical calls, crimes, alarms, pursuits). Radio checks,
  acknowledgements, unit status chatter, and unreadable audio are false.
- location_text must contain ONLY the location as spoken (e.g. "1200 block of
  Main Street" or "I-35 and 45th"). Never invent one. Omit city/state unless
  spoken. null if no location is mentioned.
- urgency: high = life safety / crime in progress / working fire / CPR.
  med = injuries, alarms, urgent responses. low = routine.
`;

export class Analyzer {
  #alerted = new Map();

  constructor(cfg, db, geocoder, notifier) {
    this.cfg = cfg;
    this.db = db;
    this.geocoder = geocoder;
    this.notifier = notifier;
  }

  async handle(tx) {
    const data = await chatJson(this.cfg, EXTRACT_SYSTEM, tx.text);
    if (!data) {
      log.warn(`no usable LLM output for transmission ${tx.transmissionId}`);
      return;
    }
    if (!data.is_incident) return;

    const type = (data.type || 'incident').trim();
    const location = (data.location_text || '').trim() || null;
    const urgency = String(data.urgency || 'low').toLowerCase();
    const summary = (data.summary || tx.text).trim();

    let lat = null, lon = null, dist = null;
    if (location) {
      const geo = await this.geocoder.geocode(location);
      if (geo) ({ lat, lon, distanceMi: dist } = geo);
    }

    const iid = this.db.insertIncident({
      transmissionId: tx.transmissionId, type, locationText: location,
      lat, lon, distanceMi: dist, urgency, summary,
    });
    log.info(`incident: ${type} @ ${location ?? '?'} ` +
      `(${dist !== null ? dist.toFixed(1) + ' mi' : '? mi'}, ${urgency})`);

    if (this.#shouldAlert(type, location, dist, urgency)) {
      await this.#alert(iid, type, location, dist, urgency, summary);
    }
  }

  #shouldAlert(type, location, dist, urgency) {
    const close = dist !== null && dist <= this.cfg.alertRadiusMi;
    if (urgency !== 'high' && !close) return false;
    const key = `${type}:${location || ''}`.toLowerCase().replace(/\s+/g, ' ').trim();
    const last = this.#alerted.get(key) ?? 0;
    if (Date.now() - last < this.cfg.alertCooldownMin * 60_000) return false;
    this.#alerted.set(key, Date.now());
    return true;
  }

  async #alert(iid, type, location, dist, urgency, summary) {
    const distTxt = dist !== null ? `${dist.toFixed(1)} mi away` : 'distance unknown';
    const title = `CODE3 ${urgency.toUpperCase()}: ${type} (${distTxt})`;
    let message = summary;
    if (location) message += `\nLocation: ${location}`;
    if (await this.notifier.send(title, message)) this.db.markAlerted(iid);
  }
}

export async function analyzeWorker(analyzer, txQ) {
  while (true) {
    const tx = await txQ.take();
    if (tx === null) return;
    try {
      await analyzer.handle(tx);
    } catch (e) {
      log.error(`analysis failed for transmission ${tx.transmissionId}:`, e.message);
    }
  }
}
