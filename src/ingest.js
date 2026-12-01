// Pull a scanner audio stream, split it into transmissions with an energy VAD,
// and emit WAV segments onto a queue for transcription.

import { spawn } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { log, sleep } from './util.js';

const SAMPLE_RATE = 16000;
const FRAME_MS = 20;
const FRAME_BYTES = (SAMPLE_RATE * 2 * FRAME_MS) / 1000; // 640 bytes, s16 mono

const feedSlug = (url) =>
  url.toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '').slice(0, 40);

function rms(frame) {
  let sum = 0;
  const n = frame.length / 2;
  for (let i = 0; i < n; i++) {
    const s = frame.readInt16LE(i * 2);
    sum += s * s;
  }
  return n ? Math.sqrt(sum / n) : 0;
}

function writeWav(filePath, pcm) {
  const header = Buffer.alloc(44);
  header.write('RIFF', 0);
  header.writeUInt32LE(36 + pcm.length, 4);
  header.write('WAVE', 8);
  header.write('fmt ', 12);
  header.writeUInt32LE(16, 16);          // fmt chunk size
  header.writeUInt16LE(1, 20);           // PCM
  header.writeUInt16LE(1, 22);           // mono
  header.writeUInt32LE(SAMPLE_RATE, 24);
  header.writeUInt32LE(SAMPLE_RATE * 2, 28);
  header.writeUInt16LE(2, 32);           // block align
  header.writeUInt16LE(16, 34);          // bits
  header.write('data', 36);
  header.writeUInt32LE(pcm.length, 40);
  fs.writeFileSync(filePath, Buffer.concat([header, pcm]));
}

function createVad(cfg, feed, feedDir, segQ) {
  const startFrames = Math.max(1, Math.floor(cfg.vadStartMs / FRAME_MS));
  const endFrames = Math.max(1, Math.floor(cfg.vadHangoverMs / FRAME_MS));
  const maxFrames = Math.floor((cfg.maxSegmentS * 1000) / FRAME_MS);
  const preRollMax = Math.max(1, Math.floor(cfg.preRollMs / FRAME_MS));

  const preRoll = [];
  let buf = [];
  let speechRun = 0;
  let silenceRun = 0;
  let segStart = 0;
  let inSpeech = false;
  let carry = Buffer.alloc(0);

  function emit() {
    const duration = (buf.length * FRAME_MS) / 1000;
    if (duration >= cfg.minSegmentS) {
      const filePath = path.join(feedDir, `${feedSlug(feed)}-${Math.round(segStart * 1000)}.wav`);
      writeWav(filePath, Buffer.concat(buf));
      segQ.push({ feed, path: filePath, startedAt: segStart, durationS: duration });
      log.debug(`[${feed}] segment ${duration.toFixed(1)}s -> ${path.basename(filePath)}`);
    }
    buf = [];
  }

  function onFrame(frame) {
    if (rms(frame) > cfg.vadRmsThreshold) {
      speechRun++;
      silenceRun = 0;
      if (!inSpeech && speechRun >= startFrames) {
        inSpeech = true;
        buf = [...preRoll];
        segStart = Date.now() / 1000 - (buf.length * FRAME_MS) / 1000;
      }
    } else {
      speechRun = 0;
      silenceRun++;
    }

    if (inSpeech) {
      buf.push(frame);
      if (silenceRun >= endFrames || buf.length >= maxFrames) {
        emit();
        inSpeech = false;
        speechRun = silenceRun = 0;
      }
    } else {
      preRoll.push(frame);
      if (preRoll.length > preRollMax) preRoll.shift();
    }
  }

  return {
    write(chunk) {
      carry = Buffer.concat([carry, chunk]);
      while (carry.length >= FRAME_BYTES) {
        onFrame(carry.subarray(0, FRAME_BYTES));
        carry = carry.subarray(FRAME_BYTES);
      }
    },
    flush() {
      if (inSpeech) emit();
    },
  };
}

const BROWSER_UA = 'Mozilla/5.0 (X11; Linux x86_64) AppleWebKit/537.36 Chrome/131.0 Safari/537.36';

/** Resolve a feed spec to a playable URL. "bcfy:<id>" goes through the
 *  Broadcastify login/session dance; everything else is passed to ffmpeg as-is. */
async function resolveFeed(feed, bcfy) {
  if (!feed.startsWith('bcfy:')) return feed;
  if (!bcfy) throw new Error(`${feed} requires BCFY_USER/BCFY_PASS`);
  return bcfy.getStreamUrl(feed.slice(5));
}

export async function runFeed(feed, cfg, segQ, signal, bcfy) {
  const feedDir = path.join(cfg.audioDir, feedSlug(feed));
  fs.mkdirSync(feedDir, { recursive: true });
  let backoff = 2;

  while (!signal.aborted) {
    let url;
    try {
      url = await resolveFeed(feed, bcfy);
    } catch (e) {
      log.error(`[${feed}] ${e.message}; retrying in ${backoff}s`);
      await sleep(backoff * 1000);
      backoff = Math.min(backoff * 2, 60);
      continue;
    }

    log.info(`[${feed}] connecting`);
    const vad = createVad(cfg, feed, feedDir, segQ);
    // -reconnect* only applies to http(s) inputs; ffmpeg rejects it otherwise.
    // The Broadcastify CDN 403s non-browser User-Agents, so always send one.
    const httpArgs = /^https?:/i.test(url)
      ? ['-reconnect', '1', '-reconnect_streamed', '1', '-reconnect_delay_max', '15',
         '-user_agent', BROWSER_UA]
      : [];
    const proc = spawn('ffmpeg', [
      '-hide_banner', '-loglevel', 'warning',
      ...httpArgs,
      '-i', url,
      '-ac', '1', '-ar', String(SAMPLE_RATE), '-f', 's16le', '-',
    ], { stdio: ['ignore', 'pipe', 'pipe'] });

    let stderr = '';
    proc.stderr.on('data', (d) => {
      stderr += d;
      if (stderr.length > 4000) stderr = stderr.slice(-4000);
    });
    proc.stdout.on('data', (chunk) => vad.write(chunk));

    const onAbort = () => proc.kill('SIGKILL');
    signal.addEventListener('abort', onAbort, { once: true });
    const code = await new Promise((r) => proc.once('close', r));
    signal.removeEventListener('abort', onAbort);
    vad.flush();

    if (stderr.trim()) log.warn(`[${feed}] ffmpeg: ${stderr.trim().slice(-400)}`);
    if (signal.aborted) return;
    log.warn(`[${feed}] stream ended (code ${code}); reconnecting in ${backoff}s`);
    await sleep(backoff * 1000);
    backoff = Math.min(backoff * 2, 60);
  }
}
