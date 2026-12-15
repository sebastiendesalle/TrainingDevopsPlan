// Per-run detail that costs one Garmin request each: laps, and the
// per-second track (thinned for the graphs, searched for best efforts).
// Runs are done newest first, a few per check, and each is marked done
// (even when Garmin has nothing), so no run is ever fetched twice.

import type { GarminConnect } from "garmin-connect";
import { num, pool } from "./db";
import { isAuthError, isRateLimit } from "./garmin";
import { bestEfforts, thin, trackFromDetails } from "./track";

const API = "https://connectapi.garmin.com/activity-service/activity/";
export const RUNS_PER_CHECK = 5;
const PAUSE_MS = 1500; // between requests, to go easy on Garmin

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

const pause = () => new Promise((resolve) => setTimeout(resolve, PAUSE_MS));

async function saveLaps(id: string, laps: GarminLap[]) {
  const client = await pool.connect();
  try {
    await client.query("BEGIN");
    await client.query("DELETE FROM activity_laps WHERE activity_id = $1", [id]);
    for (const [i, lap] of laps.entries()) {
      const hr = num(lap.averageHR);
      const max = num(lap.maxHR);
      await client.query(
        `INSERT INTO activity_laps (activity_id, lap_index, distance_m, duration_sec, avg_speed,
           avg_hr, max_hr, avg_cadence, avg_power, intensity)
         VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10)`,
        [
          id,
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
    await client.query("UPDATE activities SET laps_fetched = TRUE WHERE id = $1", [id]);
    await client.query("COMMIT");
  } catch (err) {
    await client.query("ROLLBACK").catch(() => undefined);
    throw err;
  } finally {
    client.release();
  }
}

// Treadmill distance is a watch estimate, so it sets no best efforts.
async function saveStreams(id: string, type: string, details: any) {
  const track = trackFromDetails(details);
  const efforts = /treadmill|indoor/i.test(type) ? new Map<number, number>() : bestEfforts(track);
  const client = await pool.connect();
  try {
    await client.query("BEGIN");
    await client.query("DELETE FROM activity_streams WHERE activity_id = $1", [id]);
    await client.query("DELETE FROM activity_best_efforts WHERE activity_id = $1", [id]);
    if (track.length) {
      await client.query("INSERT INTO activity_streams (activity_id, points) VALUES ($1, $2)", [
        id,
        JSON.stringify(thin(track)),
      ]);
    }
    for (const [distance, seconds] of efforts) {
      await client.query(
        "INSERT INTO activity_best_efforts (activity_id, distance_m, seconds) VALUES ($1, $2, $3)",
        [id, distance, seconds]
      );
    }
    await client.query("UPDATE activities SET streams_fetched = TRUE WHERE id = $1", [id]);
    await client.query("COMMIT");
  } catch (err) {
    await client.query("ROLLBACK").catch(() => undefined);
    throw err;
  } finally {
    client.release();
  }
}

// Returns how many runs were brought up to date. Errors propagate, so the
// caller can tell a refused login from a hiccup.
export async function fetchRunDetails(GC: GarminConnect): Promise<number> {
  const todo = await pool.query(
    `SELECT id, type, COALESCE(laps_fetched, FALSE) AS laps, COALESCE(streams_fetched, FALSE) AS streams
       FROM activities
      WHERE type ILIKE '%running%'
        AND (NOT COALESCE(laps_fetched, FALSE) OR NOT COALESCE(streams_fetched, FALSE))
      ORDER BY start_time DESC LIMIT $1`,
    [RUNS_PER_CHECK]
  );
  let done = 0;
  for (const row of todo.rows) {
    const id = String(row.id);
    try {
      if (!row.laps) {
        const data = await GC.get<{ lapDTOs?: GarminLap[] }>(`${API}${id}/splits`);
        await saveLaps(id, data?.lapDTOs ?? []);
        await pause();
      }
      if (!row.streams) {
        const details = await GC.get<any>(`${API}${id}/details?maxChartSize=4000&maxPolylineSize=0`);
        await saveStreams(id, row.type, details);
        await pause();
      }
      done++;
    } catch (err: any) {
      // A refused login or a rate limit is the caller's business.
      if (isAuthError(err) || isRateLimit(err)) throw err;
      // Anything else: try this run again next time, but give up after a
      // few tries so one broken run can't block the queue.
      const tries = (failures.get(id) ?? 0) + 1;
      failures.set(id, tries);
      console.warn(`WORKER: Details for ${id} failed (${tries}x): ${err.message || err}`);
      if (tries >= 3) {
        await pool.query("UPDATE activities SET laps_fetched = TRUE, streams_fetched = TRUE WHERE id = $1", [id]);
        failures.delete(id);
      }
    }
  }
  return done;
}

const failures = new Map<string, number>();
