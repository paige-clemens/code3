import path from 'node:path';

const num = (v, dflt) => (v === undefined || v === '' ? dflt : Number(v));
const bool = (v, dflt) =>
  v === undefined || v === '' ? dflt : /^(1|true|yes)$/i.test(v);

export function loadConfig(env = process.env) {
  const dataDir = path.resolve(env.DATA_DIR || 'data');
  return {
    // Comma-separated scanner stream URLs. Entries may be plain http(s)
    // stream URLs, file paths, or "bcfy:<feedId>" for Broadcastify feeds.
    feeds: (env.FEED_URLS || '')
      .split(',')
      .map((u) => u.trim())
      .filter(Boolean),

    // Broadcastify account (free tier works) - required for bcfy: feeds
    bcfyUser: env.BCFY_USER || '',
    bcfyPass: env.BCFY_PASS || '',

    // Your location
    homeLat: num(env.HOME_LAT, 0),
    homeLon: num(env.HOME_LON, 0),
    // Region appended to geocoding queries, e.g. "Austin, TX"
    geocodeContext: env.GEOCODE_CONTEXT || '',
    alertRadiusMi: num(env.ALERT_RADIUS_MI, 5.0),

    // Homelab llama-server (OpenAI-compatible)
    llmBaseUrl: env.LLM_BASE_URL || 'http://10.10.101.42:8000/v1',
    llmModel: env.LLM_MODEL || 'bonsai-8b',
    llmApiKey: env.LLM_API_KEY || 'none',
    llmTimeoutMs: num(env.LLM_TIMEOUT_S, 180) * 1000,

    // whisper.cpp server (spawned locally inside the container)
    whisperModel: env.WHISPER_MODEL || 'small.en', // ggml-<model>.bin
    whisperThreads: num(env.WHISPER_THREADS, 4),
    whisperPort: num(env.WHISPER_SERVER_PORT, 8085),

    // VAD / segmentation
    vadRmsThreshold: num(env.VAD_RMS_THRESHOLD, 400),
    vadStartMs: num(env.VAD_START_MS, 200),
    vadHangoverMs: num(env.VAD_HANGOVER_MS, 1500),
    minSegmentS: num(env.MIN_SEGMENT_S, 0.8),
    maxSegmentS: num(env.MAX_SEGMENT_S, 45),
    preRollMs: num(env.PRE_ROLL_MS, 500),

    // Home Assistant
    haUrl: env.HA_URL || 'http://10.10.101.35:8123',
    haToken: env.HA_TOKEN || '',
    haNotifyService: env.HA_NOTIFY_SERVICE || 'notify.notify',

    // Behavior
    digestIntervalMin: num(env.DIGEST_INTERVAL_MIN, 30),
    alertCooldownMin: num(env.ALERT_COOLDOWN_MIN, 60),
    keepAudio: bool(env.KEEP_AUDIO, true),

    nominatimUrl: env.NOMINATIM_URL || 'https://nominatim.openstreetmap.org',

    dataDir,
    dbPath: path.join(dataDir, 'code3.db'),
    audioDir: path.join(dataDir, 'audio'),
    modelsDir: path.join(dataDir, 'models'),
  };
}
