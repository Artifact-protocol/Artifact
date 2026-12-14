import type { RealitySimulationView, SimulationComparisonView } from "@/lib/echo-simulation";

/**
 * Quantum Echo "Simulation results". Pure: turns the simulated realities of one Echo set into
 * comparison rows and a line chart of their simulated value over time. Nothing here predicts prices or sends anything.
 */

export type ComparisonInput = {
  position: number;
  /** Reality number text ("01"…"05") and name. */
  number: string;
  name: string;
  simulated: boolean;
  simulation: RealitySimulationView | undefined;
};

export type ComparisonRow =
  | {
      state: "ready";
      position: number;
      number: string;
      name: string;
      simulated: boolean;
      phase: "running" | "ended";
      startingValue: string;
      value: string;
      comparison: SimulationComparisonView;
    }
  | { state: "pending"; position: number; number: string; name: string; simulated: boolean; reason: RealitySimulationView["state"] | "missing" };

export function comparisonRows(realities: readonly ComparisonInput[]): ComparisonRow[] {
  return realities
    .slice()
    .sort((a, b) => a.position - b.position)
    .map((r) => {
      const base = { position: r.position, number: r.number, name: r.name, simulated: r.simulated };
      const sim = r.simulation;
      if (!sim || (sim.state !== "running" && sim.state !== "ended")) {
        return { ...base, state: "pending" as const, reason: sim?.state ?? "missing" };
      }
      return { ...base, state: "ready" as const, phase: sim.state, startingValue: sim.startingValue, value: sim.value, comparison: sim.comparison };
    });
}

export type ChartSeries = { position: number; number: string; name: string; path: string; last: { x: number; y: number; value: number } };

export type ChartModel = {
  width: number;
  height: number;
  /** Plot area inside the axes. */
  plot: { left: number; top: number; right: number; bottom: number };
  xDomain: [number, number];
  yDomain: [number, number];
  yTicks: { y: number; value: number }[];
  xTicks: { x: number; at: number }[];
  series: ChartSeries[];
  /** y of the starting value of the first reality, as a reference line (null when the realities start differently). */
  startLine: number | null;
};

const PAD = { left: 56, top: 12, right: 16, bottom: 28 };

/** Rounded tick step (1, 2 or 5 × 10^n) for about `count` ticks over `span`. */
export function niceStep(span: number, count: number): number {
  if (!(span > 0) || count <= 0) return 1;
  const raw = span / count;
  const pow = 10 ** Math.floor(Math.log10(raw));
  const unit = raw / pow;
  return (unit <= 1 ? 1 : unit <= 2 ? 2 : unit <= 5 ? 5 : 10) * pow;
}

/**
 * The line chart: one series per ready reality, x = time, y = simulated value (USDG). The y range covers every value
 * and the starting value with a little room, so a flat series is still visible. Returns null with nothing to draw.
 */
export function chartModel(rows: readonly ComparisonRow[], width: number, height: number): ChartModel | null {
  const ready = rows.filter((r): r is Extract<ComparisonRow, { state: "ready" }> => r.state === "ready" && r.comparison.timeline.length > 0);
  if (ready.length === 0) return null;
  const all = ready.flatMap((r) => r.comparison.timeline.map((p) => ({ t: Date.parse(p.at), v: p.value })));
  const starts = new Set(ready.map((r) => Number(r.startingValue)));
  const startValue = starts.size === 1 ? [...starts][0] : null;
  let tMin = Math.min(...all.map((p) => p.t));
  let tMax = Math.max(...all.map((p) => p.t));
  if (tMax <= tMin) tMax = tMin + 60 * 60_000;
  const values = all.map((p) => p.v).concat(startValue !== null ? [startValue] : []);
  let vMin = Math.min(...values);
  let vMax = Math.max(...values);
  const room = Math.max((vMax - vMin) * 0.1, Math.abs(vMax) * 0.001, 0.000001);
  vMin -= room;
  vMax += room;
  const step = niceStep(vMax - vMin, 4);
  vMin = Math.floor(vMin / step) * step;
  vMax = Math.ceil(vMax / step) * step;
  if (tMin === tMax) tMin -= 1;

  const plot = { left: PAD.left, top: PAD.top, right: width - PAD.right, bottom: height - PAD.bottom };
  const x = (t: number) => plot.left + ((t - tMin) / (tMax - tMin)) * (plot.right - plot.left);
  const y = (v: number) => plot.bottom - ((v - vMin) / (vMax - vMin)) * (plot.bottom - plot.top);
  const round = (n: number) => Math.round(n * 10) / 10;

  const yTicks: ChartModel["yTicks"] = [];
  for (let v = vMin; v <= vMax + step / 2; v += step) yTicks.push({ y: round(y(v)), value: Number(v.toPrecision(12)) });
  const xTicks: ChartModel["xTicks"] = [0, 0.5, 1].map((f) => {
    const at = tMin + f * (tMax - tMin);
    return { x: round(x(at)), at };
  });

  const series: ChartSeries[] = ready.map((r) => {
    // A step line: the value holds until the next price point.
    const pts = r.comparison.timeline.map((p) => ({ x: round(x(Date.parse(p.at))), y: round(y(p.value)), value: p.value }));
    let path = `M${pts[0].x},${pts[0].y}`;
    for (let i = 1; i < pts.length; i++) path += `H${pts[i].x}V${pts[i].y}`;
    return { position: r.position, number: r.number, name: r.name, path, last: pts[pts.length - 1] };
  });

  return {
    width,
    height,
    plot,
    xDomain: [tMin, tMax],
    yDomain: [vMin, vMax],
    yTicks,
    xTicks,
    series,
    startLine: startValue !== null ? round(y(startValue)) : null,
  };
}

/** The value of each ready series at time `t` (the newest timeline value at or before it), for the hover tooltip. */
export function valuesAt(rows: readonly ComparisonRow[], t: number): { position: number; value: number | null }[] {
  return rows
    .filter((r): r is Extract<ComparisonRow, { state: "ready" }> => r.state === "ready")
    .map((r) => {
      let value: number | null = null;
      for (const p of r.comparison.timeline) {
        if (Date.parse(p.at) <= t) value = p.value;
        else break;
      }
      return { position: r.position, value };
    });
}
