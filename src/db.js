import { DatabaseSync } from 'node:sqlite';
import fs from 'node:fs';
import path from 'node:path';

const SCHEMA = `
CREATE TABLE IF NOT EXISTS transmissions (
    id          INTEGER PRIMARY KEY AUTOINCREMENT,
    feed        TEXT NOT NULL,
    audio_path  TEXT NOT NULL,
    started_at  REAL NOT NULL,
    duration_s  REAL NOT NULL,
    transcript  TEXT,
    created_at  REAL NOT NULL
);

CREATE TABLE IF NOT EXISTS incidents (
    id              INTEGER PRIMARY KEY AUTOINCREMENT,
    transmission_id INTEGER REFERENCES transmissions(id),
    type            TEXT,
    location_text   TEXT,
    lat             REAL,
    lon             REAL,
    distance_mi     REAL,
    urgency         TEXT,
    summary         TEXT,
    alerted         INTEGER NOT NULL DEFAULT 0,
    created_at      REAL NOT NULL
);

CREATE TABLE IF NOT EXISTS geocode_cache (
    query        TEXT PRIMARY KEY,
    lat          REAL NOT NULL,
    lon          REAL NOT NULL,
    display_name TEXT
);

CREATE INDEX IF NOT EXISTS idx_incidents_created ON incidents(created_at);
`;

const now = () => Date.now() / 1000;

export class DB {
  constructor(dbPath) {
    fs.mkdirSync(path.dirname(dbPath), { recursive: true });
    this.db = new DatabaseSync(dbPath);
    this.db.exec(SCHEMA);
  }

  close() {
    this.db.close();
  }

  insertTransmission(feed, audioPath, startedAt, durationS) {
    return this.db
      .prepare(
        `INSERT INTO transmissions (feed, audio_path, started_at, duration_s, created_at)
         VALUES (?,?,?,?,?)`,
      )
      .run(feed, audioPath, startedAt, durationS, now()).lastInsertRowid;
  }

  setTranscript(id, text) {
    this.db.prepare('UPDATE transmissions SET transcript = ? WHERE id = ?')
      .run(text, id);
  }

  insertIncident({ transmissionId, type, locationText, lat, lon, distanceMi, urgency, summary }) {
    return this.db
      .prepare(
        `INSERT INTO incidents
         (transmission_id, type, location_text, lat, lon, distance_mi, urgency, summary, created_at)
         VALUES (?,?,?,?,?,?,?,?,?)`,
      )
      .run(transmissionId, type, locationText, lat, lon, distanceMi, urgency, summary, now())
      .lastInsertRowid;
  }

  markAlerted(id) {
    this.db.prepare('UPDATE incidents SET alerted = 1 WHERE id = ?').run(id);
  }

  incidentsSince(epochS) {
    return this.db
      .prepare('SELECT * FROM incidents WHERE created_at >= ? ORDER BY created_at')
      .all(epochS);
  }

  getGeocode(query) {
    return this.db
      .prepare('SELECT lat, lon, display_name FROM geocode_cache WHERE query = ?')
      .get(query);
  }

  putGeocode(query, lat, lon, displayName) {
    this.db
      .prepare(
        'INSERT OR REPLACE INTO geocode_cache (query, lat, lon, display_name) VALUES (?,?,?,?)',
      )
      .run(query, lat, lon, displayName);
  }
}
