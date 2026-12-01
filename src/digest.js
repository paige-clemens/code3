// Periodic LLM-written digest of scanner activity, sent via Home Assistant.

import { log } from './util.js';
import { chat } from './llm.js';

const DIGEST_SYSTEM = `\
You write concise scanner-activity summaries for a resident monitoring local
police/fire/EMS radio. You will be given a list of incidents heard recently.

Write a short plain-text summary (under 150 words):
- Lead with anything high-urgency or closest to home.
- Group repeated traffic about the same incident into one line.
- Include distance when known, e.g. "(1.2 mi)".
- No preamble, no sign-off.
`;

function fmtIncident(row) {
  const ts = new Date(row.created_at * 1000).toTimeString().slice(0, 5);
  const dist = row.distance_mi !== null ? `${row.distance_mi.toFixed(1)} mi` : '?';
  const loc = row.location_text || 'no location';
  return `- [${ts}] ${row.type || 'incident'} @ ${loc} (${dist}, ${row.urgency}): ${row.summary}`;
}

export async function digestLoop(cfg, db, llmNotifier, signal) {
  let last = Date.now() / 1000;
  while (!signal.aborted) {
    await new Promise((r) => {
      const t = setTimeout(r, cfg.digestIntervalMin * 60_000);
      signal.addEventListener('abort', () => { clearTimeout(t); r(); }, { once: true });
    });
    if (signal.aborted) return;

    const now = Date.now() / 1000;
    const rows = db.incidentsSince(last);
    last = now;
    if (!rows.length) {
      log.info('digest: no incidents in window');
      continue;
    }

    const listing = rows.map(fmtIncident).join('\n');
    const user =
      `Incidents heard in the last ${cfg.digestIntervalMin} minutes ` +
      `(home is at ${cfg.homeLat},${cfg.homeLon}; alert radius ${cfg.alertRadiusMi} mi):\n` +
      listing;
    let text = await chat(cfg, DIGEST_SYSTEM, user, 400);
    if (!text) text = `${rows.length} incident(s):\n${listing}`;

    await llmNotifier.send(
      `CODE3 digest: ${rows.length} incident(s) in ${cfg.digestIntervalMin}m`,
      text.trim(),
    );
  }
}
