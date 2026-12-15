// Turns the free-text workout strings in planData into structured detail:
// disciplines, volume, pace/power targets, intervals and, for runs, heart-rate
// targets from the lab zones. Everything the plan page shows beyond the raw
// sentence comes from here. The row shape and date parsing live here too, so
// the strength page can walk the plan as well.

import { runZoneByKey, zonesForPace, zoneTypicalPace, type RunZone } from "./athlete";

export type Discipline =
  | "run"
  | "bike"
  | "swim"
  | "strength"
  | "ski"
  | "mobility"
  | "rest"
  | "race"
  | "other";

export interface DisciplineMeta {
  key: Discipline;
  label: string;
  color: string;
}

export const DISCIPLINES: Record<Discipline, DisciplineMeta> = {
  run: { key: "run", label: "Run", color: "#6c8cff" },
  bike: { key: "bike", label: "Bike", color: "#f0a04b" },
  swim: { key: "swim", label: "Swim", color: "#4bc0c0" },
  strength: { key: "strength", label: "Strength", color: "#f0c040" },
  ski: { key: "ski", label: "Ski", color: "#8ac6ff" },
  mobility: { key: "mobility", label: "Mobility", color: "#80cf80" },
  rest: { key: "rest", label: "Rest", color: "#6b6b73" },
  race: { key: "race", label: "Race", color: "#ff6b6b" },
  other: { key: "other", label: "Other", color: "#9aa0a6" },
};

// What a pace is for. Interval and last-km paces only cover part of a run,
// so they must never be read as the pace of the whole run.
export type PaceRole = "interval" | "block" | "finish" | "whole" | "brick" | "race" | "swim";

export interface PaceTarget {
  lo: string;
  hi?: string;
  unit: "km" | "100m";
  role: PaceRole;
  label: string; // "Intervals 4x4min", "Last 6 km", "Brick run", "Run"
}

export interface PowerTarget {
  lo: number;
  hi?: number;
}

export interface Interval {
  reps: number;
  amount: string;
  pace?: PaceTarget;
  tag?: string; // free-form, such as "10s stride every km"
}

// One heart-rate target for part of a run. When it comes with a pace (reps,
// a last-km finish, a brick), the pace leads and the zones are what that pace
// means for heart rate today.
export interface HrTarget {
  label: string;
  zones: RunZone[];
  main: boolean; // the point of the session, vs the easy running around it
  pace?: PaceTarget;
  note?: string;
}

export interface RunDetail {
  hr: HrTarget[];
  jogMin?: number; // easy jog between reps
  // Whole session for runs with reps or a block: an estimate, not a target.
  estimate?: { minutes: number; paceSec: number };
}

export interface Segment {
  discipline: Discipline;
  text: string;
  label: string;
  distanceKm: number;
  durationMin: number;
  intervals: Interval[];
  paces: PaceTarget[];
  run?: RunDetail;
  key?: string; // the short target line a tile shows for this segment
  chipZones?: RunZone[]; // the zone a tile's chip shows (runs only)
}

export interface ParsedWorkout {
  raw: string;
  segments: Segment[];
  disciplines: Discipline[];
  primary: Discipline;
  isRace: boolean;
  isRaceSim: boolean;
  isRest: boolean;
  runKm: number;
  swimKm: number;
  bikeMin: number;
  paceTargets: PaceTarget[];
  powerTargets: PowerTarget[];
  speedTargets: string[];
  intervals: Interval[];
  hrTarget?: string; // an explicit "HR 165-172" in the text (older weeks)
  headline: string;
  sub?: string;
  // A run day's zone at a glance: "Z4" in orange, "Z2" in green. The point
  // of the session (reps, a block), otherwise the zone of the run itself.
  chip?: ZoneChip;
}

export interface ZoneChip {
  label: string;
  color: string;
  title: string; // "Z2 easy · 140–154 bpm"
  bpm: string; // "140–154 bpm"
}

// ── Plan rows ────────────────────────────────────────────────

export const DAY_KEYS = ["Mon", "Tue", "Wed", "Thu", "Fri", "Sat", "Sun"] as const;
export type DayKey = (typeof DAY_KEYS)[number];

export interface TrainingWeek {
  "Week Start": string;
  Phase: string;
  "Week Type": string;
  Mon: string;
  Tue: string;
  Wed: string;
  Thu: string;
  Fri: string;
  Sat: string;
  Sun: string;
  "Total Run km": string | number;
}

// Plan dates are dd/mm/yyyy, read as local midnight.
export function parsePlanDate(value: string): Date | null {
  const parts = (value ?? "").split("/");
  if (parts.length !== 3) return null;
  const [day, month, year] = parts.map((p) => parseInt(p, 10));
  if ([day, month, year].some(Number.isNaN)) return null;
  const d = new Date(year, month - 1, day);
  return Number.isNaN(d.getTime()) ? null : d;
}

// ── Small helpers ────────────────────────────────────────────

// Split on " + " but only at parenthesis depth 0, so "(drills + 6x100m)"
// stays in one piece.
function splitSegments(text: string): string[] {
  const parts: string[] = [];
  let depth = 0;
  let current = "";
  for (let i = 0; i < text.length; i++) {
    const ch = text[i];
    if (ch === "(") depth++;
    if (ch === ")") depth = Math.max(0, depth - 1);
    if (depth === 0 && ch === "+" && text[i - 1] === " " && text[i + 1] === " ") {
      parts.push(current.trim());
      current = "";
      i++; // skip the space after '+'
      continue;
    }
    current += ch;
  }
  if (current.trim()) parts.push(current.trim());
  return parts.filter(Boolean);
}

function stripParens(text: string): string {
  return text.replace(/\([^)]*\)/g, " ").replace(/\s{2,}/g, " ").trim();
}

const PACE_SRC = String.raw`(\d{1,2}:\d{2})(?:\s*-\s*(\d{1,2}:\d{2}))?\s*\/\s*(km|100m)`;
const INTERVAL_SRC = String.raw`(\d+)\s*x\s*(\d+(?:\.\d+)?)\s*(min|s|km|m)\b`;

const INTERVAL_RE = new RegExp(INTERVAL_SRC, "gi");
// Reps with their own pace right after them: "4x4min @ 4:50-5:10 /km".
const INTERVAL_PACE_RE = new RegExp(`${INTERVAL_SRC}(?:\\s*@\\s*${PACE_SRC})?`, "gi");
const STRIDE_RE = /(\d+)\s*x\s*(?:(\d+)\s*s\s*)?strides/gi;
const STRIDE_EVERY_RE = /(\d+)\s*s\s+strides?\s+every\s+km/i;
// A continuous block in a zone: "30 min @ Z3".
const BLOCK_RE = /(\d+)\s*min\s*@\s*Z([1-5])(?:\s+(easy|steady))?\b/i;
// ...or at a pace, which is how quality is run now: "25 min @ 5:25-5:40 /km".
const BLOCK_PACE_RE = new RegExp(String.raw`(\d+)\s*min\s*@\s*` + PACE_SRC, "i");
// A faster finish: "last 8 km @ 6:00-6:15 /km".
const FINISH_RE = new RegExp(String.raw`last\s+(\d+(?:\.\d+)?)\s*km\s*@\s*` + PACE_SRC, "i");
const ZONE_TOKEN_RE = /\bZ([1-5])(?:\s+(easy|steady))?\b/i;
const JOG_RE = /(\d+(?:\.\d+)?)\s*min\s+jog/i;

function stripIntervals(text: string): string {
  return text
    .replace(INTERVAL_RE, " ")
    .replace(STRIDE_RE, " ")
    .replace(/\s{2,}/g, " ");
}

function paceSec(p: string): number {
  const [m, s] = p.split(":").map((n) => parseInt(n, 10));
  return m * 60 + (s || 0);
}

function paceRange(p: PaceTarget): [number, number] {
  const a = paceSec(p.lo);
  const b = p.hi ? paceSec(p.hi) : a;
  return [Math.min(a, b), Math.max(a, b)];
}

function paceMid(p: PaceTarget): number {
  const [a, b] = paceRange(p);
  return (a + b) / 2;
}

function paceText(p: PaceTarget): string {
  return `${p.lo}${p.hi ? "-" + p.hi : ""} /${p.unit}`;
}

// The run zones a pace maps to, from the lab's pace guides.
export function zonesOfPace(p: PaceTarget): RunZone[] {
  const [fast, slow] = paceRange(p);
  return zonesForPace(fast, slow);
}

// "Z1", "Z2 easy" or plain "Z2" (both halves).
function zonesFromToken(num: string, half?: string): RunZone[] {
  if (num !== "2") return [runZoneByKey(num as "1" | "3" | "4" | "5")];
  if (half?.toLowerCase() === "easy") return [runZoneByKey("2a")];
  if (half?.toLowerCase() === "steady") return [runZoneByKey("2b")];
  return [runZoneByKey("2a"), runZoneByKey("2b")];
}

// The plan's words for an effort, read as lab zones.
function zonesFromWords(text: string): RunZone[] | null {
  if (/\brecovery\b/i.test(text)) return [runZoneByKey("1")];
  if (/\bintensive\b/i.test(text)) return [runZoneByKey("3")];
  if (/\b(steady|extensive)\b/i.test(text)) return [runZoneByKey("2b")];
  if (/\b(easy|lsd)\b/i.test(text)) return [runZoneByKey("2a")];
  return null;
}

// "Z2 easy", "Z3–Z4".
export function zonesLabel(zones: RunZone[]): string {
  if (!zones.length) return "";
  if (zones.length === 1) return zones[0].short;
  return `${zones[0].short}–${zones[zones.length - 1].short}`;
}

// "140–154 bpm", "<140 bpm": short enough for a tile.
export function zonesBpm(zones: RunZone[]): string {
  if (!zones.length) return "";
  const lo = Math.min(...zones.map((z) => z.lo));
  const hi = Math.max(...zones.map((z) => z.hi));
  return lo > 0 ? `${lo}–${hi} bpm` : `<${hi} bpm`;
}

// "Z2" (both halves read as Z2), "Z2 steady", "Z3–4"; coloured by the
// hardest zone in it.
function zoneChip(zones: RunZone[]): ZoneChip {
  const first = zones[0];
  const last = zones[zones.length - 1];
  const allZ2 = zones.every((z) => z.zone === 2);
  const label =
    zones.length === 1
      ? first.key === "2a"
        ? "Z2"
        : first.short
      : allZ2
      ? "Z2"
      : `Z${first.zone}–${last.zone}`;
  const color = allZ2 ? first.color : last.color;
  const bpm = zonesBpm(zones).replace(/^</, "under ");
  return { label, color, title: `${zonesLabel(zones)} · ${bpm}`, bpm };
}

function typicalPace(zones: RunZone[]): number {
  return zones.reduce((s, z) => s + zoneTypicalPace(z), 0) / zones.length;
}

// ── Field extraction ─────────────────────────────────────────

function extractDistanceKm(segment: string): number {
  const clean = stripIntervals(stripParens(segment));

  // "12 km", "4-5 km" (take the upper bound); never "km/h".
  const km = clean.match(/(\d+(?:\.\d+)?)(?:\s*-\s*(\d+(?:\.\d+)?))?\s*km(?!\s*\/)/i);
  if (km) return parseFloat(km[2] ?? km[1]);

  // "800 m" — but not "min".
  const m = clean.match(/(\d{2,4})\s*m(?![a-z/])/i);
  if (m) return parseFloat(m[1]) / 1000;

  return 0;
}

function extractDurationMin(segment: string): number {
  const clean = stripIntervals(stripParens(segment));

  const h = clean.match(/(\d+(?:\.\d+)?)(?:\s*-\s*(\d+(?:\.\d+)?))?\s*h\b/i);
  if (h) return parseFloat(h[2] ?? h[1]) * 60;

  const min = clean.match(/(\d+(?:\.\d+)?)(?:\s*-\s*(\d+(?:\.\d+)?))?\s*min\b/i);
  if (min) return parseFloat(min[2] ?? min[1]);

  return 0;
}

function extractPaces(text: string, role: PaceRole, label: string): PaceTarget[] {
  const out: PaceTarget[] = [];
  const re = new RegExp(PACE_SRC, "gi");
  let m: RegExpExecArray | null;
  while ((m = re.exec(text)) !== null) {
    const unit = m[3].toLowerCase() as "km" | "100m";
    out.push({ lo: m[1], hi: m[2], unit, role: unit === "100m" ? "swim" : role, label: unit === "100m" ? "Swim" : label });
  }
  return out;
}

function extractPower(text: string): PowerTarget[] {
  const out: PowerTarget[] = [];
  const re = /(\d{2,3})(?:\s*-\s*(\d{2,3}))?\s*W\b/g;
  let m: RegExpExecArray | null;
  while ((m = re.exec(text)) !== null) {
    out.push({ lo: parseInt(m[1], 10), hi: m[2] ? parseInt(m[2], 10) : undefined });
  }
  return out;
}

function extractSpeeds(text: string): string[] {
  const out: string[] = [];
  const re = /(\d+(?:\.\d+)?\s*-\s*\d+(?:\.\d+)?|\d+(?:\.\d+)?)\s*km\s*\/\s*h/gi;
  let m: RegExpExecArray | null;
  while ((m = re.exec(text)) !== null) out.push(`${m[1].replace(/\s/g, "")} km/h`);
  return out;
}

function extractHr(text: string): string | undefined {
  const m = text.match(/HR\s*(\d{2,3})\s*-\s*(\d{2,3})/i);
  return m ? `${m[1]}-${m[2]} bpm` : undefined;
}

// Reps (with their own pace when one follows them) and strides, in order.
// Each rep pace is returned once, so a segment's other paces can be told
// apart: what's left over is the pace of the whole run (or the brick).
function extractIntervals(text: string): { intervals: Interval[]; rest: string } {
  const intervals: Interval[] = [];
  let rest = text;

  // Strides first, blanked out, so "4x20s strides" isn't also a bare "4x20s".
  const strides: Interval[] = [];
  let m: RegExpExecArray | null;
  const str = new RegExp(STRIDE_RE.source, "gi");
  while ((m = str.exec(text)) !== null) {
    strides.push({ reps: parseInt(m[1], 10), amount: m[2] ? `${m[2]}s strides` : "strides" });
  }
  rest = rest.replace(new RegExp(STRIDE_RE.source, "gi"), " ");

  const ivl = new RegExp(INTERVAL_PACE_RE.source, "gi");
  const withoutStrides = rest;
  while ((m = ivl.exec(withoutStrides)) !== null) {
    const amount = `${m[2]}${m[3].toLowerCase()}`;
    const reps = parseInt(m[1], 10);
    const interval: Interval = { reps, amount };
    if (m[4]) {
      const unit = m[6].toLowerCase() as "km" | "100m";
      interval.pace = {
        lo: m[4],
        hi: m[5],
        unit,
        role: "interval",
        label: `Intervals ${reps}x${amount}`,
      };
      rest = rest.replace(m[0], " ");
    }
    intervals.push(interval);
  }

  const every = text.match(STRIDE_EVERY_RE);
  if (every) strides.push({ reps: 0, amount: "", tag: `${every[1]}s stride every km` });

  return { intervals: [...intervals, ...strides], rest };
}

// ── Classification ───────────────────────────────────────────

const LEAD_RE =
  /^\s*(?:RACE(?:\s+SIM)?:\s*)?(?:Long\s+|Brick\s+)?(Run|Bike|Swim|Strength|Ski)\b/i;
const ANY_RE = /\b(Run|Bike|Swim|Strength|Ski)\b/i;

// Real races are flagged with an uppercase "RACE:" / "RACE SIM:" marker.
// Lowercase "race effort" / "race watts" are just intensity cues.
const RACE_MARKER = /\bRACE:/;
const RACE_SIM_MARKER = /\bRACE\s+SIM:/;

// A run prescribed only in minutes (brick runs, shakeouts) still adds volume;
// the plan's own weekly totals count it at roughly easy pace, unless the
// text gives a pace or a zone that says otherwise.
const EASY_PACE_MIN_PER_KM = 6.5;

function classify(segment: string): Discipline {
  const lead = segment.match(LEAD_RE);
  if (lead) return lead[1].toLowerCase() as Discipline;

  if (RACE_MARKER.test(segment) || RACE_SIM_MARKER.test(segment)) return "race";

  const any = segment.match(ANY_RE);
  if (any) return any[1].toLowerCase() as Discipline;

  if (/^\s*off\b|\brest\b/i.test(segment)) return "rest";
  // Strides and sprints belong to the run they follow, not to another sport.
  if (/\bstrides\b|\bsprints\b/i.test(segment)) return "run";
  if (/mobility|walk|\bbands\b/i.test(segment)) return "mobility";
  return "other";
}

// Short tile label: drop parentheticals and anything after a dash or comma.
function shortLabel(segment: string, discipline: Discipline): string {
  const stripped = stripParens(segment);
  const dashParts = stripped.split(/\s+-\s+/);
  let s = dashParts[0];

  // "Travel to Knokke - Swim 1.5 km Easy" should read as the swim, not the
  // travel. Races keep their own name, which never mentions a sport.
  if (discipline !== "race" && !ANY_RE.test(s)) {
    const better = dashParts.find((p) => ANY_RE.test(p));
    if (better) s = better;
  }

  s = s.split(/\.\s+/)[0];
  s = s.split(/,\s+/)[0];
  s = s.split(/\s+@\s+/)[0];
  return s.trim().replace(/[.!]$/, "");
}

// "3x10min", but "6x strides" reads better with the space.
export function formatInterval(i: Interval): string {
  if (i.tag) return i.tag;
  return /^\d/.test(i.amount) ? `${i.reps}x${i.amount}` : `${i.reps}x ${i.amount}`;
}

// ── Runs: what each part is for ──────────────────────────────

interface RunParse {
  intervals: Interval[];
  paces: PaceTarget[];
  run?: RunDetail;
  key?: string;
  paceForKm?: number; // sec/km to turn minutes into km
  chipZones?: RunZone[];
}

function parseRun(text: string, distanceKm: number, isBrick: boolean): RunParse {
  const { intervals, rest: afterReps } = extractIntervals(text);
  const repPaces = intervals.filter((i) => i.pace).map((i) => i.pace!);

  // A strides-only segment ("4x20s strides") belongs to the run before it.
  if (!ANY_RE.test(text) && /\bstrides\b|\bsprints\b/i.test(text)) {
    return { intervals, paces: [], key: intervals.map(formatInterval).join(", ") || undefined };
  }

  let rest = afterReps;
  const finishMatch = rest.match(FINISH_RE);
  const finish: PaceTarget | undefined = finishMatch
    ? {
        lo: finishMatch[2],
        hi: finishMatch[3],
        unit: "km",
        role: "finish",
        label: `Last ${finishMatch[1]} km`,
      }
    : undefined;
  if (finishMatch) rest = rest.replace(finishMatch[0], " ");

  const blockPaceMatch = rest.match(BLOCK_PACE_RE);
  if (blockPaceMatch) rest = rest.replace(blockPaceMatch[0], " ");

  const wholePaces = extractPaces(rest, isBrick ? "brick" : "whole", isBrick ? "Brick run" : "Run");
  const whole = wholePaces.find((p) => p.unit === "km");

  const blockMatch = text.match(BLOCK_RE);
  const blockPace: PaceTarget | undefined = blockPaceMatch
    ? {
        lo: blockPaceMatch[2],
        hi: blockPaceMatch[3],
        unit: "km",
        role: "block",
        label: `${blockPaceMatch[1]} min block`,
      }
    : undefined;
  const block = blockPaceMatch
    ? { minutes: parseInt(blockPaceMatch[1], 10), zones: zonesOfPace(blockPace!), pace: blockPace }
    : blockMatch
    ? { minutes: parseInt(blockMatch[1], 10), zones: zonesFromToken(blockMatch[2], blockMatch[3]), pace: undefined }
    : undefined;

  const tokenText = blockMatch ? text.replace(blockMatch[0], " ") : text;
  const token = tokenText.match(ZONE_TOKEN_RE);
  const named = token ? zonesFromToken(token[1], token[2]) : zonesFromWords(stripParens(tokenText)) ?? zonesFromWords(tokenText);
  const easy = named ?? [runZoneByKey("2a")];

  const jog = text.match(JOG_RE);
  const jogEach = jog ? parseFloat(jog[1]) : 0;

  const hr: HrTarget[] = [];
  if (repPaces.length) {
    repPaces
      .filter((p) => p.unit === "km")
      .forEach((p) => hr.push({ label: p.label, zones: zonesOfPace(p), main: true, pace: p }));
    hr.push({ label: "Rest of the run", zones: easy, main: false });
  } else if (block) {
    const every = intervals.find((i) => i.tag);
    hr.push({
      label: `${block.minutes} min block`,
      zones: block.zones,
      main: true,
      pace: block.pace,
      note: every ? every.tag : undefined,
    });
    hr.push({ label: "Warm-up and cool-down", zones: easy, main: false });
  } else {
    const zones = named ?? (whole ? zonesOfPace(whole) : easy);
    hr.push({ label: isBrick ? "Brick run" : "Run", zones, main: !finish, pace: whole });
  }
  if (finish) hr.push({ label: finish.label, zones: zonesOfPace(finish), main: true, pace: finish });

  // The whole session, for reps or a block: reps at their pace, jogs at
  // recovery pace, everything else at the easy pace.
  let estimate: RunDetail["estimate"];
  if ((repPaces.length || block) && distanceKm > 0) {
    let mainMin = 0;
    let mainKm = 0;
    let jogMin = 0;
    intervals.forEach((i) => {
      if (!i.pace || i.pace.unit !== "km") return;
      const pace = paceMid(i.pace);
      const n = parseFloat(i.amount);
      const unit = i.amount.replace(/^[\d.]+/, "");
      const min = unit === "min" ? i.reps * n : unit === "s" ? (i.reps * n) / 60 : 0;
      const km = unit === "km" ? i.reps * n : unit === "m" ? (i.reps * n) / 1000 : (min * 60) / pace;
      mainMin += min || (km * pace) / 60;
      mainKm += km;
      jogMin += Math.max(0, i.reps - 1) * jogEach;
    });
    if (block) {
      mainMin += block.minutes;
      mainKm += (block.minutes * 60) / (block.pace ? paceMid(block.pace) : typicalPace(block.zones));
    }
    const jogKm = (jogMin * 60) / zoneTypicalPace(runZoneByKey("1"));
    const restKm = Math.max(0, distanceKm - mainKm - jogKm);
    const minutes = mainMin + jogMin + (restKm * typicalPace(easy)) / 60;
    estimate = { minutes, paceSec: (minutes * 60) / distanceKm };
  }

  // The tile line: the point of the session first.
  let key: string | undefined;
  if (repPaces.length) {
    key = intervals
      .filter((i) => i.pace)
      .map((i) => `${formatInterval(i)} @ ${paceText(i.pace!)}`)
      .join(", ");
  } else if (block) {
    key = block.pace ? `${block.minutes} min @ ${paceText(block.pace)}` : `${block.minutes} min block`;
  } else if (finish) {
    key = `last ${finish.label.replace(/^Last /, "")} @ ${paceText(finish)}`;
  } else if (whole) {
    key = `@ ${paceText(whole)}`;
  } else if (intervals.length) {
    key = intervals.map(formatInterval).join(", ");
  }

  const paces = [...repPaces, ...(block?.pace ? [block.pace] : []), ...(finish ? [finish] : []), ...wholePaces];
  const paceForKm = whole ? paceMid(whole) : named && named[0].key !== "2a" ? typicalPace(named) : undefined;

  const chipZones = repPaces.length
    ? zonesOfPace(repPaces[0])
    : block
    ? block.zones
    : named ?? (whole ? zonesOfPace(whole) : easy);

  return {
    intervals,
    paces,
    run: { hr, jogMin: jogEach || undefined, estimate },
    key,
    paceForKm,
    chipZones: chipZones.length ? chipZones : undefined,
  };
}

// ── Public API ───────────────────────────────────────────────

export function parseWorkout(raw: string): ParsedWorkout {
  const text = (raw ?? "").trim();
  const isRaceSim = RACE_SIM_MARKER.test(text);
  const isRace = RACE_MARKER.test(text) && !isRaceSim;

  const segments: Segment[] = splitSegments(text).map((s) => {
    const discipline = classify(s);
    const isRaceSegment = discipline === "race";
    const durationMin = isRaceSegment ? 0 : extractDurationMin(s);
    let distanceKm = isRaceSegment ? 0 : extractDistanceKm(s);
    const label = shortLabel(s, discipline);

    let intervals: Interval[] = [];
    let paces: PaceTarget[] = [];
    let run: RunDetail | undefined;
    let key: string | undefined;
    let chipZones: RunZone[] | undefined;

    if (discipline === "run") {
      const isBrick = /^\s*Brick\s+Run\b/i.test(s);
      const parsed = parseRun(s, distanceKm, isBrick);
      ({ intervals, paces, run, key, chipZones } = parsed);
      if (distanceKm === 0 && durationMin > 0) {
        distanceKm = parsed.paceForKm
          ? (durationMin * 60) / parsed.paceForKm
          : durationMin / EASY_PACE_MIN_PER_KM;
      }
    } else if (isRaceSegment) {
      // "RACE: IRONMAN Knokke - bike @ 155-170 W, run @ 6:20-6:40 /km".
      paces = extractPaces(s, "race", "Race run");
      const runPace = paces.find((p) => p.unit === "km");
      if (runPace) run = { hr: [{ label: "Race run", zones: zonesOfPace(runPace), main: true, pace: runPace }] };
      const power = extractPower(s)[0];
      key = runPace ? `@ ${paceText(runPace)}` : power ? `@ ${power.lo}${power.hi ? "-" + power.hi : ""} W` : undefined;
    } else {
      const parsed = extractIntervals(s);
      intervals = parsed.intervals;
      const swimReps = intervals.filter((i) => i.pace);
      paces = [...swimReps.map((i) => i.pace!), ...extractPaces(parsed.rest, "whole", label)];
      if (discipline === "swim") {
        const whole = paces.find((p) => p.role === "swim");
        key = swimReps.length
          ? swimReps.map((i) => `${formatInterval(i)} @ ${paceText(i.pace!)}`).join(", ")
          : whole
          ? `@ ${paceText(whole)}`
          : intervals.length
          ? intervals.map(formatInterval).join(", ")
          : undefined;
      } else if (discipline === "bike") {
        const power = extractPower(s)[0];
        const bits = [
          intervals.length ? intervals.map(formatInterval).join(", ") : "",
          power ? `@ ${power.lo}${power.hi ? "-" + power.hi : ""} W` : "",
        ].filter(Boolean);
        key = bits.join(" · ") || undefined;
      }
    }

    return { discipline, text: s, label, distanceKm, durationMin, intervals, paces, run, key, chipZones };
  });

  const disciplines = [...new Set(segments.map((s) => s.discipline))];
  const isRest =
    segments.length > 0 && segments.every((s) => s.discipline === "rest");

  const sum = (d: Discipline, field: "distanceKm" | "durationMin") =>
    segments
      .filter((s) => s.discipline === d)
      .reduce((acc, s) => acc + s[field], 0);

  // The tile is coloured by its primary discipline, and titled by its first
  // segment — so those two must agree. A race always wins.
  const primary: Discipline = disciplines.includes("race")
    ? "race"
    : segments[0]?.discipline ?? "other";

  const lead = segments[0];
  const headline = lead ? lead.label : text;

  // The tile's second line: the lead session's own target (reps with their
  // pace, a zone block, watts on a ride), then what else the day holds.
  const subBits: string[] = [];
  if (lead?.key) subBits.push(lead.key);

  const tileLabel = (s: Segment) => s.label.replace(/^Strength Day\s+/i, "Strength ");
  const isAddOn = (s: Segment) => s.discipline === "strength" || s.discipline === "mobility";
  const rest = segments.slice(1);
  const others = rest.filter((s) => !isAddOn(s));
  const addOns = rest.filter(isAddOn);
  if (!subBits.length && others.length) {
    subBits.push(others.map((s) => s.label).join(" + "));
  } else {
    // More of the same sport (strides after a run) adds its own detail; a
    // second sport (a brick run after the ride) gets named.
    others.filter((s) => s.discipline === primary).forEach((s) => subBits.push(s.key ?? s.label));
    const extra = others.filter((s) => s.discipline !== primary);
    if (extra.length) subBits.push(extra.map((s) => `+ ${s.label}`).join(" "));
  }
  if (addOns.length) {
    subBits.push(addOns.map((s) => `+ ${tileLabel(s)}`).join(" "));
  }

  return {
    raw: text,
    segments,
    disciplines,
    primary,
    isRace,
    isRaceSim,
    isRest,
    runKm: sum("run", "distanceKm"),
    swimKm: sum("swim", "distanceKm"),
    bikeMin: sum("bike", "durationMin"),
    paceTargets: segments.flatMap((s) => s.paces),
    powerTargets: extractPower(text),
    speedTargets: extractSpeeds(text),
    intervals: segments.flatMap((s) => s.intervals),
    hrTarget: extractHr(text),
    headline,
    sub: subBits.join(" · ") || undefined,
    chip: lead?.chipZones ? zoneChip(lead.chipZones) : undefined,
  };
}

// Race name, for the plan overview ("RACE: IRONMAN Knokke - bike @ ...").
export function raceName(raw: string): string {
  const m = raw.match(/RACE(?:\s+SIM)?:\s*(.+)/i);
  if (!m) return raw;
  return m[1].split(/\s+-\s+/)[0].split(/,\s+/)[0].trim().replace(/[.!]$/, "");
}
