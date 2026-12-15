// The hard parts of a run (reps, a tempo block), found in its per-second
// track, so they can be checked without pressing lap. A stretch counts as
// hard while its pace over the last 20 seconds is faster than a threshold;
// a dip shorter than 25 seconds (a GPS wobble, a corner) doesn't end it.

import type { RunStreams } from "./activityMetrics";

export interface HardPart {
  fromT: number; // seconds since the start
  toT: number;
  fromD: number; // metres
  toD: number;
  pace: number; // sec / km over the whole part
  hrAvg: number | null;
  hrLate: number | null; // average over the part's second half: HR lags
  hrMax: number | null;
}

const WINDOW_S = 20;
const GRACE_S = 25;

export function findHardParts(s: RunStreams, fasterThan: number, minSeconds: number): HardPart[] {
  const n = s.t.length;
  const parts: HardPart[] = [];
  let start = -1;
  let lastHard = -1;
  let j = 0;

  // The 20-second window trails the running, so both edges of a part lag
  // by about half of it; shift them back by that much.
  const indexAt = (time: number) => {
    let k = 0;
    while (k + 1 < n && s.t[k + 1] <= time) k++;
    return k;
  };

  const close = () => {
    if (start < 0) return;
    const from = indexAt(s.t[start] - WINDOW_S / 2);
    const to = Math.max(from, indexAt(s.t[lastHard] - WINDOW_S / 2));
    start = -1;
    const secs = s.t[to] - s.t[from];
    const metres = s.d[to] - s.d[from];
    if (secs < minSeconds || metres <= 0) return;
    const hrs = s.hr.slice(from, to + 1).filter((h): h is number => h != null);
    const late = hrs.slice(Math.floor(hrs.length / 2));
    const avg = (xs: number[]) => (xs.length ? Math.round(xs.reduce((a, b) => a + b, 0) / xs.length) : null);
    parts.push({
      fromT: s.t[from],
      toT: s.t[to],
      fromD: s.d[from],
      toD: s.d[to],
      pace: (secs / metres) * 1000,
      hrAvg: avg(hrs),
      hrLate: avg(late),
      hrMax: hrs.length ? Math.max(...hrs) : null,
    });
  };

  for (let i = 0; i < n; i++) {
    while (s.t[j] < s.t[i] - WINDOW_S) j++;
    const dt = s.t[i] - s.t[j];
    const dd = s.d[i] - s.d[j];
    const pace = dt > 0 && dd > 0 ? (dt / dd) * 1000 : Infinity;
    if (pace < fasterThan) {
      if (start < 0) start = i;
      lastHard = i;
    } else if (start >= 0 && s.t[i] - s.t[lastHard] > GRACE_S) {
      close();
    }
  }
  close();
  return parts;
}
