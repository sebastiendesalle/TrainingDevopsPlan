// Database: the schema the worker owns, Garmin tokens, the sync status the
// app shows, and saving activities. Everything else goes through here.

import { Pool } from "pg";

export const pool = new Pool({
  connectionString: process.env.DATABASE_URL,
});

export async function setupDatabase(): Promise<void> {
  const client = await pool.connect();
  try {
    await client.query(`
      CREATE TABLE IF NOT EXISTS activities (
        id BIGINT PRIMARY KEY,
        type VARCHAR(100),
        start_time VARCHAR(100),
        distance_km FLOAT,
        duration_sec FLOAT,
        avg_hr INT,
        avg_speed FLOAT
      );
    `);

    // Added Dec 2026. Existing rows get filled by the nightly full sync.
    await client.query(`
      ALTER TABLE activities ADD COLUMN IF NOT EXISTS max_hr INT;
      ALTER TABLE activities ADD COLUMN IF NOT EXISTS avg_cadence FLOAT;
      ALTER TABLE activities ADD COLUMN IF NOT EXISTS calories FLOAT;
      ALTER TABLE activities ADD COLUMN IF NOT EXISTS avg_power FLOAT;
      ALTER TABLE activities ADD COLUMN IF NOT EXISTS norm_power FLOAT;
      ALTER TABLE activities ADD COLUMN IF NOT EXISTS max20_power FLOAT;
      ALTER TABLE activities ADD COLUMN IF NOT EXISTS laps_fetched BOOLEAN DEFAULT FALSE;
      ALTER TABLE activities ADD COLUMN IF NOT EXISTS streams_fetched BOOLEAN DEFAULT FALSE;
    `);

    // Laps (splits) per run, fetched once per run.
    await client.query(`
      CREATE TABLE IF NOT EXISTS activity_laps (
        activity_id BIGINT NOT NULL,
        lap_index INT NOT NULL,
        distance_m FLOAT,
        duration_sec FLOAT,
        avg_speed FLOAT,
        avg_hr INT,
        max_hr INT,
        avg_cadence FLOAT,
        avg_power FLOAT,
        intensity VARCHAR(30),
        PRIMARY KEY (activity_id, lap_index)
      );
    `);

    // A run's pace and heart rate over time, one point about every 5 s:
    // arrays t (s), d (m), v (m/s), hr (bpm) in one JSON object.
    await client.query(`
      CREATE TABLE IF NOT EXISTS activity_streams (
        activity_id BIGINT PRIMARY KEY,
        points JSONB NOT NULL
      );
    `);

    // The fastest time over set distances inside each run (1 km, 5 km...).
    await client.query(`
      CREATE TABLE IF NOT EXISTS activity_best_efforts (
        activity_id BIGINT NOT NULL,
        distance_m INT NOT NULL,
        seconds FLOAT NOT NULL,
        PRIMARY KEY (activity_id, distance_m)
      );
    `);

    await client.query(`
      CREATE TABLE IF NOT EXISTS garmin_auth (
        id INT PRIMARY KEY,
        oauth1 JSONB,
        oauth2 JSONB
      );
    `);

    // One row the app reads to say "synced 4 min ago" or that it's failing.
    await client.query(`
      CREATE TABLE IF NOT EXISTS sync_status (
        id INT PRIMARY KEY,
        last_ok TIMESTAMPTZ,
        last_full TIMESTAMPTZ,
        last_error TEXT,
        last_error_at TIMESTAMPTZ,
        last_login_attempt TIMESTAMPTZ
      );
      INSERT INTO sync_status (id) VALUES (1) ON CONFLICT (id) DO NOTHING;
    `);
    console.log("WORKER: database is ready.");
  } finally {
    client.release();
  }
}

// ── Garmin tokens ────────────────────────────────────────────

export interface Tokens {
  oauth1: any;
  oauth2: any;
}

export async function getSavedTokens(): Promise<Tokens | null> {
  const res = await pool.query("SELECT oauth1, oauth2 FROM garmin_auth WHERE id = 1");
  const row = res.rows[0];
  return row && row.oauth1 && row.oauth2 ? { oauth1: row.oauth1, oauth2: row.oauth2 } : null;
}

export async function saveTokens(tokens: Tokens): Promise<void> {
  await pool.query(
    `INSERT INTO garmin_auth (id, oauth1, oauth2) VALUES (1, $1, $2)
     ON CONFLICT (id) DO UPDATE SET oauth1 = EXCLUDED.oauth1, oauth2 = EXCLUDED.oauth2`,
    [tokens.oauth1, tokens.oauth2]
  );
}

export async function clearTokens(): Promise<void> {
  await pool.query("DELETE FROM garmin_auth WHERE id = 1");
}

// ── Sync status ──────────────────────────────────────────────

export interface SyncStatus {
  last_ok: Date | null;
  last_full: Date | null;
  last_login_attempt: Date | null;
}

export async function getStatus(): Promise<SyncStatus> {
  const res = await pool.query("SELECT last_ok, last_full, last_login_attempt FROM sync_status WHERE id = 1");
  return res.rows[0] ?? { last_ok: null, last_full: null, last_login_attempt: null };
}

export async function markOk(full: boolean): Promise<void> {
  await pool.query(
    `UPDATE sync_status SET last_ok = NOW(), last_error = NULL, last_error_at = NULL
       ${full ? ", last_full = NOW()" : ""} WHERE id = 1`
  );
}

export async function markError(message: string): Promise<void> {
  await pool.query("UPDATE sync_status SET last_error = $1, last_error_at = NOW() WHERE id = 1", [
    message.slice(0, 300),
  ]);
}

export async function markLoginAttempt(): Promise<void> {
  await pool.query("UPDATE sync_status SET last_login_attempt = NOW() WHERE id = 1");
}

// ── Activities ───────────────────────────────────────────────

// Garmin types a few summary fields as unknown; keep real numbers only.
export function num(x: unknown): number | null {
  const n = typeof x === "number" ? x : typeof x === "string" ? parseFloat(x) : NaN;
  return Number.isFinite(n) ? n : null;
}

export async function saveActivities(list: any[]): Promise<void> {
  const client = await pool.connect();
  try {
    for (const activity of list) {
      await client.query(
        `INSERT INTO activities (id, type, start_time, distance_km, duration_sec, avg_hr, avg_speed,
           max_hr, avg_cadence, calories, avg_power, norm_power, max20_power)
         VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13)
         ON CONFLICT (id) DO UPDATE SET
           duration_sec = EXCLUDED.duration_sec,
           avg_hr = EXCLUDED.avg_hr,
           avg_speed = EXCLUDED.avg_speed,
           max_hr = EXCLUDED.max_hr,
           avg_cadence = EXCLUDED.avg_cadence,
           calories = EXCLUDED.calories,
           avg_power = EXCLUDED.avg_power,
           norm_power = EXCLUDED.norm_power,
           max20_power = EXCLUDED.max20_power;`,
        [
          activity.activityId,
          activity.activityType?.typeKey || "unknown",
          activity.startTimeLocal,
          (activity.distance / 1000).toFixed(2),
          activity.duration,
          activity.averageHR,
          activity.averageSpeed,
          activity.maxHR != null ? Math.round(activity.maxHR) : null,
          activity.averageRunningCadenceInStepsPerMinute ?? null,
          num(activity.calories),
          num(activity.avgPower),
          num(activity.normPower),
          num(activity.max20MinPower),
        ]
      );
    }
  } finally {
    client.release();
  }
}
