// Home Assistant notifications via the REST API.

import { log } from './util.js';

export class Notifier {
  constructor(cfg) {
    this.cfg = cfg;
  }

  async send(title, message) {
    const { haToken, haNotifyService, haUrl } = this.cfg;
    if (!haToken) {
      log.warn(`HA token not configured; would notify: ${title} | ${message}`);
      return false;
    }
    const dot = haNotifyService.indexOf('.');
    if (dot < 0) {
      log.error(`invalid HA_NOTIFY_SERVICE ${haNotifyService} (expected domain.service)`);
      return false;
    }
    const domain = haNotifyService.slice(0, dot);
    const service = haNotifyService.slice(dot + 1);

    const body = { title, message };
    if (domain === 'persistent_notification') {
      body.notification_id = `code3_${Date.now()}`;
    }

    try {
      const r = await fetch(`${haUrl}/api/services/${domain}/${service}`, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Authorization: `Bearer ${haToken}`,
        },
        body: JSON.stringify(body),
        signal: AbortSignal.timeout(15_000),
      });
      if (!r.ok) throw new Error(`HA HTTP ${r.status}`);
      log.info(`notified via ${haNotifyService}: ${title}`);
      return true;
    } catch (e) {
      log.error('HA notification failed:', e.message);
      return false;
    }
  }
}
