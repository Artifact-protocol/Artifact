import { COMPUTE_WORKLOADS, CPU_BACKEND, JOB_FAILED_ERROR, type ComputeWorkload } from "@/config/nexus";
import { generateRealities, type EchoInput, type EchoResult } from "@/lib/echo";
import { runOnDemand, type OnDemandInput, type OnDemandOutput } from "@/lib/echo-on-demand";
import { simulateReality, type SimulationInput, type SimulationOutcome } from "@/lib/echo-simulation";
import { optimize, type OptimizerInput, type OptimizerResult } from "@/lib/singularity";

/**
 * NEXUS compute layer: Quantum Forge and Quantum Echo hand their computations to this layer as jobs
 * (a workload and its input) and get back a status and a result. Which backend processes a job is decided here, so a
 * GPU or AI backend can replace or join the CPU one without changing Forge or Echo.
 * Jobs run in the server process; `trackJobs` measures each one so the server can record it.
 */

export type WorkloadInput = {
  "singularity.optimize": OptimizerInput;
  "echo.generate": EchoInput;
  "echo.simulate": SimulationInput;
  "echo.backtest": OnDemandInput;
  "echo.scenario": OnDemandInput;
};

export type WorkloadOutput = {
  "singularity.optimize": OptimizerResult;
  "echo.generate": EchoResult;
  "echo.simulate": SimulationOutcome;
  "echo.backtest": OnDemandOutput;
  "echo.scenario": OnDemandOutput;
};

export type ComputeJob<W extends ComputeWorkload = ComputeWorkload> = { workload: W; input: WorkloadInput[W] };

/**
 * "succeeded": the backend finished; `output` is the computation's own result (which may itself say an input was
 * refused, as the optimizer does). "failed": the backend threw or no backend can run the workload.
 */
export type JobResult<W extends ComputeWorkload = ComputeWorkload> =
  | { status: "succeeded"; workload: W; backend: string; output: WorkloadOutput[W] }
  | { status: "failed"; workload: W; backend: string | null; error: string };

/** A processing backend. `run` must give the same output as the CPU backend for the same input. */
export interface ComputeBackend {
  id: string;
  name: string;
  workloads: readonly ComputeWorkload[];
  run<W extends ComputeWorkload>(job: ComputeJob<W>): Promise<WorkloadOutput[W]>;
}

type Handlers = { [W in ComputeWorkload]: (input: WorkloadInput[W]) => WorkloadOutput[W] };

const CPU_HANDLERS: Handlers = {
  "singularity.optimize": optimize,
  "echo.generate": generateRealities,
  "echo.simulate": simulateReality,
  "echo.backtest": runOnDemand,
  "echo.scenario": runOnDemand,
};

/** NEXUS Core (CPU): the existing optimizer and simulation code, run in this process. */
export const cpuBackend: ComputeBackend = {
  ...CPU_BACKEND,
  workloads: COMPUTE_WORKLOADS,
  async run<W extends ComputeWorkload>(job: ComputeJob<W>): Promise<WorkloadOutput[W]> {
    const handler = CPU_HANDLERS[job.workload] as (input: WorkloadInput[W]) => WorkloadOutput[W];
    return handler(job.input);
  },
};

/** Runs compute jobs on the first backend (in order) that supports their workload. */
export type ComputeRunner = <W extends ComputeWorkload>(job: ComputeJob<W>) => Promise<JobResult<W>>;

export function createComputeRunner(backends: readonly ComputeBackend[]): ComputeRunner {
  return async <W extends ComputeWorkload>(job: ComputeJob<W>): Promise<JobResult<W>> => {
    const backend = backends.find((b) => b.workloads.includes(job.workload));
    if (!backend) return { status: "failed", workload: job.workload, backend: null, error: JOB_FAILED_ERROR };
    try {
      const output = await backend.run(job);
      return { status: "succeeded", workload: job.workload, backend: backend.id, output };
    } catch {
      return { status: "failed", workload: job.workload, backend: backend.id, error: JOB_FAILED_ERROR };
    }
  };
}

/** The backends the app uses today: NEXUS Core (CPU) only. */
export const nexusCompute: ComputeRunner = createComputeRunner([cpuBackend]);

/** The output of a job that must succeed; a failed job is thrown as an error (as the direct call would have thrown). */
export async function runOrThrow<W extends ComputeWorkload>(compute: ComputeRunner, job: ComputeJob<W>): Promise<WorkloadOutput[W]> {
  const result = await compute(job);
  if (result.status === "failed") throw new Error(result.error);
  return result.output;
}

/** How a job's resource use is measured. Injected in tests; the app uses `processMeter`. */
export interface JobMeter {
  /** The current time, for the job's start and finish. */
  now(): Date;
  /** A monotonic clock in milliseconds, for the wall-clock duration. */
  wallMs(): number;
  /** The process's CPU time used so far (user + system), in microseconds. */
  cpuUs(): number;
}

/**
 * Measures the server process itself: `performance.now()` for the duration and `process.cpuUsage()` for CPU time.
 * The CPU backend runs each job synchronously, so no other request's code runs between the two CPU readings.
 */
export const processMeter: JobMeter = {
  now: () => new Date(),
  wallMs: () => performance.now(),
  cpuUs: () => {
    const usage = process.cpuUsage();
    return usage.user + usage.system;
  },
};

/** One compute job as run, with its measured (not estimated) resource use. */
export type TrackedJob = {
  /** Given when the job runs and kept as its record's id, so a Compute Credits spend can name its job. */
  id: string;
  workload: ComputeWorkload;
  backend: string | null;
  status: "succeeded" | "failed";
  startedAt: Date;
  finishedAt: Date;
  wallTimeUs: number;
  cpuTimeUs: number;
};

/**
 * Wraps a runner so every job it runs is measured and listed in `jobs`. Results are passed through unchanged,
 * so Forge and Echo get exactly what the wrapped runner gives.
 */
export function trackJobs(compute: ComputeRunner, meter: JobMeter = processMeter): { compute: ComputeRunner; jobs: TrackedJob[] } {
  const jobs: TrackedJob[] = [];
  const tracked: ComputeRunner = async <W extends ComputeWorkload>(job: ComputeJob<W>): Promise<JobResult<W>> => {
    const startedAt = meter.now();
    const wall0 = meter.wallMs();
    const cpu0 = meter.cpuUs();
    const finish = (status: TrackedJob["status"], backend: string | null) => {
      const cpu1 = meter.cpuUs();
      const wall1 = meter.wallMs();
      jobs.push({
        id: crypto.randomUUID(),
        workload: job.workload,
        backend,
        status,
        startedAt,
        finishedAt: meter.now(),
        wallTimeUs: Math.max(0, Math.round((wall1 - wall0) * 1000)),
        cpuTimeUs: Math.max(0, Math.round(cpu1 - cpu0)),
      });
    };
    let result: JobResult<W>;
    try {
      result = await compute(job);
    } catch (error) {
      finish("failed", null);
      throw error;
    }
    finish(result.status, result.backend);
    return result;
  };
  return { compute: tracked, jobs };
}
