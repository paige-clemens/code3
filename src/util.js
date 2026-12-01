export const log = {
  info: (...a) => console.log(`[${ts()}] INFO`, ...a),
  warn: (...a) => console.warn(`[${ts()}] WARN`, ...a),
  error: (...a) => console.error(`[${ts()}] ERROR`, ...a),
  debug: (...a) => {
    if (process.env.DEBUG) console.log(`[${ts()}] DEBUG`, ...a);
  },
};

const ts = () => new Date().toISOString();

export const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

/** Simple async FIFO queue. `take()` resolves with the next item or null on close. */
export class AsyncQueue {
  #items = [];
  #waiters = [];
  #closed = false;

  push(item) {
    const waiter = this.#waiters.shift();
    if (waiter) waiter(item);
    else this.#items.push(item);
  }

  take() {
    if (this.#items.length) return Promise.resolve(this.#items.shift());
    if (this.#closed) return Promise.resolve(null);
    return new Promise((r) => this.#waiters.push(r));
  }

  close() {
    this.#closed = true;
    for (const w of this.#waiters.splice(0)) w(null);
  }

  get size() {
    return this.#items.length;
  }
}
