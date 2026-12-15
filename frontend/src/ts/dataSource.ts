import type { Activity, BestEffort, Lap, RunStreams, SyncStatus } from "./activityMetrics";
import { normalizeType } from "./activityMetrics";

// Under 40 bpm isn't a heart rate, it's a missing strap (a virtual ride
// once logged an average of 2). Treat it as no heart rate at all.
const MIN_REAL_HR = 40;

export async function loadActivities(): Promise<Activity[]> {
  const res = await fetch("/api/activities");
  if (!res.ok) throw new Error(`${res.status} ${res.statusText}`);
  const rows = (await res.json()) as Activity[];
  // The sport is normalised ("treadmill_running" counts as running); Garmin's
  // own type stays in raw_type for what still needs it (treadmill pace).
  return rows.map((a) => {
    const hrOk = a.avg_hr >= MIN_REAL_HR;
    return {
      ...a,
      raw_type: a.type,
      type: normalizeType(a.type),
      avg_hr: hrOk ? a.avg_hr : 0,
      max_hr: hrOk && a.max_hr && a.max_hr >= MIN_REAL_HR ? a.max_hr : null,
    };
  });
}

// Laps per run, synced from Garmin a batch at a time. Optional data: an
// error or an empty list just means no lap view yet.
export async function loadLaps(activityId?: string | number): Promise<Lap[]> {
  try {
    const url = activityId === undefined ? "/api/laps" : `/api/laps?activity_id=${encodeURIComponent(String(activityId))}`;
    const res = await fetch(url);
    if (!res.ok) return [];
    return (await res.json()) as Lap[];
  } catch {
    return [];
  }
}

// Optional data, like laps: on any error the app simply shows less.
async function optional<T>(url: string, fallback: T): Promise<T> {
  try {
    const res = await fetch(url);
    if (!res.ok) return fallback;
    return ((await res.json()) as T) ?? fallback;
  } catch {
    return fallback;
  }
}

// A run's pace and heart rate over time (about every 5 s), or null.
export function loadStreams(activityId: string | number): Promise<RunStreams | null> {
  return optional<RunStreams | null>(`/api/streams?activity_id=${encodeURIComponent(String(activityId))}`, null);
}

// Every run's fastest 1 km, mile, 5 km, ... with the run's date.
export function loadBestEfforts(): Promise<BestEffort[]> {
  return optional<BestEffort[]>("/api/best-efforts", []);
}

// When the Garmin sync last worked, and its last error.
export function loadSyncStatus(): Promise<SyncStatus | null> {
  return optional<SyncStatus | null>("/api/status", null);
}
