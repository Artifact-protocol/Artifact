import { describe, expect, it } from "vitest";
import { chartModel, comparisonRows, niceStep, valuesAt, type ComparisonInput } from "./echo-comparison";
import type { RealitySimulationView, SimulationComparisonView } from "./echo-simulation";

const T0 = Date.parse("2026-12-14T10:00:00Z");
const at = (h: number) => new Date(T0 + h * 3_600_000).toISOString();

function comparison(values: number[]): SimulationComparisonView {
  return {
    entry: { value: String(values[0]), bps: 0 },
    exit: { kind: "now", at: at(values.length - 1), value: String(values[values.length - 1]), bps: 0 },
    lowest: { value: String(Math.min(...values)), at: at(0) },
    drawdownBps: 0,
    costs: { poolFee: "0", priceImpact: "0", network: "0", total: "0", bps: 0, swaps: 0 },
    timeline: values.map((value, i) => ({ at: at(i), value })),
  };
}

function ready(values: number[], state: "running" | "ended" = "running"): RealitySimulationView {
  return {
    state,
    entryAt: at(0),
    swaps: [],
    planStopped: false,
    exit: null,
    holdings: [],
    networkFeesEth: "0",
    startingValue: "100",
    value: String(values[values.length - 1]),
    difference: "0",
    differenceBps: 0,
    valuedAt: at(values.length - 1),
    ethPrice: "3000",
    pointsUsed: values.length,
    comparison: comparison(values),
  };
}

const reality = (position: number, simulation: RealitySimulationView | undefined): ComparisonInput => ({
  position,
  number: `0${position}`,
  name: `Reality ${position}`,
  simulated: position > 1,
  simulation,
});

describe("Simulation results rows", () => {
  it("lists every reality in order; ones without a result say why", () => {
    const rows = comparisonRows([
      reality(3, { state: "not-simulated" }),
      reality(1, ready([100, 99])),
      reality(2, undefined),
      reality(4, { state: "waiting", startsAt: at(0) }),
    ]);
    expect(rows.map((r) => r.position)).toEqual([1, 2, 3, 4]);
    expect(rows[0]).toMatchObject({ state: "ready", phase: "running", value: "99", simulated: false });
    expect(rows[1]).toMatchObject({ state: "pending", reason: "missing" });
    expect(rows[2]).toMatchObject({ state: "pending", reason: "not-simulated" });
    expect(rows[3]).toMatchObject({ state: "pending", reason: "waiting" });
  });
});

describe("Simulation results chart", () => {
  it("draws one step line per ready reality inside the plot, with the starting value as a reference", () => {
    const rows = comparisonRows([reality(1, ready([100, 98, 103])), reality(2, ready([100, 101, 99])), reality(3, { state: "no-data" })]);
    const m = chartModel(rows, 600, 220)!;
    expect(m.series.map((s) => s.position)).toEqual([1, 2]);
    expect(m.series[0].path.startsWith(`M${m.plot.left},`)).toBe(true);
    expect(m.series[0].path).toMatch(/H[\d.]+V[\d.]+H[\d.]+V[\d.]+$/);
    expect(m.series[0].last.x).toBe(m.plot.right);
    expect(m.yDomain[0]).toBeLessThanOrEqual(98);
    expect(m.yDomain[1]).toBeGreaterThanOrEqual(103);
    expect(m.startLine).not.toBeNull();
    expect(m.startLine!).toBeGreaterThan(m.plot.top);
    expect(m.startLine!).toBeLessThan(m.plot.bottom);
    for (const tick of m.yTicks) {
      expect(tick.y).toBeGreaterThanOrEqual(m.plot.top - 0.1);
      expect(tick.y).toBeLessThanOrEqual(m.plot.bottom + 0.1);
    }
  });

  it("still draws a flat single-point series, and nothing without results", () => {
    const m = chartModel(comparisonRows([reality(1, ready([100]))]), 400, 200)!;
    expect(m.series).toHaveLength(1);
    expect(m.yDomain[1]).toBeGreaterThan(m.yDomain[0]);
    expect(chartModel(comparisonRows([reality(1, { state: "no-data" })]), 400, 200)).toBeNull();
  });

  it("gives each reality's value at a time for the hover tooltip", () => {
    const rows = comparisonRows([reality(1, ready([100, 98, 103])), reality(2, ready([100, 101]))]);
    expect(valuesAt(rows, T0 + 1.5 * 3_600_000)).toEqual([
      { position: 1, value: 98 },
      { position: 2, value: 101 },
    ]);
    expect(valuesAt(rows, T0 - 1)).toEqual([
      { position: 1, value: null },
      { position: 2, value: null },
    ]);
  });

  it("rounds tick steps to 1, 2 or 5 × 10^n", () => {
    expect(niceStep(10, 4)).toBe(5);
    expect(niceStep(0.3, 4)).toBeCloseTo(0.1);
    expect(niceStep(7, 4)).toBe(2);
    expect(niceStep(0, 4)).toBe(1);
  });
});
