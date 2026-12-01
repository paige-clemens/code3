// code3 - public-safety scanner monitor.
//
// Pipeline: stream -> ffmpeg -> RMS VAD -> whisper.cpp server -> bonsai-8b
// (incident extraction) -> Nominatim geocode -> distance -> Home Assistant
// alerts + periodic digests.

import fs from 'node:fs';
import { loadConfig } from './config.js';
import { BcfyClient } from './bcfy.js';
import { DB } from './db.js';
import { AsyncQueue, log, sleep } from './util.js';
import { runFeed } from './ingest.js';
import { startWhisperServer, transcribeWorker } from './transcribe.js';
import { Analyzer, analyzeWorker } from './analyze.js';
import { Geocoder } from './geocode.js';
import { Notifier } from './notify.js';
import { digestLoop } from './digest.js';

const cfg = loadConfig();

if (!cfg.feeds.length) {
  log.error('FEED_URLS is empty - set at least one scanner stream URL');
  process.exit(2);
}
if (!cfg.haToken) {
  log.warn('HA_TOKEN not set - notifications will be logged only');
}
const needsBcfy = cfg.feeds.some((f) => f.startsWith('bcfy:'));
if (needsBcfy && (!cfg.bcfyUser || !cfg.bcfyPass)) {
  log.error('FEED_URLS contains bcfy: feeds but BCFY_USER/BCFY_PASS is not set');
  process.exit(2);
}
const bcfy = needsBcfy ? new BcfyClient(cfg.bcfyUser, cfg.bcfyPass) : null;

for (const dir of [cfg.dataDir, cfg.audioDir]) fs.mkdirSync(dir, { recursive: true });

const ac = new AbortController();
process.on('SIGINT', () => ac.abort());
process.on('SIGTERM', () => ac.abort());

const db = new DB(cfg.dbPath);
const geocoder = new Geocoder(cfg, db);
const notifier = new Notifier(cfg);
const analyzer = new Analyzer(cfg, db, geocoder, notifier);

const segQ = new AsyncQueue();
const txQ = new AsyncQueue();

// Start whisper-server inside this container (model warms up once).
await startWhisperServer(cfg, ac.signal);

const loops = [
  ...cfg.feeds.map((f) => runFeed(f, cfg, segQ, ac.signal, bcfy)),
  transcribeWorker(cfg, db, segQ, txQ),
  analyzeWorker(analyzer, txQ),
  digestLoop(cfg, db, notifier, ac.signal),
];

log.info(
  `code3 running: ${cfg.feeds.length} feed(s), alerting within ${cfg.alertRadiusMi} mi`,
);

await new Promise((r) => ac.signal.addEventListener('abort', r, { once: true }));

log.info('shutting down');
segQ.close();
txQ.close();
await Promise.allSettled(loops);
db.close();
// Give ffmpeg children a moment to reap before exiting.
await sleep(500);
