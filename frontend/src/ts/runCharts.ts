// Pace and heart rate through a run, on one distance axis: touching either
// graph shows that moment on both, with a readout above them. The pace
// graph shades the hard parts and the planned pace; the heart-rate graph
// sits on your lab zones. Needs Chart.js's line parts registered (log.ts
// does that).

import { Chart, type ChartArea, type Plugin } from "chart.js";
import { formatClock, formatDuration, type RunStreams } from "./activityMetrics";
import { RUN_ZONES } from "./athlete";
import type { HardPart } from "./hardParts";

export interface RunChartOptions {
  paceBand?: [number, number]; // the planned pace, sec/km (fast, slow)
  parts?: HardPart[];
}

const PACE_COLOR = "#6c8cff";
const HR_COLOR = "#ff6b6b";
const AXIS = "rgba(255,255,255,0.55)";
const GRID = "#3d3d44";
const SLOWEST = 9 * 60; // slower than 9:00 /km is walking or standing: drawn at the floor

interface Point {
  x: number; // km
  y: number | null;
}

// Speed smoothed over about 25 seconds (5 points at 5 s), as pace.
function paceSeries(s: RunStreams): Point[] {
  const speed = s.v.map((v, i) => {
    if (v != null) return v;
    const dt = i > 0 ? s.t[i] - s.t[i - 1] : 0;
    return dt > 0 ? (s.d[i] - s.d[i - 1]) / dt : null;
  });
  return speed.map((_, i) => {
    let sum = 0;
    let count = 0;
    for (let k = Math.max(0, i - 2); k <= Math.min(speed.length - 1, i + 2); k++) {
      const v = speed[k];
      if (v != null) {
        sum += v;
        count++;
      }
    }
    const v = count ? sum / count : 0;
    return { x: s.d[i] / 1000, y: v > 0 ? Math.min(1000 / v, SLOWEST) : SLOWEST };
  });
}

// Fills a rectangle in data space, clipped to the plot area.
function band(
  chart: Chart,
  area: ChartArea,
  x0: number | null,
  x1: number | null,
  y0: number | null,
  y1: number | null,
  color: string
) {
  const { x, y } = chart.scales;
  const left = x0 == null ? area.left : Math.max(area.left, x.getPixelForValue(x0));
  const right = x1 == null ? area.right : Math.min(area.right, x.getPixelForValue(x1));
  const ya = y0 == null ? area.top : y.getPixelForValue(y0);
  const yb = y1 == null ? area.bottom : y.getPixelForValue(y1);
  const top = Math.max(area.top, Math.min(ya, yb));
  const bottom = Math.min(area.bottom, Math.max(ya, yb));
  if (right <= left || bottom <= top) return;
  chart.ctx.fillStyle = color;
  chart.ctx.fillRect(left, top, right - left, bottom - top);
}

function nearest(xs: number[], value: number): number {
  let lo = 0;
  let hi = xs.length - 1;
  while (hi - lo > 1) {
    const mid = (lo + hi) >> 1;
    if (xs[mid] < value) lo = mid;
    else hi = mid;
  }
  return Math.abs(xs[lo] - value) <= Math.abs(xs[hi] - value) ? lo : hi;
}

// Builds both graphs in `root`; returns a function that removes them.
export function renderRunCharts(root: HTMLElement, s: RunStreams, opts: RunChartOptions = {}): () => void {
  root.innerHTML = `
    <p class="rc-readout">Touch a graph to see that moment.</p>
    <div class="rc-chart"><canvas></canvas></div>
    <div class="rc-chart"><canvas></canvas></div>`;
  const readout = root.querySelector<HTMLElement>(".rc-readout")!;
  const [paceCanvas, hrCanvas] = [...root.querySelectorAll<HTMLCanvasElement>("canvas")];

  const xs = s.d.map((d) => d / 1000);
  const pace = paceSeries(s);
  const hr: Point[] = s.hr.map((h, i) => ({ x: xs[i], y: h }));
  const maxX = xs[xs.length - 1] ?? 1;
  let active: number | null = null;

  // Pace axis: a little room above the fastest stretch, the floor at 9:00.
  const paces = pace.map((p) => p.y!).filter((p) => p < SLOWEST);
  const fastest = paces.length ? Math.min(...paces) : 300;
  const hrs = s.hr.filter((h): h is number => h != null);

  const crosshair: Plugin<"line"> = {
    id: "crosshair",
    afterDatasetsDraw(chart) {
      if (active == null) return;
      const { ctx, chartArea: a } = chart;
      const px = chart.scales.x.getPixelForValue(xs[active]);
      if (px < a.left || px > a.right) return;
      ctx.save();
      ctx.strokeStyle = "rgba(255,255,255,0.85)";
      ctx.lineWidth = 1;
      ctx.beginPath();
      ctx.moveTo(px, a.top);
      ctx.lineTo(px, a.bottom);
      ctx.stroke();
      ctx.restore();
    },
  };

  const paceBands: Plugin<"line"> = {
    id: "paceBands",
    beforeDatasetsDraw(chart) {
      const a = chart.chartArea;
      chart.ctx.save();
      (opts.parts ?? []).forEach((p) => band(chart, a, p.fromD / 1000, p.toD / 1000, null, null, "rgba(108,140,255,0.14)"));
      if (opts.paceBand) band(chart, a, null, null, opts.paceBand[0], opts.paceBand[1], "rgba(128,207,128,0.22)");
      chart.ctx.restore();
    },
  };

  const zoneBands: Plugin<"line"> = {
    id: "zoneBands",
    beforeDatasetsDraw(chart) {
      const a = chart.chartArea;
      chart.ctx.save();
      RUN_ZONES.forEach((z) => band(chart, a, null, null, z.lo || 0, z.hi, `${z.color}26`));
      chart.ctx.restore();
    },
  };

  const show = (i: number | null) => {
    active = i;
    if (i == null) {
      readout.textContent = "Touch a graph to see that moment.";
    } else {
      const p = pace[i].y;
      readout.innerHTML = `<b>${xs[i].toFixed(2)} km</b> · ${formatDuration(s.t[i])} · ${
        p != null && p < SLOWEST ? `${formatClock(p)} /km` : "stopped"
      }${s.hr[i] != null ? ` · <span class="rc-hr">${s.hr[i]} bpm</span>` : ""}`;
    }
    charts.forEach((c) => c.draw());
  };

  const common = (yTitle: string) => ({
    responsive: true,
    maintainAspectRatio: false,
    animation: false as const,
    parsing: false as const,
    normalized: true,
    events: ["mousemove", "mouseout", "touchstart", "touchmove"] as ("mousemove" | "mouseout" | "touchstart" | "touchmove")[],
    onHover: (evt: { type: string; x: number | null }, _els: unknown, chart: Chart) => {
      if (evt.type === "mouseout" || evt.x == null) return show(null);
      const value = chart.scales.x.getValueForPixel(evt.x);
      if (value != null) show(nearest(xs, value));
    },
    plugins: { legend: { display: false }, tooltip: { enabled: false } },
    scales: {
      x: {
        type: "linear" as const,
        min: 0,
        max: maxX,
        ticks: { color: AXIS, maxTicksLimit: 8, callback: (v: string | number) => `${Math.round(Number(v) * 10) / 10} km` },
        grid: { color: GRID },
      },
      y: {
        ticks: { color: AXIS, maxTicksLimit: 5 },
        grid: { color: GRID },
        title: { display: true, text: yTitle, color: AXIS },
      },
    },
  });

  const paceOpts = common("min / km");
  const paceChart = new Chart(paceCanvas, {
    type: "line",
    data: {
      datasets: [
        {
          data: pace,
          borderColor: PACE_COLOR,
          backgroundColor: "rgba(108,140,255,0.28)",
          borderWidth: 1.5,
          pointRadius: 0,
          fill: "end",
          tension: 0.2,
        },
      ],
    },
    options: {
      ...paceOpts,
      scales: {
        ...paceOpts.scales,
        y: {
          ...paceOpts.scales.y,
          reverse: true,
          // Whole minutes and halves: 4:30, 5:30, 6:30...
          min: Math.max(0, Math.floor((fastest - 15) / 30) * 30),
          max: SLOWEST,
          ticks: { ...paceOpts.scales.y.ticks, stepSize: 60, maxTicksLimit: 8, callback: (v: string | number) => formatClock(Number(v)) },
        },
      },
    },
    plugins: [paceBands, crosshair],
  });

  const hrOpts = common("bpm");
  const hrChart = new Chart(hrCanvas, {
    type: "line",
    data: {
      datasets: [
        {
          data: hr,
          borderColor: HR_COLOR,
          backgroundColor: "rgba(255,107,107,0.22)",
          borderWidth: 1.5,
          pointRadius: 0,
          fill: "start",
          spanGaps: true,
          tension: 0.2,
        },
      ],
    },
    options: {
      ...hrOpts,
      scales: {
        ...hrOpts.scales,
        y: {
          ...hrOpts.scales.y,
          min: hrs.length ? Math.floor((Math.min(...hrs) - 5) / 10) * 10 : 100,
          max: hrs.length ? Math.ceil((Math.max(...hrs) + 5) / 10) * 10 : 200,
        },
      },
    },
    plugins: [zoneBands, crosshair],
  });

  const charts = [paceChart, hrChart];
  return () => charts.forEach((c) => c.destroy());
}
