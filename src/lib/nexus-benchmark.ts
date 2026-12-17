import { ARTIFACT_KEYS } from "@/config/artifacts";
import { SUPPORTED_ASSETS } from "@/config/assets";
import { SWAP_VENUES } from "@/config/execution";
import { COMPUTE_WORKLOADS, GPU_CRITERIA, type ComputeWorkload } from "@/config/nexus";
import { NETWORKS, type NetworkKey } from "@/config/networks";
import type { ConfigurationDefinition } from "@/lib/configuration";
import { generateRealities, type EchoInput } from "@/lib/echo";
import { SCENARIO_STEP_MS } from "@/config/echo-on-demand";
import { scenarioPoints, type OnDemandInput } from "@/lib/echo-on-demand";
import type { PoolModel, PricePoint, SimulationInput } from "@/lib/echo-simulation";
import { venueTokens } from "@/lib/execution";
import { cpuBackend, createComputeRunner, processMeter, trackJobs, type ComputeJob, type JobMeter } from "@/lib/nexus";
import { DEFAULT_RISK_LIMITS } from "@/lib/risk-limits";
import type { OptimizerInput } from "@/lib/singularity";

/**
 * Benchmark of NEXUS Core (CPU): runs the real Forge and Echo computations (THE SINGULARITY, Echo realities, Echo
 * simulated execution) through the same CPU backend and the same measurement (`trackJobs`) the server uses, on
 * repeatable inputs, and judges them against the approved GPU criteria (`GPU_CRITERIA`).
 * The inputs are fixed test data in the shape the app stores (a deterministic price path, not market data); only the
 * measured times are results.
 */

/** Measured resource use of one job, in microseconds (as in the ComputeJob table). */
export type Sample = { wallTimeUs: number; cpuTimeUs: number };

export type Stats = { count: number; mean: number; median: number; p95: number; max: number; total: number };

/** Nearest-rank percentile of values already sorted ascending (p in 0–100). */
export function percentile(sorted: readonly number[], p: number): number {
  if (sorted.length === 0) return 0;
  const rank = Math.ceil((p / 100) * sorted.length);
  return sorted[Math.min(sorted.length, Math.max(1, rank)) - 1];
}

export function stats(values: readonly number[]): Stats {
  const sorted = [...values].sort((a, b) => a - b);
  const total = sorted.reduce((sum, v) => sum + v, 0);
  return {
    count: sorted.length,
    mean: sorted.length ? Math.round(total / sorted.length) : 0,
    median: percentile(sorted, 50),
    p95: percentile(sorted, 95),
    max: sorted.length ? sorted[sorted.length - 1] : 0,
    total,
  };
}

export type SampleSummary = { wall: Stats; cpu: Stats };

export function summarizeSamples(samples: readonly Sample[]): SampleSummary {
  return { wall: stats(samples.map((s) => s.wallTimeUs)), cpu: stats(samples.map((s) => s.cpuTimeUs)) };
}

/** Criterion 1: a workload needs a GPU only when its CPU p95 wall time per job is above the threshold. */
export function gpuNeeded(summary: SampleSummary): boolean {
  return summary.wall.p95 > GPU_CRITERIA.cpuP95ThresholdUs;
}

/** What a GPU benchmark must show for one workload. Unknown values (not measured yet) are null. */
export type GpuEvidence = {
  /** CPU p95 wall time per job at the real size. */
  cpuP95Us: number;
  /** GPU p95 wall time per job at the same size, including data transfer and cold start. */
  gpuP95Us: number | null;
  /** true when a test showed the GPU result equals the CPU result. */
  sameResult: boolean | null;
  /** GPU cost per job ÷ CPU cost per job. */
  costRatio: number | null;
  /** The owner approved a GPU job costing more than a CPU job. */
  ownerApprovedCost?: boolean;
};

export type GpuVerdict = { eligible: boolean; failed: string[] };

/** All four GPU criteria. A workload moves to a GPU backend only when `eligible`. */
export function gpuVerdict(evidence: GpuEvidence): GpuVerdict {
  const failed: string[] = [];
  if (!(evidence.cpuP95Us > GPU_CRITERIA.cpuP95ThresholdUs)) failed.push("cpu-fast-enough");
  if (evidence.gpuP95Us === null || evidence.gpuP95Us <= 0 || evidence.cpuP95Us / evidence.gpuP95Us < GPU_CRITERIA.minSpeedup) {
    failed.push("speedup");
  }
  if (evidence.sameResult !== true) failed.push("same-result");
  if (evidence.costRatio === null || (evidence.costRatio > 1 && evidence.ownerApprovedCost !== true)) failed.push("cost");
  return { eligible: failed.length === 0, failed };
}

/** A small deterministic generator (mulberry32), so every run of the benchmark uses the same inputs. */
export function seededRandom(seed: number): () => number {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

const Q96 = 2 ** 96;

/** sqrtPriceX96 of the venue pool for an ETH price in whole USDG (WETH 18 decimals, USDG 6). */
export function sqrtPriceFor(pool: PoolModel, usdgPerEth: number): bigint {
  const wethIsToken0 = pool.tokens.ETH.toLowerCase() < pool.tokens.USDG.toLowerCase();
  const usdgPerWethRaw = (usdgPerEth * 1e6) / 1e18;
  const price = wethIsToken0 ? usdgPerWethRaw : 1 / usdgPerWethRaw;
  return BigInt(Math.floor(Math.sqrt(price) * Q96));
}

/** About 1,000 ETH + 3,000,000 USDG in range (as in the Echo simulation tests). */
export const BENCHMARK_LIQUIDITY = BigInt(10) ** BigInt(17);
const FEE_PER_GAS_WEI = BigInt(10_000_000);
const START_PRICE = 3_000;
/** Spread of the price path over the whole period (about 5%), whatever the number of points. */
const PERIOD_VOLATILITY = 0.05;

/**
 * `count` price points evenly spread over the window: a seeded random walk around 3,000 USDG per ETH whose spread over
 * the whole period does not depend on `count`. The first point is just before the window starts (the entry price).
 */
export function benchmarkPricePoints(pool: PoolModel, count: number, window: { startsAt: Date; endsAt: Date }, seed = 4): PricePoint[] {
  const random = seededRandom(seed);
  const step = PERIOD_VOLATILITY / Math.sqrt(Math.max(1, count));
  const span = window.endsAt.getTime() - window.startsAt.getTime();
  const points: PricePoint[] = [];
  let price = START_PRICE;
  for (let i = 0; i < count; i += 1) {
    const at = i === 0 ? new Date(window.startsAt.getTime() - 60_000) : new Date(window.startsAt.getTime() + Math.floor((span * i) / count));
    points.push({
      at,
      sqrtPriceX96: sqrtPriceFor(pool, price),
      liquidity: BENCHMARK_LIQUIDITY,
      feePerGasWei: i === 0 ? FEE_PER_GAS_WEI : null,
    });
    price *= 1 + (random() * 2 - 1) * step * Math.sqrt(3);
  }
  return points;
}

/** The Machine the Echo cases use: USDG capital, THE PRISM 50/50, THE AEGIS limits, one THE GAUNTLET step. */
export function benchmarkDefinition(network: NetworkKey): ConfigurationDefinition {
  return {
    version: 1,
    capital: { asset: "USDG", amount: "100", chainId: NETWORKS[network].id },
    objective: "MAX_OUTCOME_WITHIN_DRAWDOWN",
    artifacts: ["GAUNTLET", "AEGIS", "PRISM"],
    allocation: { targetsBps: { ETH: 5_000, USDG: 5_000 } },
    workflow: { steps: [{ action: "SWAP", sell: "ETH", buy: "USDG", percentBps: 5_000 }] },
  } as ConfigurationDefinition;
}

export type BenchmarkCase = { id: string; workload: ComputeWorkload; size: string; job: ComputeJob };

const ONE_ETH = BigInt(10) ** BigInt(18);
const START = new Date("2026-12-14T10:00:00Z");
const END = new Date("2026-12-21T10:00:00Z");

/**
 * The cases measured: THE SINGULARITY for both objectives and both capital assets, the Echo realities of the benchmark
 * Machine, and the simulated execution of each of its five realities at every price-point count.
 */
export function benchmarkCases(options: { pointCounts: readonly number[]; network?: NetworkKey }): BenchmarkCase[] {
  const network = options.network ?? "mainnet";
  const venue = SWAP_VENUES[network];
  if (!venue) throw new Error(`No swap venue on ${network}`);
  const pool: PoolModel = { tokens: venueTokens(venue, SUPPORTED_ASSETS[network]), feePips: venue.fee };
  const market = { feePerGasWei: FEE_PER_GAS_WEI, ethPriceUsdg: BigInt(START_PRICE * 1_000_000) };
  const cases: BenchmarkCase[] = [];

  const capitals = [
    { asset: "ETH" as const, units: ONE_ETH },
    { asset: "USDG" as const, units: BigInt(1_000_000_000) },
  ];
  for (const objective of ["MAX_OUTCOME_WITHIN_DRAWDOWN", "MIN_TRANSACTION_COST"] as const) {
    for (const capital of capitals) {
      const input: OptimizerInput = {
        objective,
        capital,
        owned: ARTIFACT_KEYS,
        keep: ["GAUNTLET"],
        limits: { ...DEFAULT_RISK_LIMITS },
        market,
        network,
      };
      cases.push({ id: `singularity-${objective}-${capital.asset}`, workload: "singularity.optimize", size: `${objective}, ${capital.asset} capital`, job: { workload: "singularity.optimize", input } });
    }
  }

  const definition = benchmarkDefinition(network);
  const echoInput: EchoInput = { definition, owned: ARTIFACT_KEYS, market, network };
  cases.push({ id: "echo-generate", workload: "echo.generate", size: "5 realities", job: { workload: "echo.generate", input: echoInput } });

  const generated = generateRealities(echoInput);
  if (!generated.ok) throw new Error(generated.error);
  const window = { startsAt: START, endsAt: END };
  for (const count of options.pointCounts) {
    const points = benchmarkPricePoints(pool, count, window);
    for (const reality of generated.realities) {
      if (!reality.definition) continue;
      const input: SimulationInput = {
        definition: reality.definition as ConfigurationDefinition,
        window,
        points,
        recordedFeePerGasWei: FEE_PER_GAS_WEI,
        pool,
        now: new Date(END.getTime() + 60_000),
        network,
      };
      cases.push({
        id: `echo-simulate-${count}-${reality.position}`,
        workload: "echo.simulate",
        size: `${count} price points, reality ${String(reality.position).padStart(2, "0")} ${reality.kind}`,
        job: { workload: "echo.simulate", input },
      });
    }
  }

  // One on-demand run (five realities) over a 7-day period at one point per 15 minutes.
  const onDemandMs = END.getTime() - START.getTime();
  const backtestPoints = benchmarkPricePoints(pool, Math.round(onDemandMs / SCENARIO_STEP_MS) + 1, window);
  const onDemand = (points: PricePoint[]): OnDemandInput => ({ echo: echoInput, window, points, feePerGasWei: FEE_PER_GAS_WEI, pool, network });
  cases.push({ id: "echo-backtest-7d", workload: "echo.backtest", size: `7 days, ${backtestPoints.length} price points, 5 realities`, job: { workload: "echo.backtest", input: onDemand(backtestPoints) } });
  const scenario = scenarioPoints({ at: START, sqrtPriceX96: sqrtPriceFor(pool, START_PRICE), liquidity: backtestPoints[0].liquidity }, pool.tokens, -2_000, onDemandMs, SCENARIO_STEP_MS);
  cases.push({ id: "echo-scenario-7d", workload: "echo.scenario", size: `ETH -20% over 7 days, ${scenario.length} price points, 5 realities`, job: { workload: "echo.scenario", input: onDemand(scenario) } });
  return cases;
}

export type CaseResult = { id: string; workload: ComputeWorkload; size: string; failed: number; summary: SampleSummary };

/**
 * Runs one case `warmup` times unmeasured, then `runs` times measured with `trackJobs` on NEXUS Core (CPU), exactly
 * as the server measures a job.
 */
export async function runBenchmarkCase(
  benchmarkCase: BenchmarkCase,
  options: { runs: number; warmup?: number; meter?: JobMeter },
): Promise<CaseResult> {
  const runner = createComputeRunner([cpuBackend]);
  for (let i = 0; i < (options.warmup ?? 1); i += 1) await runner(benchmarkCase.job);
  const { compute, jobs } = trackJobs(runner, options.meter ?? processMeter);
  for (let i = 0; i < options.runs; i += 1) await compute(benchmarkCase.job);
  return {
    id: benchmarkCase.id,
    workload: benchmarkCase.workload,
    size: benchmarkCase.size,
    failed: jobs.filter((j) => j.status === "failed").length,
    summary: summarizeSamples(jobs),
  };
}

/** One recorded ComputeJob row as read for the benchmark report. */
export type ComputeJobRow = { workload: string; status: string; wallTimeUs: number; cpuTimeUs: number };

export type RecordedSummary = { workload: ComputeWorkload; jobs: number; failed: number; summary: SampleSummary };

/** Recorded jobs per workload (every workload listed, also with no jobs); rows of unknown workloads are left out. */
export function summarizeRecordedJobs(rows: readonly ComputeJobRow[]): RecordedSummary[] {
  return COMPUTE_WORKLOADS.map((workload) => {
    const own = rows.filter((r) => r.workload === workload);
    return {
      workload,
      jobs: own.length,
      failed: own.filter((r) => r.status === "failed").length,
      summary: summarizeSamples(own.filter((r) => r.status === "succeeded")),
    };
  });
}

/** Microseconds as a short readable duration ("850 µs", "12.4 ms", "3.21 s"). */
export function formatMicros(us: number): string {
  if (us < 1_000) return `${Math.round(us)} µs`;
  if (us < 1_000_000) return `${(us / 1_000).toFixed(1)} ms`;
  return `${(us / 1_000_000).toFixed(2)} s`;
}
