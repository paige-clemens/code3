// Broadcastify auth + signed HLS stream resolution.
//
// Broadcastify streams are login-gated (free accounts get unlimited
// listening). Flow: POST /login/ -> session cookies -> POST
// /listen/session/?feedId=N -> {"url": "https://hls-*.broadcastify.com/..."}
// The signed URL is short-lived, so we resolve a fresh one per reconnect.

import { log } from './util.js';

const BASE = 'https://www.broadcastify.com';

export class BcfyClient {
  #cookies = new Map();
  #loginPromise = null;

  constructor(user, pass) {
    this.user = user;
    this.pass = pass;
  }

  #storeCookies(res) {
    for (const sc of res.headers.getSetCookie?.() ?? []) {
      const [pair] = sc.split(';');
      const eq = pair.indexOf('=');
      if (eq > 0) this.#cookies.set(pair.slice(0, eq).trim(), pair.slice(eq + 1).trim());
    }
  }

  #cookieHeader() {
    return [...this.#cookies].map(([k, v]) => `${k}=${v}`).join('; ');
  }

  async login() {
    log.info('broadcastify: logging in');
    const res = await fetch(`${BASE}/login/`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
      body: new URLSearchParams({
        username: this.user,
        password: this.pass,
        action: 'auth',
        redirect: '',
      }),
      redirect: 'manual',
      signal: AbortSignal.timeout(15_000),
    });
    this.#storeCookies(res);
    if (!this.#cookies.size) {
      throw new Error(`broadcastify login failed (HTTP ${res.status})`);
    }
    log.info(`broadcastify: logged in (${this.#cookies.size} cookie(s))`);
  }

  async #ensureLoggedIn() {
    if (this.#cookies.size) return;
    if (!this.#loginPromise) {
      this.#loginPromise = this.login().finally(() => {
        this.#loginPromise = null;
      });
    }
    await this.#loginPromise;
  }

  /** Resolve a Broadcastify feed ID to a signed HLS playlist URL. */
  async getStreamUrl(feedId) {
    await this.#ensureLoggedIn();

    const res = await fetch(`${BASE}/listen/session/?feedId=${feedId}`, {
      method: 'POST',
      headers: { Cookie: this.#cookieHeader() },
      signal: AbortSignal.timeout(15_000),
    });

    if (res.status === 401 || res.status === 403) {
      // Session expired - clear cookies so the next call re-logs-in.
      this.#cookies.clear();
      throw new Error('broadcastify session expired; will re-login');
    }
    if (!res.ok) throw new Error(`broadcastify session HTTP ${res.status}`);

    const j = await res.json();
    if (!j?.url?.startsWith('https://')) {
      throw new Error(`broadcastify session bad response: ${JSON.stringify(j).slice(0, 120)}`);
    }
    return j.url;
  }
}
