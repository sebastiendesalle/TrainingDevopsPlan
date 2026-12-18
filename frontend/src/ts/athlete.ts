// Athlete profile. These are the numbers every derived metric keys off, so
// keep them here rather than scattered as literals. Update after a new lab
// test, or when Garmin's numbers change.

export const ATHLETE = {
  maxHr: 194, // lab test, 2 Dec 2026 (reached at 14.5 km/h)
  restHr: 47, // Garmin, usually 45–49
  weightKg: 82, // lab test, 2 Dec 2026
  ftpWatts: 220, // FTP test, 17 Dec 2026 (see FTP_TESTS); was 238, Garmin's estimate from 2 Jul
};

// ── Cycling FTP tests ────────────────────────────────────────
// The plan's test is 20 min all-out, FTP = 0.95 × average. When a test
// doesn't go to script (started too hard, stopped early), Garmin's "best
// 20 min" picks up warm-up minutes and the sum comes out too low, so the
// result is worked out from the real effort and recorded here. Newest last;
// ATHLETE.ftpWatts follows the newest.

export interface FtpTest {
  date: string; // YYYY-MM-DD, the ride's day
  minutes: number; // how long the all-out effort really lasted
  watts: number; // its average power
  ftp: number; // the FTP it gives
  note: string;
}

export const FTP_TESTS: FtpTest[] = [
  {
    date: "2026-12-17",
    minutes: 15,
    watts: 239,
    ftp: 220,
    note: "went out at 306 W and held 15 of the 20 minutes; 15 min is about 7% above FTP",
  },
];

export function ftpTestOn(day: string): FtpTest | undefined {
  return FTP_TESTS.find((t) => t.date === day);
}

// ── Running lab test ─────────────────────────────────────────
// Lactate step test (7 km/h, +1.5 km/h every 5 min, to exhaustion) and
// OnTracx impact screening at Golazo Energy Antwerp, 2 Dec 2026. The
// running heart-rate zones, thresholds and pace guides all come from here.

export const LAB_TEST = {
  date: "2026-12-02",
  place: "Golazo Energy Antwerp",
  aerobic: { hr: 157, kmh: 9.4, lactate: 2.4 }, // aerobic threshold (AeT)
  anaerobic: { hr: 176, kmh: 12.0, lactate: 4.8 }, // anaerobic threshold (AnT)
  max: { hr: 194, kmh: 14.5, lactate: 11.0 },
  aerobicGoalPct: 80, // the coach's target: AeT at ~80% of max speed
};

// Outdoors your heart rate runs lower than in the lab at the same pace:
// 5:00 /km gave 176 bpm on the treadmill (18 °C, no air moving, 5-minute
// steps) and 166–170 outdoors, both before the test (17 Nov) and after it
// (8, 11 and 15 Dec). So quality is run by pace, and the app shows what
// heart rate to expect outdoors for a pace-led session.
export const OUTDOOR_HR_OFFSET = 9;

// Percent of the test's top speed, the way the lab reports thresholds.
export function pctOfMaxSpeed(kmh: number): number {
  return (kmh / LAB_TEST.max.kmh) * 100;
}

// OnTracx impact per speed: g per step for each leg, steps per minute.
// The report printed 120 spm at 7 km/h; the real cadence there is about 170,
// so that row uses 170 and every load figure is worked out from it.
export interface ImpactRow {
  kmh: number;
  left: number;
  right: number;
  spm: number;
  corrected?: boolean;
}

export const ONTRACX = {
  tolerance: "Medium",
  impact: "Low",
  weeklyBuildMaxPct: 23, // the screening's ceiling, vs the previous 3 weeks' average
  rows: [
    { kmh: 7.0, left: 3.3, right: 3.1, spm: 170, corrected: true },
    { kmh: 8.5, left: 3.9, right: 3.4, spm: 172 },
    { kmh: 10.0, left: 4.7, right: 4.3, spm: 177 },
    { kmh: 11.5, left: 5.6, right: 4.7, spm: 180 },
    { kmh: 13.0, left: 6.7, right: 5.2, spm: 184 },
    { kmh: 14.5, left: 7.6, right: 6.2, spm: 190 },
  ] as ImpactRow[],
};

// Impact load (g) per km: average g per step × steps per minute × minutes per km.
export function impactPerKm(r: ImpactRow): number {
  return ((r.left + r.right) / 2) * r.spm * (60 / r.kmh);
}

// How much harder the left leg lands, as OnTracx reports it.
export function leftRightPct(r: ImpactRow): number {
  return ((r.left - r.right) / ((r.left + r.right) / 2)) * 100;
}

// ── Running heart-rate zones (lab) ───────────────────────────
// Zone 2 has two halves, as the coach explained: easy (long slow runs) and
// steady (extensive). Both count as zone 2. Bounds are bpm, from lo up to
// (not including) hi; pace guides are sec/km, 0 meaning open-ended.

export type RunZoneKey = "1" | "2a" | "2b" | "3" | "4" | "5";

export interface RunZone {
  key: RunZoneKey;
  zone: number;
  short: string; // "Z2 easy"
  label: string; // "Easy (LSD)"
  lab: string; // the lab report's name
  color: string;
  lo: number;
  hi: number;
  fast: number;
  slow: number;
}

export const RUN_ZONES: RunZone[] = [
  { key: "1", zone: 1, short: "Z1", label: "Recovery", lab: "Herstel", color: "#8ac6ff", lo: 0, hi: 140, fast: 440, slow: 0 },
  { key: "2a", zone: 2, short: "Z2 easy", label: "Long slow (LSD)", lab: "Lange trage duurloop", color: "#80cf80", lo: 140, hi: 154, fast: 391, slow: 440 },
  { key: "2b", zone: 2, short: "Z2 steady", label: "Extensive", lab: "Extensieve duur", color: "#c4d65c", lo: 154, hi: 162, fast: 352, slow: 391 },
  { key: "3", zone: 3, short: "Z3", label: "Intensive", lab: "Intensieve duur", color: "#f0c040", lo: 162, hi: 171, fast: 315, slow: 352 },
  { key: "4", zone: 4, short: "Z4", label: "Tempo-interval", lab: "Tempo-interval", color: "#ff8c42", lo: 171, hi: 181, fast: 282, slow: 315 },
  { key: "5", zone: 5, short: "Z5", label: "VO2 max", lab: "VO2 max", color: "#ff6b6b", lo: 181, hi: ATHLETE.maxHr, fast: 254, slow: 282 },
];

// Faster than VO2 max there's no steady heart rate, only pace.
export const SPEED_ONLY_ZONES: { label: string; lab: string; fast: number; slow: number }[] = [
  { label: "Anaerobic capacity", lab: "Anaerobe capaciteit", fast: 200, slow: 254 },
  { label: "Neuromuscular power", lab: "Neuromusculaire power", fast: 0, slow: 200 },
];

export function runZoneByKey(key: RunZoneKey): RunZone {
  return RUN_ZONES.find((z) => z.key === key)!;
}

// A typical pace inside the zone, for turning minutes into km.
export function zoneTypicalPace(z: RunZone): number {
  if (!z.slow) return z.fast + 10; // recovery: just slower than 7:20
  if (!z.fast) return z.slow;
  return (z.fast + z.slow) / 2;
}

// The zones whose pace guide overlaps a pace range (sec/km), fastest last.
export function zonesForPace(fastSec: number, slowSec: number): RunZone[] {
  return RUN_ZONES.filter((z) => {
    const zFast = z.fast || 0;
    const zSlow = z.slow || Infinity;
    // Touching edges (5:15 is both Z3's fast end and Z4's slow end) only
    // count when the whole range is that single pace.
    const overlaps = fastSec < zSlow && slowSec > zFast;
    const onEdge = fastSec === slowSec && fastSec >= zFast && fastSec <= zSlow;
    return overlaps || onEdge;
  });
}

export function wattsPerKg(watts = ATHLETE.ftpWatts): number {
  return watts / ATHLETE.weightKg;
}

// Garmin's cycling FTP rating bands (males, W/kg).
const FTP_RATINGS: { label: string; min: number; color: string }[] = [
  { label: "Superior", min: 5.04, color: "#a78bfa" },
  { label: "Excellent", min: 3.93, color: "#60aaff" },
  { label: "Good", min: 2.79, color: "#80cf80" },
  { label: "Fair", min: 2.23, color: "#f0a04b" },
  { label: "Untrained", min: 0, color: "#ff6b6b" },
];

export function ftpRating(wkg = wattsPerKg()): { label: string; color: string } {
  const band = FTP_RATINGS.find((r) => wkg >= r.min);
  return band ?? FTP_RATINGS[FTP_RATINGS.length - 1];
}

// Coggan cycling power zones, as a fraction of FTP.
export interface PowerZone {
  zone: number;
  label: string;
  color: string;
  loPct: number;
  hiPct: number;
}

export const POWER_ZONES: PowerZone[] = [
  { zone: 1, label: "Active recovery", color: "#8ac6ff", loPct: 0, hiPct: 0.55 },
  { zone: 2, label: "Endurance", color: "#80cf80", loPct: 0.55, hiPct: 0.75 },
  { zone: 3, label: "Tempo", color: "#f0c040", loPct: 0.75, hiPct: 0.9 },
  { zone: 4, label: "Threshold", color: "#f0a04b", loPct: 0.9, hiPct: 1.05 },
  { zone: 5, label: "VO2 max", color: "#ff8a5b", loPct: 1.05, hiPct: 1.2 },
  { zone: 6, label: "Anaerobic", color: "#ff6b6b", loPct: 1.2, hiPct: 1.5 },
  { zone: 7, label: "Neuromuscular", color: "#e0729b", loPct: 1.5, hiPct: 99 },
];

export function powerZoneFor(watts: number): PowerZone {
  const pct = watts / ATHLETE.ftpWatts;
  return (
    POWER_ZONES.find((z) => pct >= z.loPct && pct < z.hiPct) ??
    POWER_ZONES[POWER_ZONES.length - 1]
  );
}

export function pctOfFtp(watts: number): number {
  return (watts / ATHLETE.ftpWatts) * 100;
}
