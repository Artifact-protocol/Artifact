import { describe, expect, it } from "vitest";
import { ARTIFACT_KEYS } from "@/config/artifacts";
import { SUPPORTED_ASSETS } from "@/config/assets";
import { SWAP_VENUES } from "@/config/execution";
import { COMPUTE_WORKLOADS, CPU_BACKEND, JOB_FAILED_ERROR } from "@/config/nexus";
import { parseDefinition } from "./configuration";
import { generateRealities, type EchoInput } from "./echo";
import { simulateReality, type SimulationInput } from "./echo-simulation";
import { venueTokens } from "./execution";
import { cpuBackend, createComputeRunner, nexusCompute, processMeter, runOrThrow, trackJobs, type ComputeBackend, type JobMeter } from "./nexus";
import { DEFAULT_RISK_LIMITS } from "./risk-limits";
import { optimize, type OptimizerInput } from "./singularity";

const ONE_ETH = BigInt(10) ** BigInt(18);
const market = { feePerGasWei: BigInt(10_000_000), ethPriceUsdg: BigInt(3_000_000_000) };

const optimizerInput: OptimizerInput = {
  objective: "MAX_OUTCOME_WITHIN_DRAWDOWN",
  capital: { asset: "ETH", units: ONE_ETH },
  owned: ARTIFACT_KEYS,
  keep: ["AEGIS"],
  limits: { ...DEFAULT_RISK_LIMITS },
  market,
  network: "testnet",
};

const definition = parseDefinition(
  JSON.stringify({
    version: 1,
    capital: { asset: "USDG", amount: "100", chainId: 46630 },
    objective: "MIN_TRANSACTION_COST",
    artifacts: ["GAUNTLET", "PRISM", "AEGIS"],
    allocation: { targetsBps: { ETH: 5_000, USDG: 5_000 } },
  }),
);
const echoInput: EchoInput = { definition, owned: ARTIFACT_KEYS, market, network: "testnet" };

const venue = SWAP_VENUES.testnet!;
const T0 = new Date("2026-12-14T10:00:00Z");
const minutes = (m: number) => new Date(T0.getTime() + m * 60_000);
const simulationInput: SimulationInput = {
  definition,
  window: { startsAt: minutes(1), endsAt: minutes(7 * 24 * 60) },
  points: [
    { at: minutes(0), sqrtPriceX96: BigInt("4339505179874779489431521"), liquidity: BigInt(10) ** BigInt(17), feePerGasWei: BigInt(10_000_000) },
    { at: minutes(90), sqrtPriceX96: BigInt("4439505179874779489431521"), liquidity: BigInt(10) ** BigInt(17), feePerGasWei: null },
  ],
  recordedFeePerGasWei: BigInt(10_000_000),
  pool: { tokens: venueTokens(venue, SUPPORTED_ASSETS.testnet), feePips: venue.fee },
  now: minutes(120),
  network: "testnet",
};

describe("NEXUS compute layer", () => {
  it("NEXUS Core (CPU) gives exactly what the direct calls give, for every workload", async () => {
    expect(cpuBackend.id).toBe(CPU_BACKEND.id);
    expect(cpuBackend.workloads).toEqual(COMPUTE_WORKLOADS);
    expect(await runOrThrow(nexusCompute, { workload: "singularity.optimize", input: optimizerInput })).toEqual(optimize(optimizerInput));
    expect(await runOrThrow(nexusCompute, { workload: "echo.generate", input: echoInput })).toEqual(generateRealities(echoInput));
    const simulated = await runOrThrow(nexusCompute, { workload: "echo.simulate", input: simulationInput });
    expect(simulated).toEqual(simulateReality(simulationInput));
    expect(simulated.state).not.toBe("waiting");
  });

  it("reports the job's workload, status and backend", async () => {
    const result = await nexusCompute({ workload: "singularity.optimize", input: optimizerInput });
    expect(result).toMatchObject({ status: "succeeded", workload: "singularity.optimize", backend: CPU_BACKEND.id });
  });

  it("uses the first backend that supports the workload, so a backend can be swapped without changing callers", async () => {
    const used: string[] = [];
    const accelerated: ComputeBackend = {
      id: "future-backend",
      name: "Future backend",
      workloads: ["echo.simulate"],
      async run(job) {
        used.push(job.workload);
        return cpuBackend.run(job);
      },
    };
    const compute = createComputeRunner([accelerated, cpuBackend]);
    const simulated = await compute({ workload: "echo.simulate", input: simulationInput });
    expect(simulated).toMatchObject({ status: "succeeded", backend: "future-backend" });
    const optimized = await compute({ workload: "singularity.optimize", input: optimizerInput });
    expect(optimized).toMatchObject({ status: "succeeded", backend: CPU_BACKEND.id });
    expect(used).toEqual(["echo.simulate"]);
    if (simulated.status === "succeeded") expect(simulated.output).toEqual(simulateReality(simulationInput));
  });

  it("marks a job failed when its backend throws or no backend supports it", async () => {
    const broken: ComputeBackend = {
      id: "broken",
      name: "Broken",
      workloads: COMPUTE_WORKLOADS,
      async run() {
        throw new Error("out of memory");
      },
    };
    expect(await createComputeRunner([broken])({ workload: "echo.generate", input: echoInput })).toEqual({
      status: "failed",
      workload: "echo.generate",
      backend: "broken",
      error: JOB_FAILED_ERROR,
    });
    expect(await createComputeRunner([])({ workload: "echo.generate", input: echoInput })).toMatchObject({ status: "failed", backend: null });
    await expect(runOrThrow(createComputeRunner([broken]), { workload: "echo.generate", input: echoInput })).rejects.toThrow(JOB_FAILED_ERROR);
  });
});

/** A meter whose clocks move by fixed steps on each reading, so the measured numbers are known. */
function steppedMeter(): JobMeter {
  let wall = 1_000;
  let cpu = 50_000;
  let time = Date.parse("2026-12-15T12:00:00Z");
  return {
    now: () => new Date((time += 1_000)),
    wallMs: () => (wall += 2.5),
    cpuUs: () => (cpu += 1_200),
  };
}

describe("NEXUS workload tracking", () => {
  it("measures every job and passes its result through unchanged", async () => {
    const { compute, jobs } = trackJobs(nexusCompute, steppedMeter());
    const result = await compute({ workload: "singularity.optimize", input: optimizerInput });
    expect(result).toEqual(await nexusCompute({ workload: "singularity.optimize", input: optimizerInput }));
    await compute({ workload: "echo.simulate", input: simulationInput });
    expect(jobs).toEqual([
      {
        id: expect.any(String),
        workload: "singularity.optimize",
        backend: CPU_BACKEND.id,
        status: "succeeded",
        startedAt: new Date("2026-12-15T12:00:01Z"),
        finishedAt: new Date("2026-12-15T12:00:02Z"),
        wallTimeUs: 2_500,
        cpuTimeUs: 1_200,
      },
      {
        id: expect.any(String),
        workload: "echo.simulate",
        backend: CPU_BACKEND.id,
        status: "succeeded",
        startedAt: new Date("2026-12-15T12:00:03Z"),
        finishedAt: new Date("2026-12-15T12:00:04Z"),
        wallTimeUs: 2_500,
        cpuTimeUs: 1_200,
      },
    ]);
  });

  it("records failed jobs, with the backend that failed or none", async () => {
    const broken: ComputeBackend = {
      id: "broken",
      name: "Broken",
      workloads: ["echo.generate"],
      async run() {
        throw new Error("boom");
      },
    };
    const { compute, jobs } = trackJobs(createComputeRunner([broken]), steppedMeter());
    expect(await compute({ workload: "echo.generate", input: echoInput })).toMatchObject({ status: "failed" });
    expect(await compute({ workload: "echo.simulate", input: simulationInput })).toMatchObject({ status: "failed" });
    expect(jobs.map((j) => [j.workload, j.status, j.backend])).toEqual([
      ["echo.generate", "failed", "broken"],
      ["echo.simulate", "failed", null],
    ]);
  });

  it("measures real time and CPU of the server process by default", async () => {
    const { compute, jobs } = trackJobs(nexusCompute);
    await compute({ workload: "singularity.optimize", input: optimizerInput });
    expect(jobs).toHaveLength(1);
    expect(Number.isInteger(jobs[0].wallTimeUs) && jobs[0].wallTimeUs > 0).toBe(true);
    expect(Number.isInteger(jobs[0].cpuTimeUs) && jobs[0].cpuTimeUs >= 0).toBe(true);
    expect(jobs[0].finishedAt.getTime()).toBeGreaterThanOrEqual(jobs[0].startedAt.getTime());
    expect(processMeter.cpuUs()).toBeGreaterThan(0);
  });
});
