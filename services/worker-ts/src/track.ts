// A run's track from Garmin's per-second data: cleaned of GPS jumps,
// thinned for the app's graphs, and searched for best efforts. Pure
// functions, no Garmin or database, so they can be tested on their own.

export interface TrackPoint {
  t: number; // seconds since the start (elapsed, pauses included)
  d: number; // metres covered
  v: number | null; // speed from the watch, m/s
  hr: number | null; // bpm
}

// Faster than this between two points is a GPS jump, not running
// (7 m/s is 2:23 /km; an all-out sprint of yours is about 4.5 m/s).
const MAX_SPEED = 7;

// Garmin's activity details: named metric columns, one row per point.
export function trackFromDetails(details: any): TrackPoint[] {
  const desc: { key: string; metricsIndex: number }[] = details?.metricDescriptors ?? [];
  const col = (key: string) => desc.find((m) => m.key === key)?.metricsIndex;
  const it = col("sumElapsedDuration") ?? col("sumDuration");
  const id = col("sumDistance");
  const iv = col("directSpeed");
  const ih = col("directHeartRate");
  if (it === undefined || id === undefined) return [];

  const out: TrackPoint[] = [];
  for (const row of details.activityDetailMetrics ?? []) {
    const m = row.metrics ?? [];
    const t = m[it];
    const d = m[id];
    if (typeof t !== "number" || typeof d !== "number") continue;
    out.push({
      t,
      d,
      v: typeof m[iv ?? -1] === "number" ? m[iv!] : null,
      hr: typeof m[ih ?? -1] === "number" && m[ih!] > 0 ? m[ih!] : null,
    });
  }
  return cleanTrack(out.sort((a, b) => a.t - b.t));
}

// Distance only ever grows, and never faster than MAX_SPEED: a jump is
// replaced by the speed just before it. The watch's own speed is capped too.
// Each step is measured between raw points, so one jump is dropped once
// and doesn't drag the rest of the run along.
export function cleanTrack(points: TrackPoint[]): TrackPoint[] {
  const out: TrackPoint[] = [];
  let raw: TrackPoint | null = null;
  let lastSpeed = 0;
  for (const p of points) {
    const prev = out[out.length - 1];
    if (!prev || !raw) {
      out.push({ ...p, d: Math.max(0, p.d) });
      raw = p;
      continue;
    }
    const dt = p.t - raw.t;
    if (dt <= 0) continue;
    let dd = Math.max(0, p.d - raw.d);
    if (dd / dt > MAX_SPEED) dd = lastSpeed * dt;
    else lastSpeed = dd / dt;
    raw = p;
    out.push({ t: p.t, d: prev.d + dd, v: p.v != null && p.v <= MAX_SPEED ? p.v : null, hr: p.hr });
  }
  return out;
}

// One point about every `step` seconds, for the graphs: arrays keep it small.
export function thin(points: TrackPoint[], step = 5) {
  const t: number[] = [];
  const d: number[] = [];
  const v: (number | null)[] = [];
  const hr: (number | null)[] = [];
  let next = 0;
  points.forEach((p, i) => {
    if (p.t < next && i !== points.length - 1) return;
    t.push(Math.round(p.t));
    d.push(Math.round(p.d * 10) / 10);
    v.push(p.v != null ? Math.round(p.v * 100) / 100 : null);
    hr.push(p.hr != null ? Math.round(p.hr) : null);
    next = p.t + step;
  });
  return { t, d, v, hr };
}

export const EFFORT_DISTANCES = [1000, 1609, 5000, 10000, 21097, 42195];

// The fastest time over each distance anywhere in the run, interpolating
// where the distance starts. Elapsed time, so a stop counts against it.
export function bestEfforts(points: TrackPoint[]): Map<number, number> {
  const best = new Map<number, number>();
  const total = points.length ? points[points.length - 1].d : 0;
  for (const dist of EFFORT_DISTANCES) {
    if (total < dist) continue;
    let i = 0;
    let fastest = Infinity;
    for (let j = 1; j < points.length; j++) {
      const from = points[j].d - dist;
      if (from < 0) continue;
      while (i + 1 < j && points[i + 1].d <= from) i++;
      const a = points[i];
      const b = points[i + 1];
      const span = b.d - a.d;
      const tFrom = span > 0 ? a.t + ((from - a.d) / span) * (b.t - a.t) : a.t;
      const time = points[j].t - tFrom;
      if (time > 0 && time < fastest) fastest = time;
    }
    if (Number.isFinite(fastest)) best.set(dist, Math.round(fastest * 10) / 10);
  }
  return best;
}
