import "../css/style.css";
import "../css/log.css";
import "./pageTop";
import {
  Chart,
  LineController,
  LineElement,
  PointElement,
  LinearScale,
  CategoryScale,
  Tooltip,
  Filler,
  type ChartDataset,
  type TooltipItem,
} from "chart.js";
import {
  type Activity,
  type HrZone,
  type Lap,
  sportConfig,
  normalizeType,
  formatDuration,
  formatSpeedForType,
  speedMetricLabel,
  formatClock,
  paceMinPerKm,
  paceSecPerKm,
  trimp,
  estimateCalories,
  hrZoneFor,
  zoneHrText,
  isTreadmill,
  ZONES,
  mondayKey,
  shortDate,
  isoDay,
  addDays,
} from "./activityMetrics";
import { ATHLETE, ftpTestOn, LAB_TEST, pctOfFtp, powerZoneFor } from "./athlete";
import { loadActivities, loadLaps, loadStreams } from "./dataSource";
import { findHardParts, type HardPart } from "./hardParts";
import { renderRunCharts } from "./runCharts";
import { planData } from "./planData";
import {
  DAY_KEYS,
  parsePlanDate,
  parseWorkout,
  formatInterval,
  zonesLabel,
  type TrainingWeek,
} from "./planParser";

Chart.register(
  LineController,
  LineElement,
  PointElement,
  LinearScale,
  CategoryScale,
  Tooltip,
  Filler
);

const KNOWN_FILTERS = [
  "running",
  "lap_swimming",
  "paddelball",
  "cycling",
  "multi_sport",
  "hiking",
];

const BEST_EFFORT_DISTANCES: { label: string; km: number }[] = [
  { label: "5k", km: 5 },
  { label: "10k", km: 10 },
  { label: "21k", km: 21.0975 },
  { label: "42k", km: 42.195 },
];

const statusContainer = document.getElementById("status-container")!;
const tableBody = document.getElementById("activities-tbody")!;
const summaryChips = document.getElementById("summary-chips")!;
const drawer = document.getElementById("activity-drawer")!;
const drawerBody = document.getElementById("drawer-body")!;
const drawerBackdrop = document.getElementById("drawer-backdrop")!;
const drawerClose = document.getElementById("drawer-close")!;

let allActivities: Activity[] = [];
let activeFilter = "all";
let sortColumn = "date";
let sortDirection: "asc" | "desc" = "desc";
let drawerChart: Chart | null = null;
let drawerHideTimer: number | undefined;

// What the plan said for each day, so a logged activity can show it.
const plannedByDay = new Map<string, string>();
for (const row of (planData as { MainPlan: TrainingWeek[] }).MainPlan) {
  const start = parsePlanDate(row["Week Start"]);
  if (!start) continue;
  DAY_KEYS.forEach((key, i) => plannedByDay.set(isoDay(addDays(start, i)), row[key]));
}

// ── PRs ──────────────────────────────────────────────────────

interface PRs {
  longestDistance: Map<string, number>;
  fastestPace: Map<string, number>;
  longestDuration: Map<string, number>;
  bestEfforts: Map<string, number>;
}

let prs: PRs = {
  longestDistance: new Map(),
  fastestPace: new Map(),
  longestDuration: new Map(),
  bestEfforts: new Map(),
};

function computePRs(activities: Activity[]): PRs {
  const distanceMax = new Map<string, { id: number; val: number }>();
  const speedMax = new Map<string, { id: number; val: number }>();
  const durationMax = new Map<string, { id: number; val: number }>();
  const bestEfforts = new Map<string, { id: number; val: number }>();

  activities.forEach((a) => {
    const type = normalizeType(a.type);
    const mode = sportConfig(type).mode;

    if (a.distance_km > 0) {
      const cur = distanceMax.get(type);
      if (!cur || a.distance_km > cur.val)
        distanceMax.set(type, { id: a.id, val: a.distance_km });
    }
    if (a.avg_speed > 0 && mode !== "none") {
      const cur = speedMax.get(type);
      if (!cur || a.avg_speed > cur.val)
        speedMax.set(type, { id: a.id, val: a.avg_speed });
    }
    if (a.duration_sec > 0) {
      const cur = durationMax.get(type);
      if (!cur || a.duration_sec > cur.val)
        durationMax.set(type, { id: a.id, val: a.duration_sec });
    }
    if (type === "running" && a.avg_speed > 0) {
      BEST_EFFORT_DISTANCES.forEach(({ label, km }) => {
        if (a.distance_km >= km) {
          const cur = bestEfforts.get(label);
          if (!cur || a.avg_speed > cur.val)
            bestEfforts.set(label, { id: a.id, val: a.avg_speed });
        }
      });
    }
  });

  const toIdMap = (m: Map<string, { id: number; val: number }>) =>
    new Map([...m.entries()].map(([k, v]) => [k, v.id]));

  return {
    longestDistance: toIdMap(distanceMax),
    fastestPace: toIdMap(speedMax),
    longestDuration: toIdMap(durationMax),
    bestEfforts: toIdMap(bestEfforts),
  };
}

// ── Table ────────────────────────────────────────────────────

function sportPill(type: string): string {
  const cfg = sportConfig(type);
  return `<span class="sport-pill"><span class="sport-dot" style="background-color:${cfg.color}"></span>${cfg.label}</span>`;
}

function effortBar(value: number, max: number): string {
  const pct = max > 0 ? Math.min(100, Math.round((value / max) * 100)) : 0;
  return `<span class="effort-cell"><span class="effort-track"><span class="effort-fill" style="width:${pct}%"></span></span><span class="effort-num">${Math.round(
    value
  )}</span></span>`;
}

function renderActivities(activities: Activity[]) {
  tableBody.innerHTML = "";
  const maxEffort = Math.max(1, ...activities.map((a) => trimp(a)));

  activities.forEach((activity) => {
    const type = normalizeType(activity.type);
    const row = document.createElement("tr");
    row.className = "activity-row";
    row.dataset.id = String(activity.id);
    row.tabIndex = 0;

    const speedDisplay = formatSpeedForType(activity.avg_speed, type);
    const runZone = type === "running" ? hrZoneFor(activity.avg_hr) : null;
    const hr = activity.avg_hr
      ? `${
          runZone
            ? `<span class="zt-dot" style="background-color:${runZone.color}" title="${runZone.short} · ${zoneHrText(runZone)}"></span>`
            : ""
        }${activity.avg_hr} bpm`
      : "--";

    const isDistancePR = prs.longestDistance.get(type) === activity.id;
    const isPacePR = prs.fastestPace.get(type) === activity.id;
    const isDurationPR = prs.longestDuration.get(type) === activity.id;

    const effortBadges = BEST_EFFORT_DISTANCES.filter(
      ({ label }) => prs.bestEfforts.get(label) === activity.id
    )
      .map(
        ({ label }) =>
          `<span class="pr-badge effort" title="Fastest ${label} effort">${label}</span>`
      )
      .join(" ");

    const distanceCell = `${
      activity.distance_km > 0 ? activity.distance_km.toFixed(2) + " km" : "--"
    }${isDistancePR ? " " + prBadge("Longest " + type) : ""}${
      effortBadges ? " " + effortBadges : ""
    }`;
    const paceCell = `${speedDisplay}${
      isPacePR ? " " + prBadge("Best pace/speed for " + type) : ""
    }`;
    const durationCell = `${formatDuration(activity.duration_sec)}${
      isDurationPR ? " " + prBadge("Longest duration for " + type) : ""
    }`;

    row.innerHTML = `
      <td>${new Date(activity.start_time).toLocaleDateString("en-BE", {
        year: "2-digit",
        month: "short",
        day: "numeric",
      })}</td>
      <td>${sportPill(type)}</td>
      <td>${distanceCell}</td>
      <td>${durationCell}</td>
      <td>${paceCell}</td>
      <td>${hr}</td>
      <td>${effortBar(trimp(activity), maxEffort)}</td>
    `;
    row.addEventListener("click", () => openDrawer(activity));
    row.addEventListener("keydown", (e) => {
      if (e.key === "Enter") openDrawer(activity);
    });
    tableBody.appendChild(row);
  });
}

function prBadge(title: string, label = "PR"): string {
  return `<span class="pr-badge" title="${title}">${label}</span>`;
}

function renderSummaryChips(activities: Activity[]) {
  const count = activities.length;
  const dist = activities.reduce((s, a) => s + a.distance_km, 0);
  const time = activities.reduce((s, a) => s + a.duration_sec, 0);
  const effort = activities.reduce((s, a) => s + trimp(a), 0);

  summaryChips.innerHTML = `
    <div class="stat-chip"><div class="k">Activities</div><div class="v">${count}</div></div>
    <div class="stat-chip"><div class="k">Distance</div><div class="v">${dist.toFixed(
      0
    )} km</div></div>
    <div class="stat-chip"><div class="k">Moving time</div><div class="v">${formatDuration(
      time
    )}</div></div>
    <div class="stat-chip"><div class="k">Total effort</div><div class="v">${Math.round(
      effort
    )}</div></div>
  `;
}

// ── Filtering / sorting ──────────────────────────────────────

function getFilteredActivities(): Activity[] {
  let filtered: Activity[];
  if (activeFilter === "all") {
    filtered = [...allActivities];
  } else if (activeFilter === "other") {
    filtered = allActivities.filter(
      (a) => !KNOWN_FILTERS.includes(normalizeType(a.type))
    );
  } else {
    filtered = allActivities.filter((a) => normalizeType(a.type) === activeFilter);
  }
  return sortActivities(filtered);
}

function sortActivities(activities: Activity[]): Activity[] {
  return [...activities].sort((a, b) => {
    let valA: number;
    let valB: number;
    switch (sortColumn) {
      case "date":
        valA = new Date(a.start_time).getTime();
        valB = new Date(b.start_time).getTime();
        break;
      case "type":
        return sortDirection === "asc"
          ? sportConfig(a.type).label.localeCompare(sportConfig(b.type).label)
          : sportConfig(b.type).label.localeCompare(sportConfig(a.type).label);
      case "distance":
        valA = a.distance_km;
        valB = b.distance_km;
        break;
      case "duration":
        valA = a.duration_sec;
        valB = b.duration_sec;
        break;
      case "pace":
        valA = a.avg_speed || 0;
        valB = b.avg_speed || 0;
        return sortDirection === "asc" ? valB - valA : valA - valB;
      case "hr":
        valA = a.avg_hr || 0;
        valB = b.avg_hr || 0;
        break;
      case "effort":
        valA = trimp(a);
        valB = trimp(b);
        break;
      default:
        return 0;
    }
    return sortDirection === "asc" ? valA - valB : valB - valA;
  });
}

function updateSortIndicators() {
  document.querySelectorAll<HTMLTableCellElement>("th[data-sort]").forEach((th) => {
    th.classList.remove("sort-asc", "sort-desc");
    if (th.dataset.sort === sortColumn) {
      th.classList.add(sortDirection === "asc" ? "sort-asc" : "sort-desc");
    }
  });
}

function setupSorting() {
  document.querySelectorAll<HTMLTableCellElement>("th[data-sort]").forEach((th) => {
    th.addEventListener("click", () => {
      const col = th.dataset.sort!;
      if (sortColumn === col) {
        sortDirection = sortDirection === "asc" ? "desc" : "asc";
      } else {
        sortColumn = col;
        sortDirection = col === "date" ? "desc" : "asc";
      }
      updateSortIndicators();
      renderActivities(getFilteredActivities());
    });
  });
}

function setupFilters() {
  const buttons = document.querySelectorAll<HTMLButtonElement>(".filter-btn");
  buttons.forEach((btn) => {
    btn.addEventListener("click", () => {
      buttons.forEach((b) => b.classList.remove("active"));
      btn.classList.add("active");
      activeFilter = btn.dataset.filter!;
      const list = getFilteredActivities();
      renderSummaryChips(list);
      renderActivities(list);
    });
  });
}

function renderStatus(message: string, isError = false) {
  if (!message) {
    statusContainer.classList.add("hidden");
    return;
  }
  statusContainer.classList.remove("hidden");
  statusContainer.innerHTML = `<p class="${isError ? "error" : "loading"}">${message}</p>`;
  if (!isError) tableBody.innerHTML = "";
}

// ── Detail drawer ────────────────────────────────────────────

function ordinal(n: number): string {
  const s = ["th", "st", "nd", "rd"];
  const v = n % 100;
  return n + (s[(v - 20) % 10] || s[v] || s[0]);
}

function distanceBucket(km: number): { lo: number; hi: number; label: string } {
  const size = km < 10 ? 2 : 5;
  const lo = Math.floor(km / size) * size;
  const hi = lo + size;
  return { lo, hi, label: `${lo}–${hi} km` };
}

function comparisonRows(activity: Activity): string {
  const type = normalizeType(activity.type);
  const cfg = sportConfig(type);
  const peers = allActivities.filter(
    (a) => normalizeType(a.type) === type && a.id !== activity.id
  );
  if (!peers.length) return "";

  const row = (label: string, value: string, note: string): string =>
    `<div class="compare-row"><span class="cl">${label}</span><span class="cv">${value}</span><span class="cn">${note}</span></div>`;

  const rows: string[] = [];

  // Distance vs median, where distance means something (not padel's GPS wander).
  if (cfg.mode !== "none" && activity.distance_km > 0) {
    const dists = peers
      .map((a) => a.distance_km)
      .filter((d) => d > 0)
      .sort((a, b) => a - b);
    if (dists.length) {
      const median = dists[Math.floor(dists.length / 2)];
      const ratio = median > 0 ? activity.distance_km / median : 0;
      const longerThan = dists.filter((d) => d < activity.distance_km).length;
      const rank = dists.length + 1 - longerThan;
      rows.push(
        row(
          "Distance",
          `${ratio.toFixed(1)}× your median`,
          `${ordinal(rank)} longest of ${dists.length + 1}`
        )
      );
    }
  }

  // Duration rank where there's no real distance; otherwise it only repeats it.
  if (activity.duration_sec > 0 && (cfg.mode === "none" || activity.distance_km <= 0)) {
    const longer = peers.filter((a) => a.duration_sec > activity.duration_sec).length;
    rows.push(
      row("Duration", formatDuration(activity.duration_sec), `${ordinal(longer + 1)} longest of ${peers.length + 1}`)
    );
  }

  // Runs: pace rank among runs at the same heart-rate zone, i.e. the same
  // effort. Treadmill pace is a watch estimate, so it never takes part.
  const treadmill = isTreadmill(activity);
  const zone = type === "running" && !treadmill ? hrZoneFor(activity.avg_hr) : null;
  if (zone && activity.avg_speed > 0) {
    const sameZone = peers.filter(
      (a) =>
        !isTreadmill(a) &&
        a.avg_speed > 0 &&
        a.distance_km >= 2 &&
        hrZoneFor(a.avg_hr)?.key === zone.key
    );
    const faster = sameZone.filter((a) => a.avg_speed > activity.avg_speed).length;
    rows.push(
      row(
        speedMetricLabel(type),
        formatSpeedForType(activity.avg_speed, type),
        sameZone.length
          ? `${ordinal(faster + 1)} fastest of ${sameZone.length + 1} ${zone.short} runs`
          : `first run in ${zone.short}`
      )
    );
  } else if (!treadmill && activity.avg_speed > 0 && cfg.mode !== "none" && activity.distance_km > 0) {
    // Other sports, or a run without HR: rank within a distance bucket.
    const b = distanceBucket(activity.distance_km);
    const sameBucket = peers.filter(
      (a) =>
        !isTreadmill(a) &&
        a.avg_speed > 0 &&
        a.distance_km >= b.lo &&
        a.distance_km < b.hi
    );
    const faster = sameBucket.filter((a) => a.avg_speed > activity.avg_speed).length;
    rows.push(
      row(
        speedMetricLabel(type),
        formatSpeedForType(activity.avg_speed, type),
        sameBucket.length
          ? `${ordinal(faster + 1)} fastest of ${sameBucket.length + 1} at ${b.label}`
          : `first at ${b.label}`
      )
    );
  }

  if (!rows.length) return "";
  return `
    <div class="section-header">Compared with your ${cfg.label.toLowerCase()}</div>
    <div class="compare-list">${rows.join("")}</div>`;
}

function esc(s: string): string {
  return s
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;");
}

// The bar starts at 120 bpm and ends at max HR; each zone gets its real
// width in bpm, so the narrow steady half of zone 2 looks narrow.
const ZONE_BAR_FROM = 120;

function maxHrOf(activity: Activity): number {
  return activity.max_hr && activity.max_hr > 0 ? activity.max_hr : 0;
}

function hrZoneBlock(activity: Activity): string {
  // These are running zones (from the lab test). A ride or a swim at the
  // same heart rate is a different effort, so other sports skip the bar.
  if (normalizeType(activity.type) !== "running") return "";
  const zone = hrZoneFor(activity.avg_hr);
  if (!zone) return "";

  const max = maxHrOf(activity);
  const top = Math.max(ATHLETE.maxHr, max);
  const at = (bpm: number) =>
    (Math.max(0, Math.min(1, (bpm - ZONE_BAR_FROM) / (top - ZONE_BAR_FROM))) * 100).toFixed(1);

  const segments = ZONES.map((z, i) => {
    const from = Math.max(z.lo, ZONE_BAR_FROM);
    const to = i === ZONES.length - 1 ? top : z.hi;
    return `<span style="flex:${to - from};background-color:${z.color}"></span>`;
  }).join("");
  const ticks = [ZONE_BAR_FROM, ...ZONES.slice(1).map((z) => z.lo), top]
    .map((bpm) => `<span style="left:${at(bpm)}%">${bpm}</span>`)
    .join("");
  const thresholds = [LAB_TEST.aerobic.hr, LAB_TEST.anaerobic.hr]
    .map((bpm) => `<span class="zone-threshold" style="left:${at(bpm)}%"></span>`)
    .join("");

  return `
    <div class="section-header">Heart rate</div>
    <div class="zone-bar">
      <div class="zone-segments">${segments}</div>
      ${thresholds}
      ${max ? `<div class="zone-marker is-max" style="left:${at(max)}%"></div>` : ""}
      <div class="zone-marker" style="left:${at(activity.avg_hr)}%"></div>
    </div>
    <div class="zone-ticks">${ticks}</div>
    <div class="zone-caption"><b>${zone.short}</b> · ${zone.label} · ${zoneHrText(zone)}</div>
    <div class="zone-caption zone-legend"><span class="lg-avg">avg ${activity.avg_hr}</span>${
      max ? `<span class="lg-max">max ${max}</span>` : ""
    }<span class="lg-thr">thresholds ${LAB_TEST.aerobic.hr} · ${LAB_TEST.anaerobic.hr}</span></div>`;
}

// ── Power (rides with the power meter) ───────────────────────

function powerBlock(activity: Activity): string {
  if (normalizeType(activity.type) !== "cycling" || !activity.avg_power) return "";
  const avg = activity.avg_power;
  const np = activity.norm_power ?? 0;
  const best20 = activity.max20_power ?? 0;
  const zone = powerZoneFor(np || avg);
  const row = (label: string, value: string, note: string) =>
    `<div class="compare-row"><span class="cl">${label}</span><span class="cv">${value}</span><span class="cn">${note}</span></div>`;

  const rows = [
    row("Average", `${Math.round(avg)} W`, `${Math.round(pctOfFtp(avg))}% of FTP`),
    np
      ? row(
          "Normalised",
          `${Math.round(np)} W`,
          `${Math.round(pctOfFtp(np))}% of FTP · <span class="zt-dot" style="background-color:${zone.color}"></span>Z${zone.zone} ${zone.label}`
        )
      : "",
    best20 ? row("Best 20 min", `${Math.round(best20)} W`, `${Math.round(pctOfFtp(best20))}% of FTP`) : "",
  ].join("");

  // On the plan's FTP test day: the recorded result if the test has been
  // worked out (see FTP_TESTS), else the test's sum, FTP = 0.95 × best
  // 20 min, which only holds if all 20 minutes were ridden evenly.
  const day = isoDay(new Date(activity.start_time));
  const planned = plannedByDay.get(day) ?? "";
  const recorded = ftpTestOn(day);
  const inUse = (w: number) =>
    w === ATHLETE.ftpWatts ? "The app uses it." : `The app uses ${ATHLETE.ftpWatts} W.`;
  let test = "";
  if (recorded) {
    test = `<p class="ftp-result">FTP test: ${recorded.minutes} min all-out at ${recorded.watts} W → <b>FTP ${
      recorded.ftp
    } W</b> (${recorded.note}). ${inUse(recorded.ftp)}</p>`;
  } else if (best20 && /FTP\s+TEST/i.test(planned)) {
    const ftp = Math.round(best20 * 0.95);
    test = `<p class="ftp-result">FTP test: 0.95 × ${Math.round(best20)} W = <b>${ftp} W</b>, if you rode the full 20 minutes evenly. ${inUse(
      ftp
    )}</p>`;
  }

  return `
    <div class="section-header">Power · FTP ${ATHLETE.ftpWatts} W</div>
    ${test}
    <div class="compare-list">${rows}</div>`;
}

// ── Laps (runs) ──────────────────────────────────────────────
//
// Garmin laps every km unless the lap button is pressed or a workout step
// ends. On a day the plan has reps, laps about as long as a rep (and
// faster than easy pace) are taken as the reps and checked against the
// planned pace; a zone block is checked by each lap's heart rate.

let lapsToken = 0;

function lapPace(l: Lap): number {
  return l.avg_speed && l.avg_speed > 0 ? 1000 / l.avg_speed : 0;
}

// ── A run's detail: pace and HR graphs, hard parts, laps ─────
//
// Loaded when the sidebar opens. The graphs and the automatic hard-part
// check need the per-second track; without it (not synced yet) the laps
// carry the check, as before.

let destroyRunCharts: (() => void) | null = null;

interface PlannedQuality {
  what: string; // "4x4min @ 4:50–5:10 /km"
  fast: number; // the planned pace range, sec/km
  slow: number;
  seconds: number; // one rep, or the block
  count: number; // reps planned (1 for a block)
  wide?: boolean; // a whole zone's pace guide, not a set pace
}

const toSec = (p: string) => p.split(":").reduce((m, x) => m * 60 + Number(x), 0);

// The reps or the block the plan had that day, with their pace.
function plannedQuality(activity: Activity): PlannedQuality | null {
  const planned = plannedByDay.get(isoDay(new Date(activity.start_time)));
  if (!planned) return null;
  const run = parseWorkout(planned).segments.find((s) => s.run);
  if (!run?.run) return null;
  const rep = run.intervals.find((i) => i.pace && i.pace.unit === "km");
  if (rep?.pace) {
    const fast = toSec(rep.pace.lo);
    const slow = toSec(rep.pace.hi ?? rep.pace.lo);
    const n = parseFloat(rep.amount);
    const unit = rep.amount.replace(/^[\d.]+/, "");
    const metres = unit === "km" ? n * 1000 : unit === "m" ? n : 0;
    const seconds = unit === "min" ? n * 60 : unit === "s" ? n : (metres / 1000) * ((fast + slow) / 2);
    return { what: `${formatInterval(rep)} @ ${rep.pace.lo}–${rep.pace.hi ?? rep.pace.lo} /km`, fast, slow, seconds, count: rep.reps };
  }
  const block = run.run.hr.find((t) => /block$/.test(t.label));
  if (block) {
    const minutes = parseInt(block.label, 10);
    if (block.pace) {
      return {
        what: `${minutes} min @ ${block.pace.lo}–${block.pace.hi ?? block.pace.lo} /km`,
        fast: toSec(block.pace.lo),
        slow: toSec(block.pace.hi ?? block.pace.lo),
        seconds: minutes * 60,
        count: 1,
      };
    }
    // Older weeks named a zone ("25 min @ Z3"): use the lab's pace guide for it.
    const fasts = block.zones.map((z) => z.fast).filter((f) => f > 0);
    const slows = block.zones.map((z) => z.slow).filter((f) => f > 0);
    if (fasts.length && slows.length) {
      const fast = Math.min(...fasts);
      const slow = Math.max(...slows);
      return {
        what: `${minutes} min in ${zonesLabel(block.zones)} (${formatClock(fast)}–${formatClock(slow)} /km in the lab)`,
        fast,
        slow,
        seconds: minutes * 60,
        count: 1,
        wide: true,
      };
    }
  }
  return null;
}

// The hard parts found in the track, each held against the planned pace.
function hardPartsBlock(parts: HardPart[], plan: PlannedQuality | null, threshold: number): string {
  if (!parts.length) return "";
  const row = (label: string, value: string, note: string, tone = "") =>
    `<div class="compare-row${tone ? ` tone-${tone}` : ""}"><span class="cl">${label}</span><span class="cv">${value}</span><span class="cn">${note}</span></div>`;
  const toneOf = (pace: number) =>
    !plan ? "" : pace >= plan.fast && pace <= plan.slow ? "on" : pace < plan.fast - 5 || pace > plan.slow + 5 ? "off" : "near";
  const verdict = (pace: number) => {
    if (!plan) return "";
    if (pace < plan.fast - 5) return ` · ${Math.round(plan.fast - pace)} s/km faster than planned`;
    if (pace > plan.slow + 5) return ` · ${Math.round(pace - plan.slow)} s/km slower than planned`;
    return " · on the planned pace";
  };
  const name = plan && plan.count > 1 ? "Rep" : plan ? "Block" : "Hard part";
  const rows = parts
    .map((p, i) =>
      row(
        `${name}${parts.length > 1 ? ` ${i + 1}` : ""} · ${formatDuration(p.toT - p.fromT)} · ${((p.toD - p.fromD) / 1000).toFixed(2)} km`,
        `${formatClock(p.pace)} /km`,
        `HR ${p.hrAvg ?? "--"} → ${p.hrLate ?? "--"} late, max ${p.hrMax ?? "--"}${verdict(p.pace)}`,
        toneOf(p.pace)
      )
    )
    .join("");
  const intro = plan
    ? `Planned: ${plan.what}. Found from the track, no lap button needed.`
    : `Stretches faster than ${formatClock(threshold)} /km, found from the track.`;
  return `<p class="drawer-note hp-intro">${intro}</p><div class="compare-list hard-parts">${rows}</div>`;
}

function lapsTable(laps: Lap[]): string {
  const rows = laps
    .map((l) => {
      const zone = l.avg_hr ? hrZoneFor(l.avg_hr) : null;
      const pace = lapPace(l);
      return `<tr>
        <td>${l.lap_index}</td>
        <td>${l.distance_m ? (l.distance_m / 1000).toFixed(2) : "--"}</td>
        <td>${l.duration_sec ? formatClock(l.duration_sec) : "--"}</td>
        <td>${pace ? formatClock(pace) : "--"}</td>
        <td>${
          zone ? `<span class="zt-dot" style="background-color:${zone.color}" title="${zone.short}"></span>` : ""
        }${l.avg_hr ?? "--"}${l.max_hr ? `<span class="lap-max"> / ${l.max_hr}</span>` : ""}</td>
        <td>${l.avg_cadence ? Math.round(l.avg_cadence) : "--"}</td>
      </tr>`;
    })
    .join("");
  return `<div class="lap-wrap"><table class="lap-table">
      <thead><tr><th>#</th><th>km</th><th>Time</th><th>/km</th><th>HR</th><th>spm</th></tr></thead>
      <tbody>${rows}</tbody>
    </table></div>`;
}

async function renderRunDetail(activity: Activity) {
  const token = ++lapsToken;
  const el = document.getElementById("run-detail");
  if (!el) return;
  const [streams, laps] = await Promise.all([loadStreams(activity.id), loadLaps(activity.id)]);
  // Another activity may have been opened while this one loaded.
  if (token !== lapsToken || !document.body.contains(el)) return;

  const parts: string[] = [];
  const hasTrack = !!streams && streams.t.length > 10;
  if (hasTrack) {
    const plan = isTreadmill(activity) ? null : plannedQuality(activity);
    // Hard means clearly faster than planned (or than steady Z2 without a plan).
    // A zone's pace guide is already wide, so it gets no extra margin.
    const margin = !plan || plan.wide ? 0 : plan.count > 1 ? 25 : 20;
    const threshold = plan ? plan.slow + margin : ZONES.find((z) => z.key === "2b")!.fast;
    const minSeconds = plan ? plan.seconds * 0.6 : 120;
    const found = isTreadmill(activity) ? [] : findHardParts(streams!, threshold, minSeconds);
    parts.push(`<div class="section-header">Pace and heart rate</div>
      <div id="run-charts" class="run-charts"></div>
      ${hardPartsBlock(found, plan, threshold)}`);
    el.innerHTML = parts.join("");
    destroyRunCharts?.();
    destroyRunCharts = renderRunCharts(document.getElementById("run-charts")!, streams!, {
      parts: found,
      paceBand: plan ? [plan.fast, plan.slow] : undefined,
    });
  } else if (activity.streams_fetched === false) {
    parts.push(`<div class="section-header">Pace and heart rate</div><p class="drawer-note">This run's graphs haven't come in from Garmin yet; they sync a few runs every 10 minutes, newest first.</p>`);
  }

  if (laps.length) {
    // With the track there, the laps are a detail; without it they carry the check.
    parts.push(
      hasTrack
        ? `<details class="lap-details"><summary>Laps (${laps.length})</summary>${lapsTable(laps)}</details>`
        : `<div class="section-header">Laps</div>${lapCheck(activity, laps)}${lapsTable(laps)}`
    );
  }
  if (!hasTrack) el.innerHTML = parts.join("");
  else el.insertAdjacentHTML("beforeend", parts.slice(1).join(""));
}

// What the plan asked for that day, held against the laps.
function lapCheck(activity: Activity, laps: Lap[]): string {
  const planned = plannedByDay.get(isoDay(new Date(activity.start_time)));
  if (!planned) return "";
  const run = parseWorkout(planned).segments.find((s) => s.run);
  if (!run?.run) return "";

  const row = (label: string, value: string, note: string) =>
    `<div class="compare-row"><span class="cl">${label}</span><span class="cv">${value}</span><span class="cn">${note}</span></div>`;
  const easyFast = ZONES.find((z) => z.key === "2a")!.fast; // 6:31, the fast end of easy

  // Reps with a pace: "4x4min @ 4:50-5:10 /km".
  const rep = run.intervals.find((i) => i.pace && i.pace.unit === "km");
  if (rep && rep.pace) {
    const n = parseFloat(rep.amount);
    const unit = rep.amount.replace(/^[\d.]+/, "");
    const toSec = (p: string) => p.split(":").reduce((m, x) => m * 60 + Number(x), 0);
    const lo = toSec(rep.pace.lo);
    const hi = toSec(rep.pace.hi ?? rep.pace.lo);
    const fits = (l: Lap) => {
      const pace = lapPace(l);
      if (!pace || pace >= easyFast) return false;
      if (unit === "min" && l.duration_sec) return l.duration_sec > n * 60 * 0.75 && l.duration_sec < n * 60 * 1.3;
      if (unit === "s" && l.duration_sec) return l.duration_sec > n * 0.75 && l.duration_sec < n * 1.3;
      const km = unit === "km" ? n : unit === "m" ? n / 1000 : 0;
      return !!km && !!l.distance_m && Math.abs(l.distance_m / 1000 - km) < km * 0.15;
    };
    const reps = laps.filter(fits);
    const target = `${rep.pace.lo}–${rep.pace.hi ?? rep.pace.lo} /km`;
    if (!reps.length) {
      return `<p class="drawer-note lap-hint">The plan had ${formatInterval(rep)} at ${target}. Your laps are per km, so the reps can't be picked out: press lap at the start and end of each rep (or run it as a Garmin workout) and they'll show here.</p>`;
    }
    const tags = reps
      .map((l) => {
        const p = lapPace(l);
        const tone = p >= lo && p <= hi ? "on" : Math.abs(p - (p < lo ? lo : hi)) <= 5 ? "near" : "off";
        return `<span class="rep-tag is-${tone}">${formatClock(p)}</span>`;
      })
      .join("");
    const avgPace = median(reps.map(lapPace));
    const hrs = reps.map((l) => l.max_hr ?? l.avg_hr ?? 0).filter(Boolean);
    return `<div class="compare-list lap-check">${row(
      `Reps · ${formatInterval(rep)}`,
      `${reps.length} × ~${formatClock(avgPace)} /km`,
      `target ${target}${hrs.length ? ` · max HR in the reps ${Math.max(...hrs)}` : ""}`
    )}</div><p class="rep-tags">${tags}</p>`;
  }

  // A block at a pace ("25 min @ 5:25-5:40 /km"): the laps run near it.
  const block = run.run.hr.find((t) => /block$/.test(t.label));
  if (block?.pace) {
    const fast = toSec(block.pace.lo);
    const slow = toSec(block.pace.hi ?? block.pace.lo);
    const inBlock = laps.filter((l) => lapPace(l) > 0 && lapPace(l) <= slow + 15);
    const km = inBlock.reduce((s, l) => s + (l.distance_m ?? 0), 0) / 1000;
    const sec = inBlock.reduce((s, l) => s + (l.duration_sec ?? 0), 0);
    const pace = km ? sec / km : 0;
    return `<div class="compare-list lap-check">${row(
      `${block.label} · ${block.pace.lo}–${block.pace.hi ?? block.pace.lo} /km`,
      inBlock.length ? `${formatDuration(sec)} at ${formatClock(pace)} /km` : "not found",
      inBlock.length
        ? `${inBlock.length} laps · ${km.toFixed(1)} km${
            pace < fast - 5 ? ` · ${Math.round(fast - pace)} s/km faster than planned` : pace > slow + 5 ? " · slower than planned" : " · on the planned pace"
          }`
        : "no lap near the planned pace"
    )}</div>`;
  }
  // A block in a zone: "25 min @ Z3", read off each lap's heart rate.
  if (block) {
    const lo = Math.min(...block.zones.map((z) => z.lo));
    const hi = Math.max(...block.zones.map((z) => z.hi));
    const inZone = laps.filter((l) => l.avg_hr && l.avg_hr >= lo && l.avg_hr < hi);
    const km = inZone.reduce((s, l) => s + (l.distance_m ?? 0), 0) / 1000;
    const sec = inZone.reduce((s, l) => s + (l.duration_sec ?? 0), 0);
    return `<div class="compare-list lap-check">${row(
      `${block.label} · ${zonesLabel(block.zones)}`,
      inZone.length ? `${formatDuration(sec)} in ${zonesLabel(block.zones)}` : `none in ${zonesLabel(block.zones)}`,
      inZone.length
        ? `${inZone.length} laps · ${km.toFixed(1)} km at ${formatClock((sec / km) || 0)} /km · ${lo}–${hi} bpm`
        : `no lap averaged ${lo}–${hi} bpm`
    )}</div>`;
  }
  return "";
}

function plannedBlock(activity: Activity): string {
  const day = isoDay(new Date(activity.start_time));
  const text = plannedByDay.get(day);
  if (!text) return "";
  return `
    <div class="section-header">Planned that day</div>
    <p class="plan-note">${esc(text)}</p>
    <a class="session-link" href="plan.html#${day}">Open the day in the plan →</a>`;
}

function metricGrid(activity: Activity): string {
  const type = normalizeType(activity.type);
  const cals = estimateCalories(activity);
  const cells: [string, string][] = [];

  const hasDistance = sportConfig(type).mode !== "none";
  if (hasDistance && activity.distance_km > 0)
    cells.push(["Distance", `${activity.distance_km.toFixed(2)} km`]);
  cells.push(["Moving time", formatDuration(activity.duration_sec)]);
  if (hasDistance && activity.avg_speed > 0)
    cells.push([speedMetricLabel(type), formatSpeedForType(activity.avg_speed, type)]);
  if (activity.avg_hr > 0) cells.push(["Avg HR", `${activity.avg_hr} bpm`]);
  if (maxHrOf(activity)) cells.push(["Max HR", `${maxHrOf(activity)} bpm`]);
  if (type === "running" && activity.avg_cadence && activity.avg_cadence > 0)
    cells.push(["Cadence", `${Math.round(activity.avg_cadence)} spm`]);
  cells.push(["Relative effort", String(Math.round(trimp(activity)))]);
  if (activity.calories && activity.calories > 0) cells.push(["Calories", String(Math.round(activity.calories))]);
  else if (cals > 0) cells.push(["Est. calories", `~${cals}`]);

  return `<div class="metric-grid">${cells
    .map(
      ([k, v]) =>
        `<div class="metric-cell"><div class="mk">${k}</div><div class="mv">${v}</div></div>`
    )
    .join("")}</div>`;
}

function openDrawer(activity: Activity) {
  const type = normalizeType(activity.type);
  const cfg = sportConfig(type);
  const when = new Date(activity.start_time);
  const title =
    cfg.mode !== "none" && activity.distance_km > 0
      ? `${activity.distance_km.toFixed(2)} km ${cfg.label}`
      : cfg.label;

  const weekPeers = allActivities.filter(
    (a) => mondayKey(new Date(a.start_time)) === mondayKey(when)
  );
  const weekEffort = weekPeers.reduce((s, a) => s + trimp(a), 0);
  const treadmill = type === "running" && isTreadmill(activity);
  const byZone = type === "running" && !treadmill && activity.avg_hr > 0 && activity.avg_speed > 0;

  drawerBody.innerHTML = `
    <div class="drawer-head">
      ${sportPill(type)}
      <h2 class="drawer-title">${title}</h2>
      <div class="drawer-sub">${when.toLocaleDateString("en-BE", {
        weekday: "long",
        day: "numeric",
        month: "long",
        year: "numeric",
      })} · ${when.toLocaleTimeString("en-BE", {
    hour: "2-digit",
    minute: "2-digit",
  })}</div>
    </div>
    ${metricGrid(activity)}
    ${hrZoneBlock(activity)}
    ${powerBlock(activity)}
    ${type === "running" ? `<div id="run-detail"></div>` : ""}
    ${plannedBlock(activity)}
    ${comparisonRows(activity)}
    ${
      treadmill
        ? `<p class="drawer-note">Treadmill run: indoors the watch only estimates pace, so this run stays out of the pace comparisons and charts.</p>`
        : byZone
        ? `<div class="section-header">Pace by heart-rate zone</div>
    <p class="drawer-note zone-intro">Each run sits in the zone of its average heart rate (zones from your lab test, ${labDate()}). Same zone means the same effort, so a faster pace there is real progress. The Z2 easy line shows your aerobic threshold moving. Lines are a 6-week rolling median.</p>
    <div class="drawer-chart tall"><canvas id="drawer-chart-canvas"></canvas></div>
    <div id="zone-chips" class="zone-chips"></div>
    <div id="zone-trends" class="compare-list"></div>`
        : `<div class="section-header">${comparisonChartTitle(activity)}</div>
    <div class="drawer-chart"><canvas id="drawer-chart-canvas"></canvas></div>
    <p id="drawer-chart-empty" class="drawer-note hidden">Not enough similar activities to chart yet.</p>`
    }
    <p class="drawer-note">This activity added ${Math.round(
      trimp(activity)
    )} to the week's effort (${Math.round(weekEffort)} total across ${
    weekPeers.length
  } ${weekPeers.length === 1 ? "activity" : "activities"}).</p>
  `;

  destroyRunCharts?.();
  destroyRunCharts = null;
  if (type === "running") void renderRunDetail(activity);
  if (byZone) renderZonePaceChart(activity);
  else if (!treadmill) renderComparisonChart(activity);

  if (drawerHideTimer !== undefined) window.clearTimeout(drawerHideTimer);
  drawer.classList.remove("hidden");
  drawerBackdrop.classList.remove("hidden");
  drawer.setAttribute("aria-hidden", "false");
  drawer.scrollTop = 0;
  requestAnimationFrame(() => drawer.classList.add("open"));
}

function labDate(): string {
  const [y, m, d] = LAB_TEST.date.split("-").map(Number);
  return new Date(y, m - 1, d).toLocaleDateString("en-BE", { day: "numeric", month: "short", year: "numeric" });
}

function comparisonChartTitle(activity: Activity): string {
  const cfg = sportConfig(activity.type);
  if (cfg.mode !== "none" && activity.distance_km > 0) {
    return `Your ${cfg.label.toLowerCase()} form near ${activity.distance_km.toFixed(
      0
    )} km`;
  }
  return `Your ${cfg.label.toLowerCase()} effort over time`;
}

function renderComparisonChart(activity: Activity) {
  const type = normalizeType(activity.type);
  const cfg = sportConfig(type);
  const canvas = document.getElementById(
    "drawer-chart-canvas"
  ) as HTMLCanvasElement | null;
  const empty = document.getElementById("drawer-chart-empty");
  if (!canvas) return;

  const hasDistance = cfg.mode !== "none" && activity.distance_km > 0;
  const peers = allActivities
    .filter((a) => {
      if (normalizeType(a.type) !== type) return false;
      if (cfg.mode !== "none" && a.avg_speed <= 0) return false;
      if (hasDistance) {
        return Math.abs(a.distance_km - activity.distance_km) <=
          activity.distance_km * 0.25;
      }
      return a.duration_sec > 0;
    })
    .sort(
      (a, b) =>
        new Date(a.start_time).getTime() - new Date(b.start_time).getTime()
    );

  if (peers.length < 3) {
    canvas.classList.add("hidden");
    empty?.classList.remove("hidden");
    return;
  }

  const useSpeed = cfg.mode === "speed";
  const useSwim = cfg.mode === "swim";
  const valueOf = (a: Activity): number => {
    if (useSpeed) return a.avg_speed * 3.6;
    if (useSwim) return 100 / a.avg_speed;
    if (cfg.mode === "pace") return paceMinPerKm(a.avg_speed);
    return trimp(a);
  };
  const yTitle = useSpeed
    ? "km/h"
    : useSwim
    ? "sec / 100m"
    : cfg.mode === "pace"
    ? "min / km"
    : "effort";
  const lowerIsBetter = useSwim || cfg.mode === "pace";

  const pointColors = peers.map((a) =>
    a.id === activity.id ? cfg.color : "rgba(255,255,255,0.28)"
  );
  const pointRadius = peers.map((a) => (a.id === activity.id ? 6 : 3));

  drawerChart?.destroy();
  drawerChart = new Chart(canvas, {
    type: "line",
    data: {
      labels: peers.map((a) => shortDate(new Date(a.start_time))),
      datasets: [
        {
          data: peers.map((a) => +valueOf(a).toFixed(3)),
          borderColor: cfg.color,
          backgroundColor: hexToRgba(cfg.color, 0.12),
          borderWidth: 2,
          tension: 0.3,
          fill: true,
          pointBackgroundColor: pointColors,
          pointBorderColor: pointColors,
          pointRadius,
        },
      ],
    },
    options: {
      responsive: true,
      maintainAspectRatio: false,
      plugins: {
        legend: { display: false },
        tooltip: {
          callbacks: {
            label: (ctx: TooltipItem<"line">) => {
              const y = ctx.parsed.y ?? 0;
              if (useSpeed) return `${y.toFixed(1)} km/h`;
              if (useSwim) return `${formatClock(y)} /100m`;
              if (cfg.mode === "pace") return `${formatClock(y * 60)} /km`;
              return `${Math.round(y)} effort`;
            },
          },
        },
      },
      scales: {
        x: {
          ticks: { color: "rgba(255,255,255,0.55)", maxTicksLimit: 6 },
          grid: { color: "#3d3d44" },
        },
        y: {
          reverse: lowerIsBetter,
          ticks: {
            color: "rgba(255,255,255,0.55)",
            callback: (val: string | number) => {
              const n = val as number;
              if (cfg.mode === "pace") return formatClock(n * 60);
              if (useSwim) return formatClock(n);
              return String(n);
            },
          },
          grid: { color: "#3d3d44" },
          title: { display: true, text: yTitle, color: "rgba(255,255,255,0.55)" },
        },
      },
    },
  });
  canvas.classList.remove("hidden");
  empty?.classList.add("hidden");
}

// ── Pace by heart-rate zone (runs) ───────────────────────────
//
// Average HR puts every run in a zone. Within a zone the effort is the same,
// so a faster pace there is real progress, whatever the run was meant to be.

const DAY_MS = 86_400_000;
const ZONE_WINDOW_DAYS = 365;
// Zones with fewer runs get dots but no line, and start switched off so a
// handful of slow jogs doesn't stretch the pace axis.
const MIN_TREND_RUNS = 6;

interface ZoneRun {
  a: Activity;
  t: number;
  pace: number; // sec / km
  zone: string; // zone key, "2a"
}

// Extra fields ride along on each chart point for the tooltip.
interface ZonePoint {
  x: number;
  y: number;
  hr: number;
  km: number;
}

function median(values: number[]): number {
  const s = [...values].sort((a, b) => a - b);
  const mid = Math.floor(s.length / 2);
  return s.length % 2 ? s[mid] : (s[mid - 1] + s[mid]) / 2;
}

// One point a week: the median of the runs in the 6 weeks up to it, once
// there are at least 3. A month with two odd runs can't make it jump.
const ROLL_DAYS = 42;

function rollingMedians(runs: ZoneRun[], start: number, end: number): { x: number; y: number }[] {
  const out: { x: number; y: number }[] = [];
  for (let t = start; t <= end; t += 7 * DAY_MS) {
    const recent = runs.filter((r) => r.t > t - ROLL_DAYS * DAY_MS && r.t <= t);
    if (recent.length >= 3) out.push({ x: t, y: median(recent.map((r) => r.pace)) });
  }
  return out;
}

// First of every other month across the window, for the x-axis.
function monthTicks(start: number, end: number): number[] {
  const d = new Date(start);
  const ticks: number[] = [];
  for (let m = new Date(d.getFullYear(), d.getMonth() + 1, 1); m.getTime() <= end; m.setMonth(m.getMonth() + 1)) {
    ticks.push(m.getTime());
  }
  return ticks.length > 7 ? ticks.filter((_, i) => i % 2 === 0) : ticks;
}

function monthLabel(t: number): string {
  const d = new Date(t);
  return d.toLocaleDateString("en-BE", d.getMonth() === 0 ? { month: "short", year: "2-digit" } : { month: "short" });
}

// "Z2 easy", "Z3 Intensive": zone 2's halves read fine on their own.
function chipLabel(z: HrZone): string {
  return z.zone === 2 ? z.short : `${z.short} ${z.label}`;
}

// "6:58 → 6:41 /km": median of the first few runs in the zone against the latest few.
function zoneTrendRow(z: HrZone, runs: ZoneRun[], current: boolean): string {
  const label = `<span class="zt-dot" style="background-color:${z.color}"></span>${z.short} · ${z.label}`;
  const range = zoneHrText(z);
  // At least 3 runs on each side, or one odd run swings the verdict.
  const k = Math.min(5, Math.floor(runs.length / 2));
  let value: string;
  let note: string;

  if (k < 3) {
    value = `${formatClock(median(runs.map((r) => r.pace)))} /km`;
    note = `${range} · ${runs.length} ${runs.length === 1 ? "run" : "runs"}, too few for a trend`;
  } else {
    const then = median(runs.slice(0, k).map((r) => r.pace));
    const now = median(runs.slice(-k).map((r) => r.pace));
    const diff = Math.round(then - now); // positive = faster now
    const verdict =
      Math.abs(diff) < 5
        ? "about the same"
        : `<span class="${diff > 0 ? "trend-good" : "trend-bad"}">${Math.abs(diff)} s/km ${
            diff > 0 ? "faster" : "slower"
          }</span>`;
    value = `${formatClock(then)} → ${formatClock(now)} /km`;
    note = `${range} · ${verdict} · ${runs.length} runs`;
  }

  return `<div class="compare-row${current ? " is-current" : ""}"><span class="cl">${label}</span><span class="cv">${value}</span><span class="cn">${note}</span></div>`;
}

function renderZonePaceChart(activity: Activity) {
  const canvas = document.getElementById("drawer-chart-canvas") as HTMLCanvasElement | null;
  const chipsEl = document.getElementById("zone-chips");
  const trendsEl = document.getElementById("zone-trends");
  const own = hrZoneFor(activity.avg_hr);
  if (!canvas || !chipsEl || !trendsEl || !own) return;

  const openedAt = new Date(activity.start_time).getTime();
  const end = Date.now();
  const start = Math.min(end - ZONE_WINDOW_DAYS * DAY_MS, openedAt - 30 * DAY_MS);

  const runs: ZoneRun[] = allActivities
    .filter(
      (a) =>
        normalizeType(a.type) === "running" &&
        !isTreadmill(a) &&
        a.avg_hr > 0 &&
        a.avg_speed > 0 &&
        a.distance_km >= 2
    )
    .map((a) => ({
      a,
      t: new Date(a.start_time).getTime(),
      pace: paceSecPerKm(a.avg_speed),
      zone: hrZoneFor(a.avg_hr)?.key ?? "1",
    }))
    // 3:30–9:30 /km keeps out walk breaks and GPS glitches.
    .filter((r) => r.t >= start && r.pace >= 210 && r.pace <= 570)
    .sort((x, y) => x.t - y.t);

  const datasets: ChartDataset<"line", { x: number; y: number }[]>[] = [];
  const datasetZone: string[] = [];
  const zonesShown: HrZone[] = [];
  const hiddenZones = new Set<string>();
  const trendRows: string[] = [];

  ZONES.forEach((z) => {
    const inZone = runs.filter((r) => r.zone === z.key);
    if (!inZone.length) return;
    zonesShown.push(z);

    const points: ZonePoint[] = inZone.map((r) => ({
      x: r.t,
      y: r.pace,
      hr: r.a.avg_hr,
      km: r.a.distance_km,
    }));
    const sparse = inZone.length < MIN_TREND_RUNS;
    if (sparse && z.key !== own.key) hiddenZones.add(z.key);

    datasets.push({
      label: z.short,
      data: points,
      showLine: false,
      pointRadius: 2.5,
      pointHoverRadius: 4,
      pointBackgroundColor: hexToRgba(z.color, 0.45),
      pointBorderWidth: 0,
      hidden: hiddenZones.has(z.key),
    });
    datasetZone.push(z.key);
    if (!sparse) {
      datasets.push({
        label: `${z.short} trend`,
        data: rollingMedians(inZone, start, end),
        spanGaps: 14 * DAY_MS, // a break of over two weeks breaks the line
        borderColor: z.color,
        borderWidth: z.key === own.key ? 3 : 1.5,
        pointRadius: 0,
        tension: 0.3,
      });
      datasetZone.push(z.key);
    }
    trendRows.push(zoneTrendRow(z, inZone, z.key === own.key));
  });

  const thisRun: ZonePoint = {
    x: openedAt,
    y: paceSecPerKm(activity.avg_speed),
    hr: activity.avg_hr,
    km: activity.distance_km,
  };
  datasets.push({
    label: "This run",
    data: [thisRun],
    showLine: false,
    pointRadius: 7,
    pointHoverRadius: 8,
    pointBackgroundColor: own.color,
    pointBorderColor: "#fff",
    pointBorderWidth: 2,
  });
  datasetZone.push(""); // never toggled off

  const axisColor = "rgba(255,255,255,0.55)";
  drawerChart?.destroy();
  drawerChart = new Chart(canvas, {
    type: "line",
    data: { datasets },
    options: {
      responsive: true,
      maintainAspectRatio: false,
      interaction: { mode: "nearest", intersect: true },
      plugins: {
        legend: { display: false },
        tooltip: {
          filter: (item) => !String(item.dataset.label).endsWith("trend"),
          callbacks: {
            title: (items) =>
              items.length ? shortDate(new Date((items[0].raw as ZonePoint).x)) : "",
            label: (ctx) => {
              const p = ctx.raw as ZonePoint;
              return `${formatClock(p.y)} /km · ${p.hr} bpm · ${p.km.toFixed(1)} km`;
            },
          },
        },
      },
      scales: {
        x: {
          type: "linear",
          min: start,
          max: end,
          afterBuildTicks: (axis) => {
            axis.ticks = monthTicks(start, end).map((value) => ({ value }));
          },
          ticks: { color: axisColor, callback: (v) => monthLabel(Number(v)) },
          grid: { color: "#3d3d44" },
        },
        y: {
          reverse: true,
          ticks: { color: axisColor, callback: (v) => formatClock(Number(v)) },
          grid: { color: "#3d3d44" },
          title: { display: true, text: "min / km", color: axisColor },
        },
      },
    },
  });

  chipsEl.innerHTML = zonesShown
    .map(
      (z) =>
        `<button type="button" class="zone-chip${hiddenZones.has(z.key) ? " is-off" : ""}" data-zone="${
          z.key
        }"><span class="zt-dot" style="background-color:${z.color}"></span>${chipLabel(z)}</button>`
    )
    .join("");
  chipsEl.querySelectorAll<HTMLButtonElement>(".zone-chip").forEach((btn) =>
    btn.addEventListener("click", () => {
      const zone = btn.dataset.zone ?? "";
      const hidden = btn.classList.toggle("is-off");
      datasetZone.forEach((z, i) => {
        if (z === zone) drawerChart?.setDatasetVisibility(i, !hidden);
      });
      drawerChart?.update();
    })
  );

  trendsEl.innerHTML = trendRows.join("");
}

function closeDrawer() {
  drawer.classList.remove("open");
  drawer.setAttribute("aria-hidden", "true");
  drawerBackdrop.classList.add("hidden");
  drawerChart?.destroy();
  destroyRunCharts?.();
  destroyRunCharts = null;
  drawerChart = null;
  drawerHideTimer = window.setTimeout(() => drawer.classList.add("hidden"), 200);
}

function hexToRgba(hex: string, alpha: number): string {
  const h = hex.replace("#", "");
  const r = parseInt(h.substring(0, 2), 16);
  const g = parseInt(h.substring(2, 4), 16);
  const b = parseInt(h.substring(4, 6), 16);
  return `rgba(${r},${g},${b},${alpha})`;
}

// ── Boot ─────────────────────────────────────────────────────

async function main() {
  drawerClose.addEventListener("click", closeDrawer);
  drawerBackdrop.addEventListener("click", closeDrawer);
  document.addEventListener("keydown", (e) => {
    if (e.key === "Escape" && !drawer.classList.contains("hidden")) closeDrawer();
  });

  try {
    renderStatus("Loading activities...");
    allActivities = await loadActivities();
    prs = computePRs(allActivities);

    renderStatus("");
    setupFilters();
    setupSorting();
    updateSortIndicators();
    const list = getFilteredActivities();
    renderSummaryChips(list);
    renderActivities(list);

    // log.html#<activity id> opens that activity straight away.
    const wanted = decodeURIComponent(location.hash.slice(1));
    const target = wanted ? allActivities.find((a) => String(a.id) === wanted) : undefined;
    if (target) openDrawer(target);
  } catch (err) {
    console.error("Error fetching activities:", err);
    renderStatus(
      err instanceof Error ? err.message : "An unknown error occurred.",
      true
    );
  }
}

main();