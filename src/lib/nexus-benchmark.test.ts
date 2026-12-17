import { describe, expect, it } from "vitest";
import { SUPPORTED_ASSETS } from "@/config/assets";
import { SWAP_VENUES } from "@/config/execution";
import { COMPUTE_WORKLOADS, CPU_BACKEND, GPU_CRITERIA } from "@/config/nexus";
import { ethPriceAt, simulateReality, type PoolModel, type SimulationInput } from "./echo-simulation";
import { venueTokens } from "./execution";
import { nexusCompute, runOrThrow, type JobMeter } from "./nexus";
import {
  benchmarkCases,
  benchmarkPricePoints,
  formatMicros,
  gpuNeeded,
  gpuVerdict,
  percentile,
  runBenchmarkCase,
  seededRandom,
  sqrtPriceFor,
  stats,
  summarizeRecordedJobs,
  summarizeSamples,
} from "./nexus-benchmark";

const venue = SWAP_VENUES.mainnet!;
const pool: PoolModel = { tokens: venueTokens(venue, SUPPORTED_ASSETS.mainnet), feePips: venue.fee };
const window = { startsAt: new Date("2026-12-14T10:00:00Z"), endsAt: new Date("2026-12-21T10:00:00Z") };

describe("benchmark statistics", () => {
  it("uses nearest-rank percentiles", () => {
    const sorted = Array.from({ length: 20 }, (_, i) => i + 1);
    expect(percentile(sorted, 50)).toBe(10);
    expect(percentile(sorted, 95)).toBe(19);
    expect(percentile(sorted, 100)).toBe(20);
    expect(percentile([7], 95)).toBe(7);
    expect(percentile([], 95)).toBe(0);
  });

  it("summarizes wall and CPU time", () => {
    expect(stats([30, 10, 20])).toEqual({ count: 3, mean: 20, median: 20, p95: 30, max: 30, total: 60 });
    const summary = summarizeSamples([
      { wallTimeUs: 100, cpuTimeUs: 90 },
      { wallTimeUs: 300, cpuTimeUs: 250 },
    ]);
    expect(summary.wall.max).toBe(300);
    expect(summary.cpu.total).toBe(340);
  });

  it("formats durations", () => {
    expect(formatMicros(850)).toBe("850 µs");
    expect(formatMicros(12_400)).toBe("12.4 ms");
    expect(formatMicros(3_210_000)).toBe("3.21 s");
  });
});

describe("GPU criteria", () => {
  const slow = GPU_CRITERIA.cpuP95ThresholdUs * 4;

  it("needs a GPU only when the CPU p95 is above the threshold", () => {
    const at = (p95: number) => summarizeSamples([{ wallTimeUs: p95, cpuTimeUs: p95 }]);
    expect(gpuNeeded(at(GPU_CRITERIA.cpuP95ThresholdUs))).toBe(false);
    expect(gpuNeeded(at(GPU_CRITERIA.cpuP95ThresholdUs + 1))).toBe(true);
  });

  it("is eligible only when all four criteria hold", () => {
    expect(gpuVerdict({ cpuP95Us: slow, gpuP95Us: slow / 2, sameResult: true, costRatio: 1 })).toEqual({ eligible: true, failed: [] });
    expect(gpuVerdict({ cpuP95Us: 5_000, gpuP95Us: 100, sameResult: true, costRatio: 0.5 }).failed).toEqual(["cpu-fast-enough"]);
    expect(gpuVerdict({ cpuP95Us: slow, gpuP95Us: slow / 1.9, sameResult: true, costRatio: 1 }).failed).toEqual(["speedup"]);
    expect(gpuVerdict({ cpuP95Us: slow, gpuP95Us: slow / 3, sameResult: false, costRatio: 1 }).failed).toEqual(["same-result"]);
    expect(gpuVerdict({ cpuP95Us: slow, gpuP95Us: slow / 3, sameResult: true, costRatio: 1.5 }).failed).toEqual(["cost"]);
    expect(gpuVerdict({ cpuP95Us: slow, gpuP95Us: slow / 3, sameResult: true, costRatio: 1.5, ownerApprovedCost: true }).eligible).toBe(true);
  });

  it("is not eligible before a GPU has been measured", () => {
    expect(gpuVerdict({ cpuP95Us: slow, gpuP95Us: null, sameResult: null, costRatio: null })).toEqual({
      eligible: false,
      failed: ["speedup", "same-result", "cost"],
    });
  });
});

describe("benchmark inputs", () => {
  it("are the same on every run", () => {
    const a = seededRandom(4);
    const b = seededRandom(4);
    expect([a(), a(), a()]).toEqual([b(), b(), b()]);
    expect(benchmarkPricePoints(pool, 50, window)).toEqual(benchmarkPricePoints(pool, 50, window));
  });

  it("price the pool as asked and spread the points over the evaluation period", () => {
    expect(ethPriceAt(pool.tokens, sqrtPriceFor(pool, 3_000))).toBeGreaterThan(BigInt(2_999_000_000));
    expect(ethPriceAt(pool.tokens, sqrtPriceFor(pool, 3_000))).toBeLessThan(BigInt(3_001_000_000));
    const points = benchmarkPricePoints(pool, 1_000, window);
    expect(points).toHaveLength(1_000);
    expect(points[0].at.getTime()).toBeLessThan(window.startsAt.getTime());
    expect(points.at(-1)!.at.getTime()).toBeLessThan(window.endsAt.getTime());
    for (let i = 1; i < points.length; i += 1) expect(points[i].at.getTime()).toBeGreaterThanOrEqual(points[i - 1].at.getTime());
  });

  it("cover every workload, and every Echo reality ends a full simulated period", async () => {
    const cases = benchmarkCases({ pointCounts: [200] });
    expect(new Set(cases.map((c) => c.workload))).toEqual(new Set(COMPUTE_WORKLOADS));
    const simulations = cases.filter((c) => c.workload === "echo.simulate");
    expect(simulations.length).toBeGreaterThanOrEqual(4);
    for (const c of simulations) {
      const outcome = simulateReality(c.job.input as SimulationInput);
      expect(outcome.state).toBe("ended");
    }
    for (const c of cases) {
      const output = await runOrThrow(nexusCompute, c.job);
      if (c.workload === "singularity.optimize") expect(output).toMatchObject({ ok: true });
      if (c.workload === "echo.generate") expect(output).toMatchObject({ ok: true });
    }
  });
});

describe("benchmark runs", () => {
  it("measures each run like the server does, after the warm-up", async () => {
    let wall = 0;
    let cpu = 0;
    const meter: JobMeter = { now: () => new Date(0), wallMs: () => (wall += 1.5), cpuUs: () => (cpu += 700) };
    const [first] = benchmarkCases({ pointCounts: [] });
    const result = await runBenchmarkCase(first, { runs: 4, warmup: 2, meter });
    expect(result).toMatchObject({ id: first.id, workload: "singularity.optimize", failed: 0 });
    expect(result.summary.wall).toMatchObject({ count: 4, median: 1_500, p95: 1_500 });
    expect(result.summary.cpu).toMatchObject({ count: 4, total: 2_800 });
  });

  it("summarizes recorded ComputeJob rows per workload, failures counted apart", () => {
    const summary = summarizeRecordedJobs([
      { workload: "echo.simulate", status: "succeeded", wallTimeUs: 100, cpuTimeUs: 80 },
      { workload: "echo.simulate", status: "succeeded", wallTimeUs: 300, cpuTimeUs: 290 },
      { workload: "echo.simulate", status: "failed", wallTimeUs: 9_000, cpuTimeUs: 9_000 },
      { workload: "unknown", status: "succeeded", wallTimeUs: 1, cpuTimeUs: 1 },
    ]);
    expect(summary.map((s) => s.workload)).toEqual([...COMPUTE_WORKLOADS]);
    const simulate = summary.find((s) => s.workload === "echo.simulate")!;
    expect(simulate).toMatchObject({ jobs: 3, failed: 1 });
    expect(simulate.summary.wall).toMatchObject({ count: 2, max: 300 });
    expect(summary.find((s) => s.workload === "echo.generate")).toMatchObject({ jobs: 0, failed: 0 });
    expect(CPU_BACKEND.id).toBe("nexus-core-cpu");
  });
});
