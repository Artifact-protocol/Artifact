/**
 * NEXUS compute layer: the workloads Quantum Forge and Quantum Echo run as compute jobs, and the processing
 * backend used today. Only "NEXUS Core (CPU)" exists: the existing TypeScript optimizer and simulation running in the
 * server process. A GPU or AI backend can be added later (after a benchmark) without changing Forge or Echo.
 */

/**
 * The kinds of compute job. The first three are existing computations, unchanged. "echo.backtest" and
 * "echo.scenario" are one on-demand run each: the five realities of a Machine, made and simulated with the same
 * code as a 7-day Echo, over historical pool prices or a chosen ETH price path (one job per run, so the hourly run
 * limit is counted from the recorded jobs).
 */
export const COMPUTE_WORKLOADS = ["singularity.optimize", "echo.generate", "echo.simulate", "echo.backtest", "echo.scenario"] as const;

/** The workloads that count as Quantum Echo on-demand runs (access level `maxOnDemandRunsPerHour`). */
export const ON_DEMAND_WORKLOADS = ["echo.backtest", "echo.scenario"] as const;

export type ComputeWorkload = (typeof COMPUTE_WORKLOADS)[number];

export const WORKLOAD_LABELS: Record<ComputeWorkload, string> = {
  "singularity.optimize": "THE SINGULARITY optimization (Quantum Forge)",
  "echo.generate": "Quantum Echo alternative realities (includes 05 Optimized)",
  "echo.simulate": "Quantum Echo simulated execution of one reality",
  "echo.backtest": "Quantum Echo historical backtest (five realities)",
  "echo.scenario": "Quantum Echo on-demand price scenario (five realities)",
};

/** The CPU backend: runs every workload in the server process. */
export const CPU_BACKEND = { id: "nexus-core-cpu", name: "NEXUS Core (CPU)" } as const;

/** Shown when a job fails inside its backend (a thrown error, not a refused input). */
export const JOB_FAILED_ERROR = "The computation could not be completed. Please try again.";

/** Compute job records are kept this long, then deleted automatically. */
export const JOB_RETENTION_DAYS = 90;

/** Old compute job records are deleted at most this often per server instance. */
export const JOB_PRUNE_INTERVAL_MS = 60 * 60 * 1000;

/**
 * When a workload may move from NEXUS Core (CPU) to a GPU backend ("meaningful performance
 * improvement", ARTIFACT NEXUS paper Part 02). All four must hold, on the workload at its real size:
 * 1. it is slow on the CPU: the CPU p95 wall time per job is above `cpuP95ThresholdUs` (otherwise a GPU is not needed);
 * 2. the GPU is at least `minSpeedup` times faster, measured including data transfer and cold start;
 * 3. the GPU gives exactly the same result as the CPU (a test);
 * 4. a GPU job costs no more than a CPU job, or the higher cost is approved.
 */
export const GPU_CRITERIA = {
  cpuP95ThresholdUs: 1_000_000,
  minSpeedup: 2,
} as const;

/** Price-point counts per simulated reality measured by `npm run bench:nexus` (one 7-day evaluation period). */
export const BENCHMARK_POINT_COUNTS = [1_000, 10_000, 100_000, 1_000_000] as const;
