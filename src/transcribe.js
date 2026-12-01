// whisper.cpp `whisper-server` lifecycle + transcription client.
// The server binary is compiled in the Docker build; the GGML model is
// downloaded from Hugging Face into the data volume on first run.

import { spawn } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { Readable } from 'node:stream';
import { pipeline } from 'node:stream/promises';
import { log, sleep } from './util.js';

const MIN_TRANSCRIPT_CHARS = 4;

const modelPath = (cfg) => path.join(cfg.modelsDir, `ggml-${cfg.whisperModel}.bin`);

async function ensureModel(cfg) {
  const dest = modelPath(cfg);
  if (fs.existsSync(dest)) return dest;
  fs.mkdirSync(cfg.modelsDir, { recursive: true });

  const url = `https://huggingface.co/ggerganov/whisper.cpp/resolve/main/ggml-${cfg.whisperModel}.bin`;
  log.info(`downloading whisper model ${cfg.whisperModel} from ${url}`);
  const res = await fetch(url, { redirect: 'follow' });
  if (!res.ok) throw new Error(`model download failed: HTTP ${res.status}`);

  const tmp = `${dest}.part`;
  await pipeline(Readable.fromWeb(res.body), fs.createWriteStream(tmp));
  fs.renameSync(tmp, dest);
  log.info(`model saved to ${dest}`);
  return dest;
}

async function waitReady(port, timeoutMs = 120_000) {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    try {
      const r = await fetch(`http://127.0.0.1:${port}/`, {
        signal: AbortSignal.timeout(2000),
      });
      if (r.ok) return;
    } catch { /* not up yet */ }
    await sleep(1000);
  }
  throw new Error('whisper-server did not become ready');
}

export async function startWhisperServer(cfg, signal) {
  const model = await ensureModel(cfg);
  const proc = spawn('whisper-server', [
    '-m', model,
    '--host', '127.0.0.1',
    '--port', String(cfg.whisperPort),
    '-t', String(cfg.whisperThreads),
    '--convert',
    '-l', 'en',
  ], { stdio: ['ignore', 'inherit', 'inherit'] });

  signal.addEventListener('abort', () => proc.kill('SIGKILL'), { once: true });
  proc.once('exit', (code) => {
    if (!signal.aborted) log.error(`whisper-server exited (code ${code})`);
  });

  log.info('waiting for whisper-server...');
  await waitReady(cfg.whisperPort);
  log.info('whisper-server ready');
  return proc;
}

export async function transcribeSegment(cfg, wavPath) {
  const fd = new FormData();
  fd.append('file', new Blob([await fs.promises.readFile(wavPath)], { type: 'audio/wav' }),
    path.basename(wavPath));
  fd.append('response-format', 'json');
  fd.append('temperature', '0');

  const r = await fetch(`http://127.0.0.1:${cfg.whisperPort}/inference`, {
    method: 'POST',
    body: fd,
    signal: AbortSignal.timeout(120_000),
  });
  if (!r.ok) throw new Error(`whisper-server HTTP ${r.status}`);

  const body = await r.text();
  try {
    const j = JSON.parse(body);
    return (j.text ?? j.transcription ?? '').trim();
  } catch {
    return body.trim();
  }
}

export async function transcribeWorker(cfg, db, segQ, txQ) {
  while (true) {
    const seg = await segQ.take();
    if (seg === null) return;
    try {
      const text = await transcribeSegment(cfg, seg.path);
      if (text.length < MIN_TRANSCRIPT_CHARS) {
        log.debug(`[${seg.feed}] dropped empty transcript`);
        if (!cfg.keepAudio) fs.rmSync(seg.path, { force: true });
        continue;
      }
      log.info(`[${seg.feed}] ${seg.durationS.toFixed(1)}s: ${text}`);
      const tid = db.insertTransmission(seg.feed, seg.path, seg.startedAt, seg.durationS);
      db.setTranscript(tid, text);
      txQ.push({ transmissionId: tid, segment: seg, text });
    } catch (e) {
      if (e.name === 'AbortError') return;
      log.error(`[${seg.feed}] transcription failed:`, e.message);
    }
  }
}
