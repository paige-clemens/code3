# code3

Monitors local police/fire/EMS scanner streams, transcribes the traffic,
extracts incidents, figures out how close they are to you, and sends alerts
and periodic digests through Home Assistant.

Written in Node.js (zero npm dependencies). Runs in a single Docker container.

```
scanner stream ──> ffmpeg ──> RMS VAD ──> whisper.cpp ──> bonsai-8b ──> Nominatim
   (Broadcastify)   segment      WAV      server           extract        geocode
                                                        incident           |
                                        .----------------------------------+
                                        v
                            Home Assistant notify (instant alerts + digests)
```

## Pipeline

1. **Ingest** — `ffmpeg` connects to each stream URL; an energy VAD splits the
   audio into per-transmission WAV segments (skips dead air).
2. **Transcribe** — `whisper-server` (whisper.cpp, compiled in the Docker
   build) runs inside the same container on `127.0.0.1`; the app POSTs each
   WAV segment to it. The GGML model is downloaded to `data/models/` on first
   run.
3. **Analyze** — the homelab llama-server (`bonsai-8b`, OpenAI-compatible)
   extracts structured incident info: type, location, summary, urgency.
4. **Geocode** — Nominatim resolves the spoken location (with
   `GEOCODE_CONTEXT`); haversine gives distance from `HOME_LAT`/`HOME_LON`.
5. **Notify** — high-urgency or in-radius incidents alert immediately via a HA
   `notify.*` service; everything is folded into a digest every
   `DIGEST_INTERVAL_MIN` minutes.

All transmissions and incidents are stored in `data/code3.db` (SQLite via
`node:sqlite`); audio segments live in `data/audio/` unless `KEEP_AUDIO=false`.

## Run

```bash
cp .env.example .env   # fill in FEED_URLS, HOME_LAT/LON, GEOCODE_CONTEXT, HA_TOKEN
docker compose up -d --build
docker compose logs -f
```

The first build compiles whisper.cpp (a few minutes). The first run downloads
the `ggml-<WHISPER_MODEL>.bin` model (~500 MB for `small.en`) into
`data/models/`.

### Configuring feeds

`FEED_URLS` is comma-separated. Each entry is either:

- `bcfy:<feedId>` — a Broadcastify feed. The ID is in the feed page URL
  (e.g. `broadcastify.com/listen/feed/42391` -> `bcfy:42391`). Requires
  `BCFY_USER`/`BCFY_PASS` — Broadcastify gates all audio behind a login,
  but a **free account** gets unlimited streams. The app logs in, fetches a
  signed HLS URL, and hands it to ffmpeg; it re-logs-in automatically on
  expiry. If you have **Premium**, the static
  `https://user:pass@audio.broadcastify.com/<id>.mp3` URL works as a plain
  `FEED_URLS` entry too.
- Any other plain `http(s)://` stream URL (Icecast, HLS m3u8, etc.) or a
  local file path — passed to ffmpeg directly.

### Home Assistant token

HA -> click your user -> Security tab -> Long-Lived Access Tokens -> Create.
Set `HA_NOTIFY_SERVICE` to whichever notify service you want — e.g.
`notify.mobile_app_<device>` for phone push, or
`persistent_notification.create` to test in the HA UI.

## Configuration

See `.env.example`. Notable knobs:

| Var | Default | Meaning |
|---|---|---|
| `ALERT_RADIUS_MI` | `5.0` | instant-alert distance threshold |
| `DIGEST_INTERVAL_MIN` | `30` | digest cadence |
| `ALERT_COOLDOWN_MIN` | `60` | suppress repeat alerts for the same incident |
| `WHISPER_MODEL` | `small.en` | `ggml-<model>.bin`; use `medium.en` if transcription is poor |
| `WHISPER_THREADS` | `4` | whisper.cpp CPU threads |
| `VAD_RMS_THRESHOLD` | `400` | raise if static/noise triggers segments |
| `WHISPER_CPP_REF` | `master` | Docker build arg — pin a whisper.cpp tag/commit for reproducibility |

## Running without Docker

Requires Node >= 22, ffmpeg, and `whisper-server` on PATH (build from
<https://github.com/ggml-org/whisper.cpp>).

```bash
cp .env.example .env   # edit
npm start              # Node >= 23.4
npm run start:node22   # Node 22.x (node:sqlite is behind a flag there)
```
