// Everything per year, computed from the data alone: which years exist,
// their totals, their best efforts and the year's honours. Nothing here
// names a year, so 2027 and every year after it show up on their own.

import {
  type Activity,
  type BestEffort,
  formatDuration,
  isTreadmill,
  mondayKey,
  normalizeType,
  trimp,
} from "./activityMetrics";

export type YearKey = number | "all";

export const EFFORTS: { m: number; label: string }[] = [
  { m: 1000, label: "1K" },
  { m: 1609, label: "Mile" },
  { m: 5000, label: "5K" },
  { m: 10000, label: "10K" },
  { m: 21097, label: "Half marathon" },
  { m: 42195, label: "Marathon" },
];

const yearOf = (iso: string) => Number(iso.slice(0, 4));

// Every year with an activity, newest first, and always the current year.
export function yearsIn(activities: Activity[]): number[] {
  const years = new Set(activities.map((a) => yearOf(a.start_time)));
  years.add(new Date().getFullYear());
  return [...years].sort((a, b) => b - a);
}

export function inYear(iso: string, year: YearKey): boolean {
  return year === "all" || yearOf(iso) === year;
}

export function forYear<T extends { start_time: string }>(rows: T[], year: YearKey): T[] {
  return rows.filter((r) => inYear(r.start_time, year));
}

const isRun = (a: Activity) => normalizeType(a.type) === "running";
const isRide = (a: Activity) => normalizeType(a.type) === "cycling";
const isSwim = (a: Activity) => normalizeType(a.type) === "lap_swimming";

// ── Totals ───────────────────────────────────────────────────

export interface Totals {
  activities: number;
  seconds: number;
  runs: number;
  runKm: number;
  rideSeconds: number;
  rideKm: number;
  swimKm: number;
  strength: number;
  load: number;
  firstDay: string | null; // where the data starts in this year
}

export function totals(acts: Activity[]): Totals {
  const sum = (xs: Activity[], f: (a: Activity) => number) => xs.reduce((s, a) => s + f(a), 0);
  const runs = acts.filter(isRun);
  const rides = acts.filter(isRide);
  return {
    activities: acts.length,
    seconds: sum(acts, (a) => a.duration_sec),
    runs: runs.length,
    runKm: sum(runs, (a) => a.distance_km),
    rideSeconds: sum(rides, (a) => a.duration_sec),
    rideKm: sum(rides, (a) => a.distance_km),
    swimKm: sum(acts.filter(isSwim), (a) => a.distance_km),
    strength: acts.filter((a) => normalizeType(a.type) === "strength_training").length,
    load: sum(acts, (a) => trimp(a)),
    firstDay: acts.length ? acts.map((a) => a.start_time).sort()[0].slice(0, 10) : null,
  };
}

// ── Best efforts ─────────────────────────────────────────────

// The fastest effort at each distance within the year (or ever).
export function bestEffortsIn(efforts: BestEffort[], year: YearKey): Map<number, BestEffort> {
  const best = new Map<number, BestEffort>();
  forYear(efforts, year).forEach((e) => {
    const cur = best.get(e.distance_m);
    if (!cur || e.seconds < cur.seconds) best.set(e.distance_m, e);
  });
  return best;
}

// ── Honours: the best of a year ──────────────────────────────

export interface Honour {
  title: string;
  value: string;
  detail: string;
  date?: string; // YYYY-MM-DD
  activityId?: string | number;
}

export interface Race {
  name: string;
  date: string; // YYYY-MM-DD
}

const kmText = (km: number) => `${km.toFixed(1)} km`;
const day = (iso: string) => iso.slice(0, 10);

function maxBy<T>(xs: T[], f: (x: T) => number): T | undefined {
  return xs.reduce<T | undefined>((best, x) => (best === undefined || f(x) > f(best) ? x : best), undefined);
}

export function honours(year: YearKey, activities: Activity[], efforts: BestEffort[], races: Race[]): Honour[] {
  const acts = forYear(activities, year);
  const out: Honour[] = [];

  // Fastest efforts: from the per-second track, any stretch of any run.
  const best = bestEffortsIn(efforts, year);
  EFFORTS.forEach(({ m, label }) => {
    const e = best.get(m);
    if (!e) return;
    out.push({
      title: `Fastest ${label}`,
      value: formatDuration(e.seconds),
      detail: `${formatDuration((e.seconds / m) * 1000)} /km`,
      date: day(e.start_time),
      activityId: e.activity_id,
    });
  });

  // Races in the plan, with the run done that day.
  races
    .filter((r) => inYear(r.date, year))
    .forEach((r) => {
      const run = maxBy(
        acts.filter((a) => isRun(a) && day(a.start_time) === r.date),
        (a) => a.distance_km
      );
      if (!run) return;
      out.push({
        title: r.name,
        value: formatDuration(run.duration_sec),
        detail: `${kmText(run.distance_km)} · ${formatDuration(1000 / run.avg_speed)} /km`,
        date: r.date,
        activityId: run.id,
      });
    });

  const longestRun = maxBy(acts.filter((a) => isRun(a) && !isTreadmill(a)), (a) => a.distance_km);
  if (longestRun) {
    out.push({
      title: "Longest run",
      value: kmText(longestRun.distance_km),
      detail: formatDuration(longestRun.duration_sec),
      date: day(longestRun.start_time),
      activityId: longestRun.id,
    });
  }

  // Biggest running week and month.
  const byWeek = new Map<string, number>();
  const byMonth = new Map<string, number>();
  acts.filter(isRun).forEach((a) => {
    const w = mondayKey(new Date(a.start_time));
    byWeek.set(w, (byWeek.get(w) ?? 0) + a.distance_km);
    const m = a.start_time.slice(0, 7);
    byMonth.set(m, (byMonth.get(m) ?? 0) + a.distance_km);
  });
  const week = maxBy([...byWeek.entries()], ([, km]) => km);
  if (week) out.push({ title: "Biggest run week", value: kmText(week[1]), detail: "week starting", date: week[0] });
  const month = maxBy([...byMonth.entries()], ([, km]) => km);
  if (month) {
    const label = new Date(`${month[0]}-01T00:00:00`).toLocaleDateString("en-BE", { month: "long", year: "numeric" });
    out.push({ title: "Biggest run month", value: kmText(month[1]), detail: label });
  }

  const longestRide = maxBy(acts.filter(isRide), (a) => a.distance_km);
  if (longestRide) {
    out.push({
      title: "Longest ride",
      value: kmText(longestRide.distance_km),
      detail: formatDuration(longestRide.duration_sec),
      date: day(longestRide.start_time),
      activityId: longestRide.id,
    });
  }

  const power = maxBy(acts.filter((a) => isRide(a) && (a.max20_power ?? 0) > 0), (a) => a.max20_power ?? 0);
  if (power) {
    out.push({
      title: "Best 20 min power",
      value: `${Math.round(power.max20_power!)} W`,
      detail: "from the power meter",
      date: day(power.start_time),
      activityId: power.id,
    });
  }

  const longestSwim = maxBy(acts.filter(isSwim), (a) => a.distance_km);
  if (longestSwim) {
    out.push({
      title: "Longest swim",
      value: kmText(longestSwim.distance_km),
      detail: formatDuration(longestSwim.duration_sec),
      date: day(longestSwim.start_time),
      activityId: longestSwim.id,
    });
  }
  return out;
}

// ── Year over year ───────────────────────────────────────────

export interface YearRow {
  label: string;
  values: string[]; // one per year, in the order given
}

export function yearOverYear(years: number[], activities: Activity[], efforts: BestEffort[]): YearRow[] {
  const per = years.map((y) => {
    const acts = forYear(activities, y);
    const t = totals(acts);
    const best = bestEffortsIn(efforts, y);
    const byWeek = new Map<string, number>();
    acts.filter(isRun).forEach((a) => {
      const w = mondayKey(new Date(a.start_time));
      byWeek.set(w, (byWeek.get(w) ?? 0) + a.distance_km);
    });
    const longest = maxBy(acts.filter((a) => isRun(a) && !isTreadmill(a)), (a) => a.distance_km);
    return { t, best, week: Math.max(0, ...byWeek.values()), longest: longest?.distance_km ?? 0 };
  });
  const effort = (m: number) => per.map((p) => (p.best.get(m) ? formatDuration(p.best.get(m)!.seconds) : "--"));
  return [
    { label: "Activities", values: per.map((p) => String(p.t.activities)) },
    { label: "Runs", values: per.map((p) => String(p.t.runs)) },
    { label: "Run distance", values: per.map((p) => `${Math.round(p.t.runKm)} km`) },
    { label: "Longest run", values: per.map((p) => (p.longest ? kmText(p.longest) : "--")) },
    { label: "Biggest run week", values: per.map((p) => (p.week ? kmText(p.week) : "--")) },
    { label: "Fastest 5K", values: effort(5000) },
    { label: "Fastest 10K", values: effort(10000) },
    { label: "Fastest half", values: effort(21097) },
    { label: "Bike time", values: per.map((p) => formatDuration(p.t.rideSeconds)) },
    { label: "Swim distance", values: per.map((p) => `${p.t.swimKm.toFixed(1)} km`) },
    { label: "Strength sessions", values: per.map((p) => String(p.t.strength)) },
  ];
}
