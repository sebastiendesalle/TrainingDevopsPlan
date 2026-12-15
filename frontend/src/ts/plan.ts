import "../css/style.css";
import "../css/plan.css";
import "./pageTop";
import { planData } from "./planData";
import {
  parseWorkout,
  parsePlanDate,
  raceName,
  formatInterval,
  DAY_KEYS,
  DISCIPLINES,
  type DayKey,
  type TrainingWeek,
  zonesLabel,
  type ParsedWorkout,
  type Discipline,
  type PowerTarget,
  type PaceTarget,
  type HrTarget,
  type Segment,
} from "./planParser";
import { planDayExtra } from "./strengthView";
import {
  ATHLETE,
  LAB_TEST,
  OUTDOOR_HR_OFFSET,
  RUN_ZONES,
  pctOfFtp,
  powerZoneFor,
  POWER_ZONES,
  type RunZone,
} from "./athlete";
import {
  type Activity,
  sportConfig,
  normalizeType,
  formatDuration,
  formatClock,
  formatSpeedForType,
  zonesHrText,
  zonePaceText,
  isoDay,
  startOfDay,
  addDays,
} from "./activityMetrics";
import { loadActivities } from "./dataSource";

interface DayModel {
  key: DayKey;
  date: Date;
  workout: ParsedWorkout;
  isToday: boolean;
}

interface WeekModel {
  id: number;
  phase: string;
  type: string;
  start: Date;
  end: Date;
  days: DayModel[];
  plannedRunKm: number;
  swimKm: number;
  bikeMin: number;
  isCurrent: boolean;
  isPast: boolean;
}

interface PhaseModel {
  name: string;
  weeks: WeekModel[];
  races: { name: string; date: Date }[];
}

const overviewEl = document.getElementById("plan-overview")!;
const statusEl = document.getElementById("plan-status")!;
const phasesEl = document.getElementById("plan-phases")!;
const drawer = document.getElementById("day-drawer")!;
const drawerBody = document.getElementById("drawer-body")!;
const drawerBackdrop = document.getElementById("drawer-backdrop")!;
const drawerClose = document.getElementById("drawer-close")!;

const TODAY = startOfDay(new Date());
const COLLAPSED_WEEKS = 5;

let allWeeks: WeekModel[] = [];
const weekCards = new Map<number, HTMLElement>();
let activitiesByDay = new Map<string, Activity[]>();
let hasActuals = false;
let drawerHideTimer: number | undefined;
let drawerDay: { week: WeekModel; day: DayModel } | null = null;

// ── Model building ───────────────────────────────────────────

function buildModel(): PhaseModel[] {
  const rows = (planData as { MainPlan: TrainingWeek[] }).MainPlan.filter(
    (w) => w && typeof w === "object" && w["Week Start"] !== "Week Start"
  );

  // Phases come from the data itself, in first-seen order — so a renamed
  // phase can never fall out of sync with the page again.
  const phases = new Map<string, PhaseModel>();
  let id = 0;

  rows.forEach((row) => {
    const start = parsePlanDate(row["Week Start"]);
    if (!start) return;
    const end = addDays(start, 6);

    const days: DayModel[] = DAY_KEYS.map((key, i) => {
      const date = addDays(start, i);
      return {
        key,
        date,
        workout: parseWorkout(row[key]),
        isToday: date.getTime() === TODAY.getTime(),
      };
    });

    const week: WeekModel = {
      id: id++,
      phase: row.Phase,
      type: row["Week Type"],
      start,
      end,
      days,
      plannedRunKm: Number(row["Total Run km"]) || 0,
      swimKm: days.reduce((s, d) => s + d.workout.swimKm, 0),
      bikeMin: days.reduce((s, d) => s + d.workout.bikeMin, 0),
      isCurrent: TODAY >= start && TODAY <= end,
      isPast: end < TODAY,
    };

    if (!phases.has(row.Phase)) {
      phases.set(row.Phase, { name: row.Phase, weeks: [], races: [] });
    }
    const phase = phases.get(row.Phase)!;
    phase.weeks.push(week);
    days.forEach((d) => {
      if (d.workout.isRace) {
        phase.races.push({ name: raceName(d.workout.raw), date: d.date });
      }
    });
  });

  return [...phases.values()];
}

// ── Formatting helpers ───────────────────────────────────────

function esc(s: string): string {
  return s
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;");
}

function fmtDate(d: Date): string {
  return d.toLocaleDateString("en-BE", { day: "numeric", month: "short", year: "numeric" });
}

function fmtDateShort(d: Date): string {
  return d.toLocaleDateString("en-BE", { day: "numeric", month: "short" });
}

function fmtHours(min: number): string {
  if (min <= 0) return "--";
  const h = Math.floor(min / 60);
  const m = Math.round(min % 60);
  return h > 0 ? `${h}h${m ? String(m).padStart(2, "0") : ""}` : `${m} min`;
}

function paceToSeconds(pace: string): number {
  const [m, s] = pace.split(":").map((n) => parseInt(n, 10));
  return m * 60 + (s || 0);
}

const WEEK_TYPE_TONE: Record<string, string> = {
  up: "accent",
  deload: "good",
  recovery: "teal",
  peak: "warn",
  taper: "purple",
  "taper 1": "purple",
  "taper 2": "purple",
  "taper 3": "purple",
  race: "bad",
  "race sim": "warn",
  test: "teal",
  exams: "muted",
  ski: "teal",
  return: "muted",
  gate: "warn",
};

function weekTypeTone(type: string): string {
  return WEEK_TYPE_TONE[type.toLowerCase()] ?? "muted";
}

// ── Rendering: overview ──────────────────────────────────────

function renderOverview(phases: PhaseModel[]) {
  const total = allWeeks.length;
  const currentWeek = allWeeks.find((w) => w.isCurrent);
  const doneWeeks = allWeeks.filter((w) => w.isPast).length;

  const races = phases
    .flatMap((p) => p.races)
    .sort((a, b) => a.date.getTime() - b.date.getTime());
  const nextRace = races.find((r) => r.date >= TODAY);

  const chips: string[] = [];

  if (currentWeek) {
    const n = allWeeks.indexOf(currentWeek) + 1;
    chips.push(
      chip("Current week", `${n} of ${total}`, esc(currentWeek.phase.split(":")[0]))
    );
    chips.push(chip("This week", `${currentWeek.plannedRunKm} km`, esc(currentWeek.type)));
  } else {
    chips.push(chip("Plan progress", `${doneWeeks} of ${total}`, "weeks done"));
  }

  if (nextRace) {
    const days = Math.round((nextRace.date.getTime() - TODAY.getTime()) / 86400000);
    chips.push(
      chip("Next race", days === 0 ? "Today" : `${days} days`, esc(nextRace.name))
    );
  }

  const planKm = allWeeks.reduce((s, w) => s + w.plannedRunKm, 0);
  chips.push(chip("Plan volume", `${Math.round(planKm)} km`, "running total"));

  overviewEl.innerHTML = chips.join("");
}

function chip(k: string, v: string, note?: string): string {
  return `<div class="stat-chip"><div class="k">${k}</div><div class="v">${v}</div>${
    note ? `<div class="n">${note}</div>` : ""
  }</div>`;
}

// ── Rendering: phases ────────────────────────────────────────

function sparkline(weeks: WeekModel[]): string {
  const values = weeks.map((w) => w.plannedRunKm);
  const max = Math.max(...values, 1);
  const w = 100;
  const h = 20;
  const bw = w / Math.max(values.length, 1);

  const bars = values
    .map((v, i) => {
      const bh = Math.max((v / max) * h, v > 0 ? 1 : 0);
      const fill = weeks[i].isCurrent
        ? "var(--accent)"
        : weeks[i].isPast
        ? "var(--border-strong)"
        : "var(--surface-2)";
      // Inline style, not a fill attribute: var() is only reliable in styles.
      return `<rect x="${(i * bw).toFixed(2)}" y="${(h - bh).toFixed(2)}" width="${(
        bw * 0.72
      ).toFixed(2)}" height="${bh.toFixed(2)}" style="fill:${fill}" />`;
    })
    .join("");

  return `<svg class="spark" viewBox="0 0 ${w} ${h}" preserveAspectRatio="none" aria-hidden="true">${bars}</svg>`;
}

function renderPhase(phase: PhaseModel): HTMLElement {
  const section = document.createElement("section");
  section.className = "phase";

  const weeks = phase.weeks;
  const runKm = weeks.reduce((s, w) => s + w.plannedRunKm, 0);
  const swimKm = weeks.reduce((s, w) => s + w.swimKm, 0);
  const bikeMin = weeks.reduce((s, w) => s + w.bikeMin, 0);
  const hasCurrent = weeks.some((w) => w.isCurrent);

  const summary = [
    `${weeks.length} weeks`,
    `${Math.round(runKm)} km run`,
    swimKm > 0 ? `${Math.round(swimKm)} km swim` : "",
    bikeMin > 0 ? `${Math.round(bikeMin / 60)} h bike` : "",
  ].filter(Boolean);

  section.innerHTML = `
    <div class="phase-head">
      <div class="phase-headings">
        <h2 class="phase-title">${esc(phase.name)}${
    hasCurrent ? '<span class="phase-now">now</span>' : ""
  }</h2>
        <p class="phase-range">${fmtDate(weeks[0].start)} – ${fmtDate(
    weeks[weeks.length - 1].end
  )}</p>
      </div>
      <button class="expand-toggle" type="button">Expand</button>
    </div>
    <div class="phase-meta">
      <p class="phase-summary">${summary.join(" · ")}</p>
      ${sparkline(weeks)}
    </div>
    ${
      phase.races.length
        ? `<p class="phase-races">${phase.races
            .map((r) => `<span class="race-tag">${esc(r.name)} · ${fmtDateShort(r.date)}</span>`)
            .join("")}</p>`
        : ""
    }
    <div class="week-list"></div>
  `;

  const list = section.querySelector(".week-list") as HTMLElement;
  const cards = weeks.map((week) => {
    const card = renderWeekCard(week);
    list.appendChild(card);
    return card;
  });

  const button = section.querySelector(".expand-toggle") as HTMLButtonElement;
  let expanded = false;

  const apply = () => {
    button.textContent = expanded ? "Collapse" : "Expand";
    if (expanded) {
      cards.forEach((c) => c.classList.remove("hidden"));
      return;
    }
    // Collapsed: show a window centred on the current week, else the first few.
    const currentIndex = weeks.findIndex((w) => w.isCurrent);
    let start = 0;
    if (currentIndex !== -1) {
      start = Math.max(0, currentIndex - Math.floor(COLLAPSED_WEEKS / 2));
      start = Math.min(start, Math.max(0, weeks.length - COLLAPSED_WEEKS));
    }
    const end = start + COLLAPSED_WEEKS - 1;
    cards.forEach((c, i) => c.classList.toggle("hidden", i < start || i > end));
  };

  button.addEventListener("click", () => {
    expanded = !expanded;
    apply();
  });
  apply();

  return section;
}

function renderWeekCard(week: WeekModel): HTMLElement {
  const card = document.createElement("article");
  card.className = "week-card";
  if (week.isCurrent) card.classList.add("is-current");
  if (week.isPast) card.classList.add("is-past");

  const totals = [
    `${week.plannedRunKm} km run`,
    week.swimKm > 0 ? `${week.swimKm.toFixed(1)} km swim` : "",
    week.bikeMin > 0 ? `${fmtHours(week.bikeMin)} bike` : "",
  ].filter(Boolean);

  const actual = weekActualRunKm(week);
  const actualHtml =
    actual !== null
      ? `<span class="week-actual ${
          actual >= week.plannedRunKm * 0.9 ? "ok" : "under"
        }">${actual.toFixed(1)} km actual</span>`
      : "";

  card.innerHTML = `
    <header class="week-head">
      <div class="week-when">
        <span class="week-dates">${fmtDateShort(week.start)} – ${fmtDateShort(
    week.end
  )}</span>
        <span class="week-badge tone-${weekTypeTone(week.type)}">${esc(week.type)}</span>
        ${week.isCurrent ? '<span class="week-badge tone-now">This week</span>' : ""}
      </div>
      <div class="week-totals">${totals
        .map((t) => `<span>${t}</span>`)
        .join("")}${actualHtml}</div>
    </header>
    <div class="day-grid">
      ${week.days.map((day) => renderDayTile(week, day)).join("")}
    </div>
  `;

  card.querySelectorAll<HTMLButtonElement>(".day-tile").forEach((tile) => {
    tile.addEventListener("click", () => {
      const dayIndex = Number(tile.dataset.day);
      openDrawer(week, week.days[dayIndex]);
    });
  });

  weekCards.set(week.id, card);
  return card;
}

// Garmin data arrives after the plan is already on screen, so patch the
// finished cards in place rather than re-rendering (which would collapse
// any phase the reader had already expanded).
function applyActuals() {
  allWeeks.forEach((week) => {
    const actual = weekActualRunKm(week);
    if (actual === null) return;
    const totals = weekCards.get(week.id)?.querySelector(".week-totals");
    if (!totals || totals.querySelector(".week-actual")) return;

    const span = document.createElement("span");
    span.className = `week-actual ${
      actual >= week.plannedRunKm * 0.9 ? "ok" : "under"
    }`;
    span.textContent = `${actual.toFixed(1)} km actual`;
    totals.appendChild(span);
  });
}

function renderDayTile(week: WeekModel, day: DayModel): string {
  const w = day.workout;
  const classes = [
    "day-tile",
    `d-${w.primary}`,
    w.isRest ? "is-rest" : "",
    day.isToday ? "is-today" : "",
  ]
    .filter(Boolean)
    .join(" ");

  const dots = w.disciplines
    .filter((d) => d !== "rest")
    .map(
      (d) =>
        `<span class="d-dot" style="background-color:${DISCIPLINES[d].color}" title="${DISCIPLINES[d].label}"></span>`
    )
    .join("");

  return `
    <button class="${classes}" type="button" data-day="${week.days.indexOf(day)}">
      <span class="day-top">
        <span class="day-name">${day.key}</span>
        <span class="day-dots">${dots}</span>
      </span>
      <span class="day-title">${esc(w.headline)}</span>
      ${
        w.chip || w.sub
          ? `<span class="day-sub">${
              w.chip
                ? `<span class="zone-mini" style="--zc:${w.chip.color}" title="${esc(w.chip.title)}">${esc(
                    w.chip.label
                  )}</span> `
                : ""
            }${esc(w.sub ?? "")}</span>`
          : ""
      }
    </button>`;
}

// ── Actuals from Garmin ──────────────────────────────────────

function weekActualRunKm(week: WeekModel): number | null {
  if (!hasActuals || !week.isPast) return null;
  let km = 0;
  for (let i = 0; i < 7; i++) {
    const acts = activitiesByDay.get(isoDay(addDays(week.start, i))) ?? [];
    km += acts
      .filter((a) => normalizeType(a.type) === "running")
      .reduce((s, a) => s + a.distance_km, 0);
  }
  return km;
}

// ── Drawer ───────────────────────────────────────────────────

function powerBlock(targets: PowerTarget[]): string {
  if (!targets.length) return "";

  const rows = targets
    .map((t) => {
      const hi = t.hi ?? t.lo;
      const zLo = powerZoneFor(t.lo);
      const zHi = powerZoneFor(hi);
      const zoneLabel =
        zLo.zone === zHi.zone
          ? `Z${zLo.zone} ${zLo.label}`
          : `Z${zLo.zone} ${zLo.label} – Z${zHi.zone} ${zHi.label}`;

      // Zone strip runs 0–150% of FTP; overlay marks the prescribed range.
      const SCALE = 150;
      const segs = POWER_ZONES.filter((z) => z.loPct < 1.5)
        .map(
          (z) =>
            `<span style="flex:${(Math.min(z.hiPct, 1.5) - z.loPct) * 100};background-color:${
              z.color
            }"></span>`
        )
        .join("");
      const left = (pctOfFtp(t.lo) / SCALE) * 100;
      const width = Math.max(((pctOfFtp(hi) - pctOfFtp(t.lo)) / SCALE) * 100, 1.5);

      return `
        <div class="power-row">
          <div class="power-head">
            <span class="power-watts">${t.lo}${t.hi ? `–${t.hi}` : ""} W</span>
            <span class="power-pct">${Math.round(pctOfFtp(t.lo))}${
        t.hi ? `–${Math.round(pctOfFtp(hi))}` : ""
      }% FTP</span>
          </div>
          <div class="zone-strip">
            <div class="zone-segments">${segs}</div>
            <div class="zone-range" style="left:${left.toFixed(1)}%;width:${width.toFixed(
        1
      )}%"></div>
          </div>
          <div class="zone-caption">${zoneLabel}</div>
        </div>`;
    })
    .join("");

  return `
    <div class="section-header">Power targets · FTP ${ATHLETE.ftpWatts} W</div>
    ${rows}`;
}

// ── Targets: paces, heart rates and the whole-run estimate ───
//
// Each pace says what it's for. Rep paces and last-km paces only cover part
// of the run, so they're labelled as such and never turned into a finish
// time; the whole session gets its own estimate instead.

function paceValue(p: PaceTarget): string {
  return `${p.lo}${p.hi ? `–${p.hi}` : ""} /${p.unit}`;
}

// The pace guide of a span of zones, from the lab.
function zonesPaceText(zones: RunZone[]): string {
  const fasts = zones.map((z) => z.fast).filter((f) => f > 0);
  const fast = fasts.length ? Math.min(...fasts) : 0;
  const slow = zones.some((z) => !z.slow) ? 0 : Math.max(...zones.map((z) => z.slow));
  return zonePaceText({ fast, slow });
}

function zoneValue(zones: RunZone[]): string {
  return `${zonesLabel(zones)} · ${zonesHrText(zones)}`;
}

function fmtMinutes(min: number): string {
  const m = Math.round(min);
  return m >= 60 ? `${Math.floor(m / 60)}h${String(m % 60).padStart(2, "0")}` : `${m} min`;
}

function runTargetRows(seg: Segment): string[] {
  const run = seg.run!;
  const rows: string[] = [];
  const simple = run.hr.length === 1 && !run.hr[0].pace;

  run.hr.forEach((t) => {
    if (t.pace) {
      // The pace leads; the zones say what that pace means for heart rate.
      const p = t.pace;
      const notes = [zoneValue(t.zones)];
      if (p.role === "interval" || p.role === "block") {
        // The lab's heart rates read high for fast outdoor running.
        const lo = Math.min(...t.zones.map((z) => z.lo)) - OUTDOOR_HR_OFFSET;
        const hi = Math.max(...t.zones.map((z) => z.hi)) - OUTDOOR_HR_OFFSET;
        notes.push(`outdoors expect about ${lo}–${hi} bpm; run it by pace`);
      }
      if (p.role === "interval" && run.jogMin) notes.push(`${run.jogMin} min jog between`);
      if (p.role === "block" && t.note) notes.push(t.note);
      // Only a whole-run pace implies a finish time.
      if (p.role === "whole" && seg.distanceKm > 0) {
        const lo = paceToSeconds(p.lo) * seg.distanceKm;
        const hi = paceToSeconds(p.hi ?? p.lo) * seg.distanceKm;
        notes.push(
          lo === hi
            ? `≈ ${formatDuration(lo)} for ${seg.distanceKm.toFixed(1)} km`
            : `≈ ${formatDuration(lo)}–${formatDuration(hi)} for ${seg.distanceKm.toFixed(1)} km`
        );
      }
      const label =
        p.role === "interval"
          ? `Interval pace · ${p.label.replace(/^Intervals /, "")}`
          : p.role === "block"
          ? `Block pace · ${p.label.replace(/ block$/, "")}`
          : p.role === "brick"
          ? "Brick run pace"
          : p.role === "race"
          ? "Race run pace"
          : p.role === "finish"
          ? `${p.label} pace`
          : "Target pace";
      rows.push(detailRow(label, paceValue(p), notes.join(" · ")));
    } else {
      const notes = [`pace guide ${zonesPaceText(t.zones)}`];
      if (t.note) notes.push(t.note);
      rows.push(detailRow(simple ? "Heart rate" : t.label, zoneValue(t.zones), notes.join(" · ")));
    }
  });

  if (run.estimate) {
    rows.push(
      detailRow(
        "Whole run",
        `≈ ${fmtMinutes(run.estimate.minutes)} · ${formatClock(run.estimate.paceSec)} /km avg`,
        "an estimate, not a target: the hard part at its own pace, the rest easy"
      )
    );
  }
  return rows;
}

// The running zones as a strip, with each target outlined: the point of the
// session solid, the easy running around it dashed.
const STRIP_FROM = 120;

function hrStrip(targets: HrTarget[]): string {
  const top = ATHLETE.maxHr;
  const at = (bpm: number) =>
    Math.max(0, Math.min(1, (bpm - STRIP_FROM) / (top - STRIP_FROM))) * 100;
  const segs = RUN_ZONES.map((z, i) => {
    const to = i === RUN_ZONES.length - 1 ? top : z.hi;
    return `<span style="flex:${to - Math.max(z.lo, STRIP_FROM)};background-color:${z.color}"></span>`;
  }).join("");
  const ranges = targets
    .map((t) => {
      const lo = Math.max(STRIP_FROM, Math.min(...t.zones.map((z) => z.lo)));
      const hi = Math.max(...t.zones.map((z) => z.hi));
      return `<div class="zone-range${t.main ? "" : " is-secondary"}" style="left:${at(lo).toFixed(
        1
      )}%;width:${Math.max(at(hi) - at(lo), 1.5).toFixed(1)}%"></div>`;
    })
    .join("");
  const ticks = [STRIP_FROM, ...RUN_ZONES.slice(1).map((z) => z.lo), top]
    .map((bpm) => `<span style="left:${at(bpm).toFixed(1)}%">${bpm}</span>`)
    .join("");
  return `
    <div class="hr-strip">
      <div class="zone-strip"><div class="zone-segments">${segs}</div>${ranges}</div>
      <div class="zone-ticks">${ticks}</div>
    </div>`;
}

function targetsBlock(w: ParsedWorkout): string {
  // Each run gets its rows with its own zone strip right under them; swim
  // and speed targets follow in a list of their own.
  const parts: string[] = [];
  const other: string[] = [];
  const runs = w.segments.filter((s) => s.run);
  const list = (rows: string[]) => `<div class="detail-list">${rows.join("")}</div>`;

  w.segments.forEach((seg) => {
    if (seg.run) {
      // Two runs in one day get a heading each.
      const rows = runs.length > 1 ? [`<div class="detail-sub">${esc(seg.label)}</div>`] : [];
      rows.push(...runTargetRows(seg));
      parts.push(list(rows) + hrStrip(seg.run.hr));
    }
    seg.paces
      .filter((p) => p.unit === "100m")
      .forEach((p) =>
        other.push(
          detailRow(
            p.role === "interval" ? `Swim interval pace · ${p.label.replace(/^Intervals /, "")}` : "Target swim pace",
            paceValue(p)
          )
        )
      );
  });
  w.speedTargets.forEach((s) => other.push(detailRow("Target speed", s)));
  if (w.hrTarget) other.push(detailRow("Planned heart rate", w.hrTarget));
  if (other.length) parts.push(list(other));

  if (!parts.length) return "";
  return `<div class="section-header">Targets</div>
    ${parts.join("")}
    ${runs.length ? `<p class="drawer-note zone-source">Heart rates and pace guides come from your lab test of ${labDay()}.</p>` : ""}`;
}

function labDay(): string {
  const [y, m, d] = LAB_TEST.date.split("-").map(Number);
  return fmtDate(new Date(y, m - 1, d));
}

function detailRow(label: string, value: string, note = ""): string {
  return `<div class="detail-row"><span class="dl">${label}</span><span class="dv">${esc(
    value
  )}</span>${note ? `<span class="dn">${esc(note)}</span>` : ""}</div>`;
}

function actualBlock(day: DayModel): string {
  if (!hasActuals || day.date > TODAY) return "";
  const acts = activitiesByDay.get(isoDay(day.date)) ?? [];

  if (!acts.length) {
    return `<div class="section-header">What you did</div><p class="drawer-note">No activity recorded on this day.</p>`;
  }

  const rows = acts
    .map((a) => {
      const type = normalizeType(a.type);
      const cfg = sportConfig(type);
      const bits = [
        a.distance_km > 0 ? `${a.distance_km.toFixed(2)} km` : "",
        formatDuration(a.duration_sec),
        a.avg_speed > 0 ? formatSpeedForType(a.avg_speed, type) : "",
        a.avg_hr > 0 ? `avg ${a.avg_hr}${a.max_hr ? ` · max ${a.max_hr}` : ""} bpm` : "",
      ].filter(Boolean);
      return `<div class="actual-row">
        <span class="sport-pill"><span class="sport-dot" style="background-color:${cfg.color}"></span>${cfg.label}</span>
        <span class="actual-bits">${bits.join(" · ")}</span>
      </div>`;
    })
    .join("");

  return `<div class="section-header">What you did</div><div class="actual-list">${rows}</div>`;
}

function openDrawer(week: WeekModel, day: DayModel) {
  const w = day.workout;

  const pills = w.disciplines
    .map(
      (d: Discipline) =>
        `<span class="sport-pill"><span class="sport-dot" style="background-color:${DISCIPLINES[d].color}"></span>${DISCIPLINES[d].label}</span>`
    )
    .join("");

  const extra = planDayExtra(w, week.type, day.date);

  const metrics: [string, string][] = [];
  if (w.runKm > 0) metrics.push(["Run", `${w.runKm.toFixed(1)} km`]);
  if (w.swimKm > 0) metrics.push(["Swim", `${w.swimKm.toFixed(1)} km`]);
  if (w.bikeMin > 0) metrics.push(["Bike", fmtHours(w.bikeMin)]);
  if (extra?.session) metrics.push(["Strength", extra.session.name]);
  metrics.push(["Week type", week.type]);

  drawerBody.innerHTML = `
    <div class="drawer-head">
      <div class="pill-row">${pills}</div>
      <h2 class="drawer-title">${esc(w.headline)}</h2>
      <div class="drawer-sub">${day.date.toLocaleDateString("en-BE", {
        weekday: "long",
        day: "numeric",
        month: "long",
        year: "numeric",
      })} · ${esc(week.phase)}</div>
    </div>

    <div class="metric-grid">
      ${metrics
        .map(
          ([k, v]) =>
            `<div class="metric-cell"><div class="mk">${k}</div><div class="mv">${esc(
              v
            )}</div></div>`
        )
        .join("")}
    </div>

    ${targetsBlock(w)}
    ${powerBlock(w.powerTargets)}
    ${
      w.intervals.length
        ? `<div class="section-header">Intervals</div><p class="interval-row">${w.intervals
            .map((i) => `<span class="interval-tag">${esc(formatInterval(i))}</span>`)
            .join("")}</p>`
        : ""
    }

    ${extra?.html ?? ""}

    <div class="section-header">Prescription</div>
    <p class="prescription">${esc(w.raw)}</p>

    ${actualBlock(day)}
  `;

  drawerDay = { week, day };
  if (drawerHideTimer !== undefined) window.clearTimeout(drawerHideTimer);
  drawer.classList.remove("hidden");
  drawerBackdrop.classList.remove("hidden");
  drawer.setAttribute("aria-hidden", "false");
  drawer.scrollTop = 0;
  requestAnimationFrame(() => drawer.classList.add("open"));
}

function closeDrawer() {
  drawerDay = null;
  drawer.classList.remove("open");
  drawer.setAttribute("aria-hidden", "true");
  drawerBackdrop.classList.add("hidden");
  drawerHideTimer = window.setTimeout(() => drawer.classList.add("hidden"), 200);
}

// ── Boot ─────────────────────────────────────────────────────

async function main() {
  drawerClose.addEventListener("click", closeDrawer);
  drawerBackdrop.addEventListener("click", closeDrawer);
  document.addEventListener("keydown", (e) => {
    if (e.key === "Escape" && !drawer.classList.contains("hidden")) closeDrawer();
  });

  const phases = buildModel();
  allWeeks = phases.flatMap((p) => p.weeks);

  if (!allWeeks.length) {
    statusEl.innerHTML = `<p class="error">No training weeks found in the plan.</p>`;
    return;
  }

  statusEl.classList.add("hidden");
  renderOverview(phases);
  phases.forEach((p) => phasesEl.appendChild(renderPhase(p)));

  // plan.html#2026-10-27 (linked from home and the log) opens that day.
  const wanted = location.hash.slice(1);
  const target = allWeeks
    .flatMap((week) => week.days.map((day) => ({ week, day })))
    .find(({ day }) => isoDay(day.date) === wanted);
  const targetCard = target ? weekCards.get(target.week.id) : undefined;
  const focus =
    targetCard && !targetCard.classList.contains("hidden")
      ? targetCard
      : document.querySelector(".week-card.is-current");
  focus?.scrollIntoView({ behavior: "smooth", block: "center" });
  if (target) openDrawer(target.week, target.day);

  // Actuals are a bonus: the plan must still render if the API is down.
  try {
    const activities = await loadActivities();
    activitiesByDay = new Map();
    activities.forEach((a) => {
      const key = isoDay(new Date(a.start_time));
      if (!activitiesByDay.has(key)) activitiesByDay.set(key, []);
      activitiesByDay.get(key)!.push(a);
    });
    hasActuals = true;
    applyActuals();
    // A drawer opened before the data arrived still lacks "What you did".
    if (drawerDay) openDrawer(drawerDay.week, drawerDay.day);
  } catch (err) {
    console.warn("Plan: activities unavailable, showing plan only.", err);
  }
}

main();
