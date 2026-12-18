import "../css/style.css";
import "../css/stats.css";
import "./pageTop";
import {
  Chart,
  BarController,
  BarElement,
  LineController,
  LineElement,
  PointElement,
  ArcElement,
  DoughnutController,
  LinearScale,
  CategoryScale,
  Tooltip,
  Legend,
  Filler,
  type TooltipItem,
} from "chart.js";
import {
  type Activity,
  sportConfig,
  normalizeType,
  formatDuration,
  formatPace,
  trimp,
  riegelTime,
  fitnessSeries,
  formVerdict,
  mondayKey,
  mondayOf,
  isoDay,
  addDays,
  shortDate,
  startOfDay,
  formatClock,
  zoneHrText,
  zonePaceText,
  hrZoneFor,
  isTreadmill,
  type BestEffort,
  type Lap,
} from "./activityMetrics";
import {
  ATHLETE,
  LAB_TEST,
  type RunZone,
  ONTRACX,
  RUN_ZONES,
  SPEED_ONLY_ZONES,
  wattsPerKg,
  ftpRating,
  ftpTestOn,
  FTP_TESTS,
  pctOfMaxSpeed,
  impactPerKm,
  leftRightPct,
} from "./athlete";
import { loadActivities, loadBestEfforts, loadLaps } from "./dataSource";
import {
  EFFORTS,
  bestEffortsIn,
  forYear,
  honours,
  totals,
  yearOverYear,
  yearsIn,
  type Race,
  type YearKey,
} from "./years";
import { planData } from "./planData";
import { DAY_KEYS, parsePlanDate, parseWorkout, raceName, type TrainingWeek } from "./planParser";

Chart.register(
  BarController,
  BarElement,
  LineController,
  LineElement,
  PointElement,
  ArcElement,
  DoughnutController,
  LinearScale,
  CategoryScale,
  Tooltip,
  Legend,
  Filler
);

const C = {
  text: "rgba(255,255,255,0.6)",
  grid: "#3d3d44",
  accent: "#6c8cff",
  good: "#80cf80",
  warn: "#f0c040",
  bad: "#ff6b6b",
};

const BEST_EFFORTS = [
  { label: "5K", km: 5 },
  { label: "10K", km: 10 },
  { label: "Half Marathon", km: 21.0975 },
  { label: "Marathon", km: 42.195 },
];

const isRun = (a: Activity) => normalizeType(a.type) === "running";

function getMonthKey(d: Date): string {
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}`;
}
function getMonthLabel(key: string): string {
  const [y, m] = key.split("-");
  return new Date(+y, +m - 1, 1).toLocaleDateString("en-BE", {
    month: "short",
    year: "numeric",
  });
}

// ── YTD ──────────────────────────────────────────────────────

// ── The chosen year: totals, honours, monthly summary ────────

let selectedYear: YearKey = new Date().getFullYear();

function yearLabel(y: YearKey): string {
  return y === "all" ? "All time" : String(y);
}

function renderTotals(activities: Activity[]) {
  const acts = forYear(activities, selectedYear);
  const t = totals(acts);
  document.getElementById("totals-title")!.textContent = `Totals · ${yearLabel(selectedYear)}`;
  document.getElementById("ytd-cards")!.innerHTML = card([
    ["Activities", String(t.activities), "accent"],
    ["Total Time", formatDuration(t.seconds), "accent"],
    ["Running", `${t.runKm.toFixed(0)} km`, "good"],
    ["Cycling", t.rideSeconds ? formatDuration(t.rideSeconds) : "--", "warn"],
    ["Swimming", `${t.swimKm.toFixed(1)} km`, "accent"],
    ["Strength", `${t.strength} sessions`, "warn"],
    ["Total Load", String(Math.round(t.load)), "good"],
  ]);
  const year = selectedYear;
  const thisYear = year === new Date().getFullYear();
  const first = t.firstDay;
  const startsLate = !!first && year !== "all" && first.slice(5, 7) !== "01";
  document.getElementById("totals-note")!.textContent = !t.activities
    ? "Nothing logged in this year yet."
    : thisYear
    ? "So far this year. On 1 January the new year starts here, and this one stays one tap away."
    : startsLate && first
    ? `Your Garmin history starts on ${shortDate(new Date(first + "T00:00:00"))} ${first.slice(0, 4)}.`
    : "";
}

function renderHonours(activities: Activity[], efforts: BestEffort[], races: Race[]) {
  const list = honours(selectedYear, activities, efforts, races);
  document.getElementById("honours-title")!.textContent =
    selectedYear === "all" ? "Best Ever" : `Best of ${selectedYear}`;
  const el = document.getElementById("honour-cards")!;
  if (!list.length) {
    el.innerHTML = `<p class="chart-note">Nothing here yet for ${yearLabel(selectedYear)}.</p>`;
    return;
  }
  el.innerHTML = list
    .map((h) => {
      const inner = `
        <div class="honour-title">${h.title}</div>
        <div class="honour-value">${h.value}</div>
        <div class="pr-meta">${h.detail}${h.date ? ` · ${shortDate(new Date(h.date + "T00:00:00"))} ${h.date.slice(0, 4)}` : ""}</div>`;
      return h.activityId
        ? `<a class="stat-card honour-card" href="log.html#${h.activityId}">${inner}</a>`
        : `<div class="stat-card honour-card">${inner}</div>`;
    })
    .join("");
}

function renderYearSwitch(activities: Activity[], rerender: () => void) {
  const el = document.getElementById("year-switch")!;
  const options: YearKey[] = [...yearsIn(activities), "all"];
  el.innerHTML = options
    .map(
      (y) =>
        `<button type="button" class="year-pill${y === selectedYear ? " active" : ""}" data-year="${y}">${yearLabel(y)}</button>`
    )
    .join("");
  el.querySelectorAll<HTMLButtonElement>(".year-pill").forEach((btn) =>
    btn.addEventListener("click", () => {
      const v = btn.dataset.year!;
      selectedYear = v === "all" ? "all" : Number(v);
      el.querySelectorAll(".year-pill").forEach((b) => b.classList.toggle("active", b === btn));
      rerender();
    })
  );
}

function renderYearOverYear(activities: Activity[], efforts: BestEffort[]) {
  const years = yearsIn(activities).filter((y) => forYear(activities, y).length);
  const rows = yearOverYear(years, activities, efforts);
  const head = years
    .map((y) => {
      const first = totals(forYear(activities, y)).firstDay;
      const late = first && !first.startsWith(`${y}-01`);
      const partial = y === new Date().getFullYear() ? "so far" : late ? `from ${shortDate(new Date(first + "T00:00:00"))}` : "";
      return `<th>${y}${partial ? `<span class="lab-dim yoy-sub">${partial}</span>` : ""}</th>`;
    })
    .join("");
  document.getElementById("yoy-table")!.innerHTML = `
    <table class="lab-table yoy-table">
      <thead><tr><th></th>${head}</tr></thead>
      <tbody>${rows
        .map((r) => `<tr><td class="lab-dim">${r.label}</td>${r.values.map((v) => `<td>${v}</td>`).join("")}</tr>`)
        .join("")}</tbody>
    </table>`;
}

function card(rows: [string, string, string][]): string {
  return rows
    .map(
      ([k, v, accent]) => `
      <div class="stat-card accent-${accent}">
        <div class="stat-label">${k}</div>
        <div class="stat-value">${v}</div>
      </div>`
    )
    .join("");
}

// ── Consistency ──────────────────────────────────────────────

function renderConsistency(activities: Activity[]) {
  const today = startOfDay(new Date());
  const days = new Set(activities.map((a) => isoDay(new Date(a.start_time))));

  let active28 = 0;
  for (let i = 0; i < 28; i++) {
    if (days.has(isoDay(addDays(today, -i)))) active28++;
  }

  // Consecutive weeks (ending this week) with at least one activity.
  const weeks = new Set(activities.map((a) => mondayKey(new Date(a.start_time))));
  let streak = 0;
  let cursor = mondayOf(today);
  while (weeks.has(isoDay(cursor))) {
    streak++;
    cursor = addDays(cursor, -7);
  }

  // Avg activities / week over last 8 weeks.
  const eightWeeksAgo = addDays(today, -56);
  const recent = activities.filter(
    (a) => new Date(a.start_time) >= eightWeeksAgo
  );
  const perWeek = (recent.length / 8).toFixed(1);

  const longestSession = activities.reduce(
    (m, a) => Math.max(m, a.duration_sec),
    0
  );

  document.getElementById("consistency-cards")!.innerHTML = card([
    ["Active days / 28", `${active28}`, "good"],
    ["Week streak", `${streak}`, "accent"],
    ["Activities / week", perWeek, "accent"],
    ["Longest session", formatDuration(longestSession), "warn"],
  ]);
}

// ── Monthly ──────────────────────────────────────────────────

function renderMonthly(activities: Activity[]) {
  const monthMap = new Map<string, Activity[]>();
  activities.forEach((a) => {
    const key = getMonthKey(new Date(a.start_time));
    if (!monthMap.has(key)) monthMap.set(key, []);
    monthMap.get(key)!.push(a);
  });

  const keys = [...monthMap.keys()].sort();
  const months =
    selectedYear === "all"
      ? keys.slice(-6)
      : keys.filter((k) => k.startsWith(`${selectedYear}-`));
  document.getElementById("monthly-title")!.textContent = `Monthly Summary · ${
    selectedYear === "all" ? "last 6 months" : selectedYear
  }`;

  document.getElementById("monthly-cards")!.innerHTML = months
    .map((key) => {
      const acts = monthMap.get(key)!;
      const runs = acts.filter(isRun);
      const totalDist = acts.reduce((s, a) => s + a.distance_km, 0);
      const runDist = runs.reduce((s, a) => s + a.distance_km, 0);
      const totalTime = acts.reduce((s, a) => s + a.duration_sec, 0);
      const validRuns = runs.filter((a) => a.avg_speed > 0);
      const avgPaceSec = validRuns.length
        ? validRuns.reduce((s, a) => s + 1000 / a.avg_speed, 0) / validRuns.length
        : 0;
      const avgPaceStr = avgPaceSec
        ? `${Math.floor(avgPaceSec / 60)}:${Math.floor(avgPaceSec % 60)
            .toString()
            .padStart(2, "0")} /km`
        : "--";

      return `
        <div class="stat-card month-card">
          <div class="month-label">${getMonthLabel(key)}</div>
          <div class="month-row"><span>Activities</span><span>${acts.length}</span></div>
          <div class="month-row"><span>Total Distance</span><span>${totalDist.toFixed(
            1
          )} km</span></div>
          <div class="month-row"><span>Running Distance</span><span>${runDist.toFixed(
            1
          )} km</span></div>
          <div class="month-row"><span>Total Time</span><span>${formatDuration(
            totalTime
          )}</span></div>
          <div class="month-row"><span>Avg Run Pace</span><span>${avgPaceStr}</span></div>
        </div>`;
    })
    .join("");
}

// ── Race predictions ─────────────────────────────────────────

// Actual bests: the fastest real run you have logged near each distance.
// All-time records. Best efforts come from each run's per-second track
// (cleaned of GPS jumps), so a fast 5 km inside a 10 Miles race counts.
// Until those have synced, whole runs of about the right length stand in.
function renderPRCards(activities: Activity[], efforts: BestEffort[]) {
  const el = document.getElementById("pr-cards")!;
  const note = document.getElementById("pr-note")!;
  const runs = activities.filter((a) => isRun(a) && a.avg_speed > 0);
  const dateOf = (iso: string) =>
    new Date(iso.slice(0, 10) + "T00:00:00").toLocaleDateString("en-BE", { day: "numeric", month: "short", year: "numeric" });
  const cardFor = (label: string, seconds: number, metres: number, iso: string, id: string | number) => `
    <a class="stat-card pr-card" href="log.html#${id}">
      <div class="pr-distance">${label}</div>
      <div class="pr-time">${formatDuration(seconds)}</div>
      <div class="pr-meta">${formatDuration((seconds / metres) * 1000)} /km · ${dateOf(iso)}</div>
    </a>`;

  const best = bestEffortsIn(efforts, "all");
  let cards: string[];
  if (best.size) {
    cards = EFFORTS.filter(({ m }) => best.has(m)).map(({ m, label }) => {
      const e = best.get(m)!;
      return cardFor(label, e.seconds, m, e.start_time, e.activity_id);
    });
    const synced = activities.filter((a) => isRun(a) && a.streams_fetched).length;
    note.textContent =
      `Your fastest stretch over each distance inside any run, from Garmin's per-second data with GPS jumps filtered out.` +
      (synced < runs.length ? ` ${synced} of ${runs.length} runs synced so far; older ones are still coming in.` : "");
  } else {
    cards = BEST_EFFORTS.flatMap(({ label, km }) => {
      const window = runs.filter((a) => a.distance_km >= km * 0.98 && a.distance_km <= km * 1.08);
      if (!window.length) return [];
      const run = window.reduce((b, a) => (a.avg_speed > b.avg_speed ? a : b));
      return [cardFor(label, run.duration_sec, run.distance_km * 1000, run.start_time, run.id)];
    });
    note.textContent = "Whole runs of about each distance, until your runs' per-second data has synced.";
  }

  const longest = runs.filter((a) => !isTreadmill(a)).reduce<Activity | null>((b, a) => (!b || a.distance_km > b.distance_km ? a : b), null);
  if (longest) {
    cards.push(`
      <a class="stat-card pr-card" href="log.html#${longest.id}">
        <div class="pr-distance">Longest run</div>
        <div class="pr-time">${longest.distance_km.toFixed(1)} km</div>
        <div class="pr-meta">${formatDuration(longest.duration_sec)} · ${dateOf(longest.start_time)}</div>
      </a>`);
  }
  el.innerHTML = cards.join("") || `<div class="stat-card pr-card"><div class="pr-time">No runs yet</div></div>`;
}

// ── Athlete profile ──────────────────────────────────────────

function renderAthlete(activities: Activity[]) {
  const wkg = wattsPerKg();
  const rating = ftpRating(wkg);
  // The latest ride on one of the plan's FTP test days: its best 20 minutes
  // is the test. (An ordinary ride's best 20 minutes says nothing about FTP.)
  const testDays = new Set<string>();
  (planData as { MainPlan: TrainingWeek[] }).MainPlan.forEach((row) => {
    const start = parsePlanDate(row["Week Start"]);
    if (!start) return;
    DAY_KEYS.forEach((k, i) => {
      if (/FTP\s+TEST/i.test(row[k])) testDays.add(isoDay(addDays(start, i)));
    });
  });
  const test = activities
    .filter(
      (a) =>
        normalizeType(a.type) === "cycling" &&
        (a.max20_power ?? 0) > 0 &&
        testDays.has(isoDay(new Date(a.start_time)))
    )
    .sort((a, b) => new Date(b.start_time).getTime() - new Date(a.start_time).getTime())[0];
  // A worked-out test (FTP_TESTS) beats the sum; a test ride newer than
  // the last worked-out one shows the sum, which assumes an even 20 minutes.
  const best20 = test?.max20_power ?? 0;
  const testDay = test ? isoDay(new Date(test.start_time)) : "";
  const latest = FTP_TESTS[FTP_TESTS.length - 1];
  const recorded = (test && ftpTestOn(testDay)) ?? (latest && (!test || latest.date > testDay) ? latest : undefined);
  const testLine = recorded
    ? `test ${shortDate(new Date(recorded.date))}: ${recorded.minutes} min at ${recorded.watts} W`
    : best20
      ? `test ${shortDate(new Date(test!.start_time))}: 0.95 × ${Math.round(best20)} W = ${Math.round(
          best20 * 0.95
        )} W if held 20 min`
      : "";

  document.getElementById("athlete-cards")!.innerHTML = `
    <div class="stat-card accent-warn">
      <div class="stat-label">Cycling FTP</div>
      <div class="stat-value">${ATHLETE.ftpWatts} W</div>
      ${testLine ? `<div class="pr-meta">${testLine}</div>` : ""}
    </div>
    <div class="stat-card">
      <div class="stat-label">Power to weight</div>
      <div class="stat-value" style="color:${rating.color}">${wkg.toFixed(2)} W/kg</div>
      <div class="pr-meta">${rating.label}</div>
    </div>
    <div class="stat-card">
      <div class="stat-label">Weight</div>
      <div class="stat-value">${ATHLETE.weightKg} kg</div>
    </div>
    <div class="stat-card accent-bad">
      <div class="stat-label">Max / rest HR</div>
      <div class="stat-value">${ATHLETE.maxHr} / ${ATHLETE.restHr}</div>
      <div class="pr-meta">drives the effort score</div>
    </div>`;
}

// ── Running lab test ─────────────────────────────────────────

function kmhPace(kmh: number): string {
  return `${formatClock(3600 / kmh)} /km`;
}

function renderLab() {
  const [y, m, d] = LAB_TEST.date.split("-").map(Number);
  const when = new Date(y, m - 1, d).toLocaleDateString("en-BE", {
    day: "numeric",
    month: "short",
    year: "numeric",
  });
  document.getElementById("lab-title")!.textContent = `Running Lab Test · ${when}`;

  const aet = LAB_TEST.aerobic;
  const ant = LAB_TEST.anaerobic;
  const max = LAB_TEST.max;
  const aetPct = pctOfMaxSpeed(aet.kmh);
  const goalKmh = (LAB_TEST.max.kmh * LAB_TEST.aerobicGoalPct) / 100;

  document.getElementById("lab-cards")!.innerHTML = `
    <div class="stat-card accent-good lab-card">
      <div class="stat-label">Aerobic threshold</div>
      <div class="stat-value">${aet.hr} bpm</div>
      <div class="pr-meta">${kmhPace(aet.kmh)} · ${aet.kmh.toFixed(1)} km/h · ${aet.lactate} mmol/l</div>
      <div class="lab-goal" title="Aerobic threshold speed as a share of your max test speed">
        <div class="lab-goal-track">
          <div class="lab-goal-fill" style="width:${aetPct.toFixed(1)}%"></div>
          <div class="lab-goal-mark" style="left:${LAB_TEST.aerobicGoalPct}%"></div>
        </div>
        <div class="pr-meta">${Math.round(aetPct)}% of max speed · goal ~${LAB_TEST.aerobicGoalPct}% (≈ ${kmhPace(
    goalKmh
  )})</div>
      </div>
    </div>
    <div class="stat-card accent-warn">
      <div class="stat-label">Anaerobic threshold</div>
      <div class="stat-value">${ant.hr} bpm</div>
      <div class="pr-meta">${kmhPace(ant.kmh)} · ${ant.kmh.toFixed(1)} km/h · ${Math.round(
    pctOfMaxSpeed(ant.kmh)
  )}% of max</div>
    </div>
    <div class="stat-card accent-bad">
      <div class="stat-label">Max</div>
      <div class="stat-value">${max.hr} bpm</div>
      <div class="pr-meta">${kmhPace(max.kmh)} · ${max.kmh.toFixed(1)} km/h · ${max.lactate} mmol/l</div>
    </div>
    <div class="stat-card">
      <div class="stat-label">Load tolerance</div>
      <div class="stat-value">${ONTRACX.tolerance}</div>
      <div class="pr-meta">impact ${ONTRACX.impact.toLowerCase()} · build ≤ +${ONTRACX.weeklyBuildMaxPct}%/week, plan aims ~10%</div>
    </div>`;

  const dot = (color: string) => `<span class="lab-dot" style="background-color:${color}"></span>`;
  const zoneRows = RUN_ZONES.map(
    (z) => `<tr>
      <td>${dot(z.color)}<b>${z.short}</b><span class="lab-zone-label">${z.label}</span></td>
      <td>${zoneHrText(z)}</td>
      <td>${zonePaceText(z)}</td>
      <td class="lab-dim lab-name">${z.lab}</td>
    </tr>`
  ).join("");
  const speedRows = SPEED_ONLY_ZONES.map(
    (z) => `<tr>
      <td>${dot("#9aa0a6")}<span class="lab-zone-label is-only">${z.label}</span></td>
      <td class="lab-dim">by pace</td>
      <td>${zonePaceText(z)}</td>
      <td class="lab-dim lab-name">${z.lab}</td>
    </tr>`
  ).join("");
  document.getElementById("lab-zones")!.innerHTML = `
    <table class="lab-table">
      <thead><tr><th>Zone</th><th>Heart rate</th><th>Pace guide</th><th class="lab-name">Lab name</th></tr></thead>
      <tbody>${zoneRows}${speedRows}</tbody>
    </table>`;

  const impactRows = ONTRACX.rows
    .map(
      (r) => `<tr>
      <td>${r.kmh.toFixed(1)} km/h <span class="lab-dim lab-aside">${kmhPace(r.kmh)}</span></td>
      <td>${r.left.toFixed(1)} / ${r.right.toFixed(1)} g <span class="lab-dim lab-aside">left +${Math.round(leftRightPct(r))}%</span></td>
      <td>${r.corrected ? `~${r.spm}*` : r.spm} spm</td>
      <td>${Math.round(impactPerKm(r) / 100) * 100}</td>
    </tr>`
    )
    .join("");
  document.getElementById("lab-impact")!.innerHTML = `
    <table class="lab-table">
      <thead><tr><th>Speed</th><th>Left / right</th><th>Cadence</th><th>Impact per km</th></tr></thead>
      <tbody>${impactRows}</tbody>
    </table>`;

  document.getElementById("lab-note")!.innerHTML =
    "* The report printed 120 spm at 7 km/h; your real cadence there is about 170, and the load per km uses that. " +
    "Per km, impact hardly changes between 7 and 11.5 km/h, so weekly km is a fair measure of your impact load; running slower doesn't make a km gentler. " +
    "The left leg landed harder at every speed. OnTracx puts that down to the treadmill being new to you and suggests a retest.";
}

// ── Race projections (secondary) ─────────────────────────────

function renderPredictionCards(activities: Activity[]) {
  const runs = activities.filter((a) => isRun(a) && a.avg_speed > 0);

  const anchor = runs
    .filter((a) => a.distance_km >= 3)
    .reduce<Activity | null>(
      (best, a) => (!best || a.avg_speed > best.avg_speed ? a : best),
      null
    );

  const el = document.getElementById("prediction-cards")!;
  if (!anchor) {
    el.innerHTML = `<div class="stat-card pr-card"><div class="pr-distance">--</div><div class="pr-time">No qualifying run yet</div></div>`;
    return;
  }
  const anchorTime = (anchor.distance_km * 1000) / anchor.avg_speed;

  el.innerHTML = BEST_EFFORTS.map(({ label, km }) => {
    const predicted = riegelTime(anchor.distance_km, anchorTime, km);
    return `
      <div class="stat-card pr-card">
        <div class="pr-distance">${label}</div>
        <div class="pr-time">${formatDuration(predicted)}</div>
        <div class="pr-meta">${formatPace((km * 1000) / predicted)}</div>
      </div>`;
  }).join("");
}

// ── Fitness & freshness ──────────────────────────────────────

function renderFitnessChart(activities: Activity[]) {
  const series = fitnessSeries(activities).slice(-160);
  const note = document.getElementById("fitness-note");
  if (series.length < 14) {
    if (note) note.textContent = "Not enough history yet to model fitness.";
    return;
  }

  const last = series[series.length - 1];
  if (note) {
    const form = last.tsb;
    const verdict = formVerdict(form);
    note.textContent = `Fitness ${last.ctl.toFixed(0)} · Fatigue ${last.atl.toFixed(
      0
    )} · Form ${form >= 0 ? "+" : ""}${form.toFixed(0)} (${verdict}).`;
  }

  new Chart(document.getElementById("fitness-chart") as HTMLCanvasElement, {
    type: "line",
    data: {
      labels: series.map((p) => shortDate(new Date(p.date + "T00:00:00"))),
      datasets: [
        {
          label: "Fitness",
          data: series.map((p) => +p.ctl.toFixed(1)),
          borderColor: C.accent,
          backgroundColor: "rgba(108,140,255,0.12)",
          borderWidth: 2,
          pointRadius: 0,
          fill: true,
          tension: 0.3,
        },
        {
          label: "Fatigue",
          data: series.map((p) => +p.atl.toFixed(1)),
          borderColor: C.bad,
          borderWidth: 1.5,
          pointRadius: 0,
          borderDash: [4, 3],
          fill: false,
          tension: 0.3,
        },
        {
          label: "Form",
          data: series.map((p) => +p.tsb.toFixed(1)),
          borderColor: C.good,
          borderWidth: 1.5,
          pointRadius: 0,
          fill: false,
          tension: 0.3,
        },
      ],
    },
    options: {
      responsive: true,
      maintainAspectRatio: false,
      interaction: { mode: "index", intersect: false },
      plugins: { legend: { display: false } },
      scales: {
        x: { ticks: { color: C.text, maxTicksLimit: 8 }, grid: { color: C.grid } },
        y: { ticks: { color: C.text }, grid: { color: C.grid } },
      },
    },
  });
}

// ── Weekly training load ─────────────────────────────────────

function lastNWeekKeys(n: number): string[] {
  const keys: string[] = [];
  const monday = mondayOf(new Date());
  for (let i = n - 1; i >= 0; i--) keys.push(isoDay(addDays(monday, -i * 7)));
  return keys;
}

function renderLoadChart(activities: Activity[]) {
  const keys = lastNWeekKeys(16);
  const load = new Map(keys.map((k) => [k, 0]));
  activities.forEach((a) => {
    const k = mondayKey(new Date(a.start_time));
    if (load.has(k)) load.set(k, load.get(k)! + trimp(a));
  });
  const values = keys.map((k) => Math.round(load.get(k)!));
  const avg = values.reduce((s, v) => s + v, 0) / values.length;

  new Chart(document.getElementById("load-chart") as HTMLCanvasElement, {
    type: "bar",
    data: {
      labels: keys.map((k) => shortDate(new Date(k + "T00:00:00"))),
      datasets: [
        {
          label: "Weekly load",
          data: values,
          backgroundColor: values.map((v) =>
            v > avg * 1.35 ? C.warn : C.accent
          ),
          borderRadius: 4,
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
            label: (ctx: TooltipItem<"bar">) => `${ctx.parsed.y ?? 0} load`,
          },
        },
      },
      scales: {
        x: { ticks: { color: C.text, maxTicksLimit: 8 }, grid: { color: C.grid } },
        y: { beginAtZero: true, ticks: { color: C.text }, grid: { color: C.grid } },
      },
    },
  });
}

// ── Sport breakdown ──────────────────────────────────────────

function renderSportChart(activities: Activity[]) {
  const bySport = new Map<string, number>();
  activities.forEach((a) => {
    if (a.distance_km <= 0) return;
    const key = normalizeType(a.type);
    bySport.set(key, (bySport.get(key) ?? 0) + a.distance_km);
  });

  const entries = [...bySport.entries()]
    .filter(([, v]) => v > 0)
    .sort((a, b) => b[1] - a[1]);

  new Chart(document.getElementById("sport-chart") as HTMLCanvasElement, {
    type: "doughnut",
    data: {
      labels: entries.map(([k]) => sportConfig(k).label),
      datasets: [
        {
          data: entries.map(([, v]) => +v.toFixed(1)),
          backgroundColor: entries.map(([k]) => sportConfig(k).color),
          borderColor: "#1f1f22",
          borderWidth: 2,
        },
      ],
    },
    options: {
      responsive: true,
      maintainAspectRatio: false,
      cutout: "62%",
      plugins: {
        legend: {
          position: "right",
          labels: { color: C.text, boxWidth: 12, padding: 10 },
        },
        tooltip: {
          callbacks: {
            label: (ctx: TooltipItem<"doughnut">) =>
              `${ctx.label}: ${ctx.parsed.toFixed(0)} km`,
          },
        },
      },
    },
  });
}

// ── Weekly running distance ──────────────────────────────────

function renderWeeklyChart(activities: Activity[]) {
  const keys = lastNWeekKeys(16);
  const dist = new Map(keys.map((k) => [k, 0]));
  activities.filter(isRun).forEach((a) => {
    const k = mondayKey(new Date(a.start_time));
    if (dist.has(k)) dist.set(k, dist.get(k)! + a.distance_km);
  });

  new Chart(document.getElementById("weekly-chart") as HTMLCanvasElement, {
    type: "bar",
    data: {
      labels: keys.map((k) => shortDate(new Date(k + "T00:00:00"))),
      datasets: [
        {
          label: "Distance (km)",
          data: keys.map((k) => +dist.get(k)!.toFixed(1)),
          backgroundColor: C.accent,
          borderRadius: 4,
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
            label: (ctx: TooltipItem<"bar">) =>
              `${(ctx.parsed.y ?? 0).toFixed(1)} km`,
          },
        },
      },
      scales: {
        x: { ticks: { color: C.text, maxTicksLimit: 8 }, grid: { color: C.grid } },
        y: {
          beginAtZero: true,
          ticks: { color: C.text },
          grid: { color: C.grid },
          title: { display: true, text: "km", color: C.text },
        },
      },
    },
  });
}

// ── Easy-run pace at the same heart rate ─────────────────────
//
// Runs that averaged 140–154 bpm (Z2 easy, from the lab) are the same
// effort, so their pace over time shows the aerobic threshold moving: the
// coach wants it from 65% towards 80% of max speed. Treadmill runs are left
// out (the watch only estimates their pace). A point a week, each the
// median of the runs in the 6 weeks up to it.

const DAY_MS = 86_400_000;
const ROLL_DAYS = 42;

interface PacePoint {
  t: number;
  pace: number; // sec / km
}

function zoneRuns(activities: Activity[], z: RunZone): PacePoint[] {
  return activities
    .filter(
      (a) =>
        isRun(a) &&
        !isTreadmill(a) &&
        a.avg_speed > 0 &&
        a.distance_km >= 3 &&
        a.avg_hr >= z.lo &&
        a.avg_hr < z.hi
    )
    .map((a) => ({ t: new Date(a.start_time).getTime(), pace: 1000 / a.avg_speed }))
    .filter((r) => r.pace >= 210 && r.pace <= 570); // no walk breaks or GPS glitches
}

function median(values: number[]): number {
  const v = [...values].sort((a, b) => a - b);
  const mid = Math.floor(v.length / 2);
  return v.length % 2 ? v[mid] : (v[mid - 1] + v[mid]) / 2;
}

function rollingPace(runs: PacePoint[], start: number, end: number): { x: number; y: number }[] {
  const out: { x: number; y: number }[] = [];
  for (let t = start; t <= end; t += 7 * DAY_MS) {
    const recent = runs.filter((r) => r.t > t - ROLL_DAYS * DAY_MS && r.t <= t);
    if (recent.length >= 3) out.push({ x: t, y: median(recent.map((r) => r.pace)) });
  }
  return out;
}

// The rolling value nearest a moment, or null when there's none close by.
function paceAround(series: { x: number; y: number }[], t: number): number | null {
  const near = series.filter((p) => Math.abs(p.x - t) <= 14 * DAY_MS);
  if (!near.length) return null;
  return near.reduce((best, p) => (Math.abs(p.x - t) < Math.abs(best.x - t) ? p : best)).y;
}

function monthTicks(start: number, end: number): number[] {
  const d = new Date(start);
  const ticks: number[] = [];
  for (let m = new Date(d.getFullYear(), d.getMonth() + 1, 1); m.getTime() <= end; m.setMonth(m.getMonth() + 1)) {
    ticks.push(m.getTime());
  }
  return ticks.length > 7 ? ticks.filter((_, i) => i % 2 === 0) : ticks;
}

function renderEasyPaceChart(activities: Activity[]) {
  const easy = RUN_ZONES.find((z) => z.key === "2a")!;
  const steady = RUN_ZONES.find((z) => z.key === "2b")!;
  const end = Date.now();
  const start = end - 365 * DAY_MS;
  const easyRuns = zoneRuns(activities, easy);
  const easyLine = rollingPace(easyRuns, start, end);
  const steadyLine = rollingPace(zoneRuns(activities, steady), start, end);

  new Chart(document.getElementById("easy-pace-chart") as HTMLCanvasElement, {
    type: "line",
    data: {
      datasets: [
        {
          label: "Z2 easy runs",
          data: easyRuns.filter((r) => r.t >= start).map((r) => ({ x: r.t, y: r.pace })),
          showLine: false,
          pointRadius: 2.5,
          pointBackgroundColor: "rgba(128,207,128,0.35)",
          pointBorderWidth: 0,
        },
        {
          label: `${steady.short}`,
          data: steadyLine,
          borderColor: steady.color,
          borderWidth: 1.5,
          pointRadius: 0,
          tension: 0.3,
          spanGaps: 14 * DAY_MS,
        },
        {
          label: `${easy.short}`,
          data: easyLine,
          borderColor: easy.color,
          borderWidth: 3,
          pointRadius: 0,
          tension: 0.3,
          spanGaps: 14 * DAY_MS,
        },
      ],
    },
    options: {
      responsive: true,
      maintainAspectRatio: false,
      interaction: { mode: "nearest", intersect: false },
      plugins: {
        legend: { display: false },
        tooltip: {
          callbacks: {
            title: (items) => (items.length ? shortDate(new Date((items[0].raw as { x: number }).x)) : ""),
            label: (ctx) => `${ctx.dataset.label}: ${formatClock((ctx.raw as { y: number }).y)} /km`,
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
          ticks: {
            color: C.text,
            callback: (v) => {
              const d = new Date(Number(v));
              return d.toLocaleDateString("en-BE", d.getMonth() === 0 ? { month: "short", year: "2-digit" } : { month: "short" });
            },
          },
          grid: { color: C.grid },
        },
        y: {
          reverse: true,
          ticks: { color: C.text, callback: (v) => formatClock(Number(v)) },
          grid: { color: C.grid },
          title: { display: true, text: "min / km", color: C.text },
        },
      },
    },
  });

  const now = paceAround(easyLine, end);
  const half = paceAround(easyLine, end - 182 * DAY_MS);
  const year = paceAround(easyLine, start + 21 * DAY_MS);
  const bits = [
    now ? `last 6 weeks ${formatClock(now)} /km` : "",
    half ? `6 months ago ${formatClock(half)}` : "",
    year ? `a year ago ${formatClock(year)}` : "",
  ].filter(Boolean);
  document.getElementById("easy-pace-note")!.textContent =
    (bits.length ? `Z2 easy pace: ${bits.join(" · ")}. ` : "") +
    "Faster at the same heart rate means your aerobic threshold is moving up. Treadmill runs are left out.";
}

// ── Running time by zone, per week ───────────────────────────
//
// Each lap's time goes to the zone of its own average heart rate, so the
// hard part of an interval run counts as hard; runs whose laps haven't
// synced yet count as one block at their average.

function renderZoneTimeChart(activities: Activity[], laps: Lap[]) {
  const keys = lastNWeekKeys(16);
  const lapsOf = new Map<string, Lap[]>();
  laps.forEach((l) => {
    const k = String(l.activity_id);
    lapsOf.set(k, [...(lapsOf.get(k) ?? []), l]);
  });

  const minutes = new Map(keys.map((k) => [k, new Map(RUN_ZONES.map((z) => [z.key, 0]))]));
  let fromLaps = 0;
  let runs = 0;
  activities.filter(isRun).forEach((a) => {
    const week = minutes.get(mondayKey(new Date(a.start_time)));
    if (!week) return;
    runs++;
    const own = lapsOf.get(String(a.id));
    if (own?.length) fromLaps++;
    const parts = own?.length
      ? own.map((l) => ({ hr: l.avg_hr ?? 0, sec: l.duration_sec ?? 0 }))
      : [{ hr: a.avg_hr, sec: a.duration_sec }];
    parts.forEach((p) => {
      const z = hrZoneFor(p.hr);
      if (z) week.set(z.key, week.get(z.key)! + p.sec / 60);
    });
  });

  new Chart(document.getElementById("zone-time-chart") as HTMLCanvasElement, {
    type: "bar",
    data: {
      labels: keys.map((k) => shortDate(new Date(k + "T00:00:00"))),
      datasets: RUN_ZONES.map((z) => ({
        label: z.short,
        data: keys.map((k) => Math.round(minutes.get(k)!.get(z.key)!)),
        backgroundColor: z.color,
        stack: "zones",
        borderRadius: 2,
      })),
    },
    options: {
      responsive: true,
      maintainAspectRatio: false,
      plugins: {
        legend: {
          display: true,
          position: "bottom",
          labels: { color: C.text, boxWidth: 10, boxHeight: 10, font: { size: 11 } },
        },
        tooltip: {
          callbacks: {
            label: (ctx: TooltipItem<"bar">) => `${ctx.dataset.label}: ${ctx.parsed.y ?? 0} min`,
          },
        },
      },
      scales: {
        x: { stacked: true, ticks: { color: C.text, maxTicksLimit: 8 }, grid: { color: C.grid } },
        y: {
          stacked: true,
          beginAtZero: true,
          ticks: { color: C.text },
          grid: { color: C.grid },
          title: { display: true, text: "minutes", color: C.text },
        },
      },
    },
  });

  // Share at Z2 or easier over the last 4 weeks: the coach wants most here.
  const last4 = keys.slice(-4);
  const total = last4.reduce((s, k) => s + [...minutes.get(k)!.values()].reduce((a, b) => a + b, 0), 0);
  const easyMin = last4.reduce(
    (s, k) => s + RUN_ZONES.filter((z) => z.zone <= 2).reduce((a, z) => a + minutes.get(k)!.get(z.key)!, 0),
    0
  );
  document.getElementById("zone-time-note")!.textContent =
    (total > 0 ? `Last 4 weeks: ${Math.round((easyMin / total) * 100)}% of your running time at Z2 or easier. ` : "") +
    (fromLaps < runs
      ? `Laps used for ${fromLaps} of ${runs} runs; the rest count at their average heart rate until their laps sync.`
      : "Each lap counts in the zone of its own heart rate.");
}

// ── Main ─────────────────────────────────────────────────────

// The races in the plan, by date, for the year's honours.
function planRaces(): Race[] {
  const out: Race[] = [];
  (planData as { MainPlan: TrainingWeek[] }).MainPlan.forEach((row) => {
    const start = parsePlanDate(row["Week Start"]);
    if (!start) return;
    DAY_KEYS.forEach((k, i) => {
      const w = parseWorkout(row[k]);
      if (w.isRace) out.push({ name: raceName(w.raw), date: isoDay(addDays(start, i)) });
    });
  });
  return out;
}

async function main() {
  try {
    // Laps and best efforts are optional: without them the page shows less.
    const [activities, laps, efforts] = await Promise.all([loadActivities(), loadLaps(), loadBestEfforts()]);
    const races = planRaces();

    // The sections that follow the year switch.
    const renderYear = () => {
      renderTotals(activities);
      renderHonours(activities, efforts, races);
      renderMonthly(activities);
    };
    renderYearSwitch(activities, renderYear);
    renderYear();
    renderPRCards(activities, efforts);
    renderYearOverYear(activities, efforts);
    renderAthlete(activities);
    renderLab();
    renderConsistency(activities);
    renderFitnessChart(activities);
    renderLoadChart(activities);
    renderSportChart(activities);
    renderWeeklyChart(activities);
    renderPredictionCards(activities);
    renderEasyPaceChart(activities);
    renderZoneTimeChart(activities, laps);
  } catch (err) {
    const el = document.getElementById("status-container");
    if (el)
      el.innerHTML = `<p class="error">${
        err instanceof Error ? err.message : "Unknown error"
      }</p>`;
  }
}

main();
