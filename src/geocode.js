// Nominatim geocoding (rate-limited, sqlite-cached) + haversine distance.

import { log, sleep } from './util.js';

const USER_AGENT = 'code3/0.1 (self-hosted public-safety scanner monitor)';
const MIN_INTERVAL_MS = 1100; // Nominatim usage policy: max 1 req/s

export function haversineMi(lat1, lon1, lat2, lon2) {
  const R = 3958.8;
  const rad = (d) => (d * Math.PI) / 180;
  const dLat = rad(lat2 - lat1);
  const dLon = rad(lon2 - lon1);
  const a =
    Math.sin(dLat / 2) ** 2 +
    Math.cos(rad(lat1)) * Math.cos(rad(lat2)) * Math.sin(dLon / 2) ** 2;
  return 2 * R * Math.asin(Math.sqrt(a));
}

export class Geocoder {
  #chain = Promise.resolve();
  #lastCall = 0;

  constructor(cfg, db) {
    this.cfg = cfg;
    this.db = db;
  }

  async geocode(locationText) {
    let query = locationText.trim();
    if (this.cfg.geocodeContext) query += `, ${this.cfg.geocodeContext}`;

    const cached = this.db.getGeocode(query);
    if (cached) return this.#result(cached.lat, cached.lon, cached.display_name);

    // Serialize requests and honor the 1 req/s policy.
    return (this.#chain = this.#chain.then(() => this.#fetch(query)));
  }

  async #fetch(query) {
    const wait = MIN_INTERVAL_MS - (Date.now() - this.#lastCall);
    if (wait > 0) await sleep(wait);
    this.#lastCall = Date.now();

    let results;
    try {
      const url = `${this.cfg.nominatimUrl}/search?` +
        new URLSearchParams({ q: query, format: 'json', limit: '1' });
      const r = await fetch(url, {
        headers: { 'User-Agent': USER_AGENT },
        signal: AbortSignal.timeout(15_000),
      });
      if (!r.ok) throw new Error(`nominatim HTTP ${r.status}`);
      results = await r.json();
    } catch (e) {
      log.error(`geocode failed for ${JSON.stringify(query)}:`, e.message);
      return null;
    }

    if (!results.length) {
      log.info(`no geocode match for ${JSON.stringify(query)}`);
      return null;
    }
    const lat = parseFloat(results[0].lat);
    const lon = parseFloat(results[0].lon);
    const name = results[0].display_name || query;
    this.db.putGeocode(query, lat, lon, name);
    return this.#result(lat, lon, name);
  }

  #result(lat, lon, displayName) {
    const { homeLat, homeLon } = this.cfg;
    const distanceMi = homeLat || homeLon
      ? haversineMi(homeLat, homeLon, lat, lon)
      : null;
    return { lat, lon, displayName, distanceMi };
  }
}
