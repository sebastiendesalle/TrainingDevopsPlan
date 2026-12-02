import { GarminConnect } from "garmin-connect";
import { Pool } from "pg";

//database connection
const pool = new Pool({
  connectionString: process.env.DATABASE_URL,
});

//function to create database
async function setupDatabase() {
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

    // Added Dec 2026. Existing rows get filled on the next sync, which
    // re-reads the latest 1000 activities and updates them.
    await client.query(`
      ALTER TABLE activities ADD COLUMN IF NOT EXISTS max_hr INT;
      ALTER TABLE activities ADD COLUMN IF NOT EXISTS avg_cadence FLOAT;
      ALTER TABLE activities ADD COLUMN IF NOT EXISTS calories FLOAT;
      ALTER TABLE activities ADD COLUMN IF NOT EXISTS avg_power FLOAT;
      ALTER TABLE activities ADD COLUMN IF NOT EXISTS norm_power FLOAT;
      ALTER TABLE activities ADD COLUMN IF NOT EXISTS max20_power FLOAT;
      ALTER TABLE activities ADD COLUMN IF NOT EXISTS laps_fetched BOOLEAN DEFAULT FALSE;
    `);

    // Laps (splits) per run, fetched separately: one Garmin call per run.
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

    await client.query(`
      CREATE TABLE IF NOT EXISTS garmin_auth (
      id INT PRIMARY KEY,
      oauth1 JSONB,
      oauth2 JSONB
      )`
    );
    console.log('WORKER: "activities" table is ready.');
  } catch (err) {
    console.error("WORKER: Error creating database table:", err);
  } finally {
    client.release();
  }
}

async function getSavedTokens() {
  const client = await pool.connect();
  try {
    const res = await client.query('SELECT oauth1, oauth2 FROM garmin_auth WHERE id = 1');
    if (res.rows.length > 0) {
      return {oauth1: res.rows[0].oauth1, oauth2: res.rows[0].oauth2};
    }
    return null;
  } finally {
    client.release();
  }
}

async function saveTokens(oauth1: any, oauth2: any) {
  const client = await pool.connect();
  try {
    await client.query(`
      INSERT INTO garmin_auth (id, oauth1, oauth2)
      VALUES (1, $1, $2)
      ON CONFLICT (id) DO UPDATE SET
        oauth1 = EXCLUDED.oauth1,
        oauth2 = EXCLUDED.oauth2;
        `, [oauth1, oauth2])
  } finally {
    client.release();
  }
}

async function clearTokens() {
  const client = await pool.connect();
  try {
    await client.query(`DELETE FROM garmin_auth WHERE id = 1`);
  } finally {
    client.release();
  }
}

// Garmin types a few summary fields as unknown; keep real numbers only.
function num(x: unknown): number | null {
  const n = typeof x === "number" ? x : typeof x === "string" ? parseFloat(x) : NaN;
  return Number.isFinite(n) ? n : null;
}

// One lap from Garmin's splits endpoint (only the fields we keep).
interface GarminLap {
  lapIndex?: number;
  distance?: number;
  duration?: number;
  averageSpeed?: number;
  averageHR?: number;
  maxHR?: number;
  averageRunCadence?: number;
  averagePower?: number;
  intensityType?: string;
}

const SPLITS_URL = "https://connectapi.garmin.com/activity-service/activity/";
// Laps cost one Garmin call per run, so runs are done newest first, a batch
// per cycle, and each run is marked once done (even with no laps), so it
// is never fetched twice. The backlog clears over the first few hours.
const LAPS_PER_CYCLE = 30;

async function fetchLaps(GC: GarminConnect) {
  const client = await pool.connect();
  try {
    const todo = await client.query(
      `SELECT id FROM activities
       WHERE type ILIKE '%running%' AND NOT COALESCE(laps_fetched, FALSE)
       ORDER BY start_time DESC LIMIT $1`,
      [LAPS_PER_CYCLE]
    );
    if (!todo.rows.length) return;
    console.log(`WORKER: Fetching laps for ${todo.rows.length} runs...`);

    let saved = 0;
    let failed = 0;
    for (const row of todo.rows) {
      try {
        const data = await GC.get<{ lapDTOs?: GarminLap[] }>(`${SPLITS_URL}${row.id}/splits`);
        const laps = data?.lapDTOs ?? [];
        await client.query("BEGIN");
        await client.query("DELETE FROM activity_laps WHERE activity_id = $1", [row.id]);
        for (const [i, lap] of laps.entries()) {
          const hr = num(lap.averageHR);
          const max = num(lap.maxHR);
          await client.query(
            `INSERT INTO activity_laps (activity_id, lap_index, distance_m, duration_sec, avg_speed,
               avg_hr, max_hr, avg_cadence, avg_power, intensity)
             VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10)`,
            [
              row.id,
              num(lap.lapIndex) ?? i + 1,
              num(lap.distance),
              num(lap.duration),
              num(lap.averageSpeed),
              hr != null ? Math.round(hr) : null,
              max != null ? Math.round(max) : null,
              num(lap.averageRunCadence),
              num(lap.averagePower),
              lap.intensityType ?? null,
            ]
          );
        }
        await client.query("UPDATE activities SET laps_fetched = TRUE WHERE id = $1", [row.id]);
        await client.query("COMMIT");
        saved++;
      } catch (err: any) {
        await client.query("ROLLBACK").catch(() => undefined);
        failed++;
        console.warn(`WORKER: Laps for ${row.id} failed: ${err.message || err}`);
        // Several in a row means Garmin itself is down; retry next cycle.
        if (failed >= 3) break;
      }
      await new Promise((resolve) => setTimeout(resolve, 1500)); // go easy on Garmin
    }
    console.log(`WORKER: Laps saved for ${saved} runs${failed ? `, ${failed} failed` : ""}.`);
  } finally {
    client.release();
  }
}

//main worker function
async function fetchGarminActivities() {
  //get garmin credentials from .env
  const username = process.env.GARMIN_USER;
  const password = process.env.GARMIN_PASS;

  if (!username || !password) {
    console.error("WORKER: Garmin username or password not set in .env file!");
    return;
  }

  //garmin login
  const GC = new GarminConnect({
    username: username,
    password: password,
  });

  try {
    const savedTokens = await getSavedTokens();

    if (savedTokens && savedTokens.oauth1 && savedTokens.oauth2) {
      console.log("WORKER: Found saved session tokens. Loading them...");
      GC.client.oauth1Token = savedTokens.oauth1;
      GC.client.oauth2Token = savedTokens.oauth2;
    } else {
      console.log(`WORKER: No tokens found. Logging in to Garmin as ${username}...`);
      await GC.login(username, password);
      console.log("WORKER: Garmin login successful!");

      console.log("WORKER: Saving new session tokens...");
      await saveTokens(GC.client.oauth1Token, GC.client.oauth2Token);
    }

    console.log("WORKER: Fetching recent activities...");
    const activityList = await GC.getActivities(0,1000);

    if (!activityList || activityList.length === 0) {
      console.log("WORKER: No new activities found.");
      return;
    }
    console.log(`WORKER: Found ${activityList.length} recent activities.`);

    const client = await pool.connect();
    try {
      console.log("WORKER: Saving activities to database...");
      for (const activity of activityList) {
        await client.query(`
          INSERT INTO activities (id, type, start_time, distance_km, duration_sec, avg_hr, avg_speed,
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
          [activity.activityId,
            activity.activityType?.typeKey || 'unknown',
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
            num(activity.max20MinPower)
          ]
        );
      }
      console.log("WORKER: Successfully saved activities.");
    } catch (err) {
      console.log("WORKER: Error saving to database: ", err);
    } finally {
      client.release();
    }

    await fetchLaps(GC);
} catch (err: any) {
  console.error("WORKER: Error during Garmin fetch cycle: ", err.message || err)

  const errorString = String(err);
  if (errorString.includes('401') || errorString.includes('403') || err.response?.status === 401) {
    console.warn("WORKER: Unauthorized error! Tokens are likely expired. Clearing tokens from DB.");
    await clearTokens();
  }
}
}

//start for worker
async function startWorker() {
  console.log("--- WORKER PROCESS STARTED ---");

  //start database
  await setupDatabase();

  const runLoop = async () => {
    console.log("--- WORKER: Starting Garmin fetch cycle ---");
    await fetchGarminActivities();

    // Hourly, so a run shows up soon after it's done.
    console.log(
      "--- WORKER: Fetch cycle complete. Sleeping for 1 hour. ---"
    );
    setTimeout(runLoop, 3600000);
  };
  runLoop();

  console.log("--- WORKER PROCESS FINISHED (will exit and restart) ---");
}

// Run the worker
startWorker();
