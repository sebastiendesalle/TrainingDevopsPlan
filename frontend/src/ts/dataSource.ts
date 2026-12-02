import type { Activity } from "./activityMetrics";
import { normalizeType } from "./activityMetrics";

export async function loadActivities(): Promise<Activity[]> {
  const res = await fetch("/api/activities");
  if (!res.ok) throw new Error(`${res.status} ${res.statusText}`);
  const rows = (await res.json()) as Activity[];
  // The sport is normalised ("treadmill_running" counts as running); Garmin's
  // own type stays in raw_type for what still needs it (treadmill pace).
  return rows.map((a) => ({ ...a, raw_type: a.type, type: normalizeType(a.type) }));
}