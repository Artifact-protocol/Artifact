import type { ArtifactKey } from "@/artifacts/module";
import { getArtifact } from "@/config/artifacts";
import { ASSET_KEYS, type AssetKey } from "@/config/assets";
import { activeNetworkKey, type NetworkKey } from "@/config/networks";
import type { ObjectiveKey } from "@/config/objectives";
import { ALLOCATION_TOTAL_BPS } from "@/config/prism";
import { APPROVAL_GAS_UNITS, SWAP_GAS_UNITS } from "@/config/review";
import {
  ALLOCATION_STEP_BPS,
  ALWAYS_INCLUDED,
  ANNEALING,
  COMPLEXITY_PENALTY_BPS,
  NEEDS_SINGULARITY_NOTE,
  OBJECTIVE_NEEDS,
  PRICE_SCENARIOS,
  SPLIT_NEEDS,
  STRESS_SCENARIO,
  VIOLATION_PENALTY,
  type PriceScenarioKey,
} from "@/config/singularity";
import { allocationToInput, parseAllocation, type AllocationInput, type AllocationTargets } from "@/lib/allocation";
import { checkCompatibility, inGenesisOrder, joinNames } from "@/lib/compatibility";
import { canActivate } from "@/lib/reactor";
import { formatBps, type RiskLimits } from "@/lib/risk-limits";

/**
 * THE SINGULARITY optimizer: quantum-inspired simulated annealing on ordinary computers.
 *
 * The problem is written as a QUBO-style energy: one bit per optional artifact and one choice of allocation step.
 * energy = −score + VIOLATION_PENALTY × (broken rules). Simulated annealing walks this energy with a seeded random
 * generator, so the same input always gives the same suggestion. The space is small enough to also search it whole
 * (`searchAll`), which the tests use to check that annealing finds the best state.
 */

/** A broken compatibility, allocation or artifact rule counts this many times a broken limit. */
const STRUCTURAL_WEIGHT = 10;
const WEI_PER_ETH = BigInt(10) ** BigInt(18);
const ZERO = BigInt(0);

/** What the market looks like right now, read live (by the server). null = could not be read. */
export type MarketSnapshot = {
  /** Network fee per gas, in wei. */
  feePerGasWei: bigint | null;
  /** USDG smallest units for 1 ETH, from the venue pool's own price (slot0, not an oracle). */
  ethPriceUsdg: bigint | null;
};

export type OptimizerInput = {
  objective: ObjectiveKey;
  capital: { asset: AssetKey; units: bigint };
  /** Artifacts the Operator owns. */
  owned: readonly ArtifactKey[];
  /** Artifacts already chosen in the draft: always kept. */
  keep: readonly ArtifactKey[];
  /** THE AEGIS limits that apply to the draft (effectiveRiskLimits). */
  limits: RiskLimits;
  market: MarketSnapshot;
  network?: NetworkKey;
  seed?: number;
  iterations?: number;
};

export type ScenarioOutcome = { key: PriceScenarioKey; label: string; outcomeBps: number };

export type Evaluation = {
  artifacts: ArtifactKey[];
  targets: AllocationTargets;
  /** Share of the capital swapped by THE PRISM split, in basis points. */
  swappedBps: number;
  /** Worst swap cost THE AEGIS allows (price guard + slippage limit) on the swapped share, in bps of the capital. */
  swapCostBps: number;
  /** Estimated network fee for the split, in bps of the capital. */
  gasCostBps: number;
  costBps: number;
  scenarios: ScenarioOutcome[];
  /** Score taken off for artifacts the optimizer added. */
  complexityBps: number;
  /** Higher is better, in bps of the capital. */
  score: number;
  /** Plain-word reasons this state cannot be suggested; empty when it can. */
  violations: string[];
  energy: number;
};

export type Suggestion = {
  objective: ObjectiveKey;
  artifacts: ArtifactKey[];
  /** Artifacts not in the draft before. */
  added: ArtifactKey[];
  targets: AllocationTargets;
  allocation: AllocationInput;
  evaluation: Evaluation;
  /** How many different states were evaluated, and the run settings. */
  statesEvaluated: number;
  iterations: number;
  seed: number;
};

export type OptimizerResult = { ok: true; suggestion: Suggestion } | { ok: false; error: string };

/** Small, fast, seeded random numbers in [0, 1) (mulberry32). */
export function seededRandom(seed: number): () => number {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4_294_967_296;
  };
}

/** Every ETH target the search may pick: 0%, 5%, … 100%. */
export const ETH_STEPS: readonly number[] = Array.from(
  { length: ALLOCATION_TOTAL_BPS / ALLOCATION_STEP_BPS + 1 },
  (_, i) => i * ALLOCATION_STEP_BPS,
);

function targetsFor(ethBps: number): AllocationTargets {
  return { ETH: ethBps, USDG: ALLOCATION_TOTAL_BPS - ethBps };
}

const round2 = (n: number) => Math.round(n * 100) / 100;

/** Estimated network fee for the split swap (and the token approval before it), in wei. */
export function splitFeeWei(capitalAsset: AssetKey, feePerGasWei: bigint): { swap: bigint; total: bigint } {
  const swap = SWAP_GAS_UNITS * feePerGasWei;
  const approval = capitalAsset === "ETH" ? ZERO : APPROVAL_GAS_UNITS * feePerGasWei;
  return { swap, total: swap + approval };
}

/** A fee in wei as units of the capital asset; null when the ETH price is needed but unknown. */
function feeInCapitalUnits(wei: bigint, capitalAsset: AssetKey, ethPriceUsdg: bigint | null): bigint | null {
  if (capitalAsset === "ETH") return wei;
  if (ethPriceUsdg === null) return null;
  return (wei * ethPriceUsdg) / WEI_PER_ETH;
}

type Problem = {
  objective: ObjectiveKey;
  capital: { asset: AssetKey; units: bigint };
  keep: ReadonlySet<ArtifactKey>;
  base: ArtifactKey[];
  optional: ArtifactKey[];
  limits: RiskLimits;
  swapFeeWei: bigint;
  gasCostBpsIfSwap: number;
};

/** Scores one state: a combination and an ETH target. */
function evaluate(problem: Problem, artifacts: ArtifactKey[], ethBps: number): Evaluation {
  const { limits, objective, capital } = problem;
  const targets = targetsFor(ethBps);
  const swappedBps = ALLOCATION_TOTAL_BPS - targets[capital.asset];
  const swapCostBps = (swappedBps * (limits.maxPriceDeviationBps + limits.maxSlippageBps)) / ALLOCATION_TOTAL_BPS;
  const gasCostBps = swappedBps > 0 ? problem.gasCostBpsIfSwap : 0;
  const costBps = swapCostBps + gasCostBps;
  const scenarios = PRICE_SCENARIOS.map((s) => ({
    key: s.key,
    label: s.label,
    outcomeBps: round2((ethBps * s.ethChangeBps) / ALLOCATION_TOTAL_BPS - costBps),
  }));
  const present = new Set(artifacts);
  const added = artifacts.filter((key) => !problem.keep.has(key));
  const complexityBps = added.length * COMPLEXITY_PENALTY_BPS;

  const violations: string[] = [];
  for (const issue of checkCompatibility(artifacts).issues) violations.push(issue.message);
  const allocation = parseAllocation(allocationToInput(targets), limits.maxAssetExposureBps);
  if (!allocation.ok) violations.push(...allocation.errors.map((e) => e.error));
  if (swappedBps > 0 && !present.has(SPLIT_NEEDS)) {
    violations.push(`A split that swaps capital needs ${getArtifact(SPLIT_NEEDS).name}.`);
  }
  const needed = OBJECTIVE_NEEDS[objective].filter((key) => !present.has(key));
  if (needed.length > 0) violations.push(`This objective needs ${joinNames(needed, "and")}.`);
  // Rules about the shape of the configuration weigh more than the limits below, so when nothing fits, the reason
  // shown is the limit that blocks a well-formed configuration.
  const structural = violations.length;
  if (swappedBps > 0 && problem.swapFeeWei > limits.maxGasFeeWei) {
    violations.push("The estimated network fee for a swap is above your maximum network fee per transaction (THE AEGIS).");
  }
  const worst = Math.min(...scenarios.map((s) => s.outcomeBps));
  if (objective === "MAX_OUTCOME_WITHIN_DRAWDOWN") {
    const stress = scenarios.find((s) => s.key === STRESS_SCENARIO)!;
    if (-stress.outcomeBps > limits.maxDrawdownBps) {
      violations.push(
        `In the "${stress.label}" scenario the Machine would be ${formatBps(Math.ceil(-stress.outcomeBps))}% below its capital; your drawdown limit is ${formatBps(limits.maxDrawdownBps)}%.`,
      );
    }
  }

  const raw = objective === "MAX_OUTCOME_WITHIN_DRAWDOWN" ? worst : -costBps;
  const score = round2(raw - complexityBps);
  return {
    artifacts,
    targets,
    swappedBps,
    swapCostBps: round2(swapCostBps),
    gasCostBps: round2(gasCostBps),
    costBps: round2(costBps),
    scenarios,
    complexityBps,
    score,
    violations,
    energy: -score + VIOLATION_PENALTY * (STRUCTURAL_WEIGHT * structural + violations.length - structural),
  };
}

type Prepared = { ok: true; problem: Problem } | { ok: false; error: string };

/** Checks the input and builds the problem: which artifacts are fixed and which the search may add. */
export function prepare(input: OptimizerInput): Prepared {
  const network = input.network ?? activeNetworkKey;
  const owned = new Set(input.owned);
  if (input.capital.units <= ZERO) return { ok: false, error: "Enter the capital first." };
  for (const key of ALWAYS_INCLUDED) {
    if (!owned.has(key)) {
      return { ok: false, error: key === "SINGULARITY" ? NEEDS_SINGULARITY_NOTE : `You need ${getArtifact(key).name} in your inventory.` };
    }
  }
  for (const key of input.keep) {
    if (!owned.has(key)) return { ok: false, error: `${getArtifact(key).name} is not in your inventory.` };
    if (!canActivate(key, network)) return { ok: false, error: `Remove ${getArtifact(key).name} first: it cannot be activated on this network.` };
  }
  if (input.market.feePerGasWei === null) return { ok: false, error: "The network fee could not be read. Try again." };
  const fee = splitFeeWei(input.capital.asset, input.market.feePerGasWei);
  const feeUnits = feeInCapitalUnits(fee.total, input.capital.asset, input.market.ethPriceUsdg);
  if (feeUnits === null) return { ok: false, error: "The pool price could not be read. Try again." };

  const base = inGenesisOrder([...input.keep, ...ALWAYS_INCLUDED]);
  // THE REACTOR is never added by the optimizer: it does not model vault earnings. A REACTOR
  // already in the draft is kept.
  const optional = inGenesisOrder(input.owned).filter((key) => !base.includes(key) && key !== "REACTOR" && canActivate(key, network));
  // Fee as a share of the capital; above 100% is capped so the number stays readable.
  const gasCostBpsIfSwap = Math.min(Number((feeUnits * BigInt(1_000_000)) / input.capital.units) / 100, ALLOCATION_TOTAL_BPS);
  return {
    ok: true,
    problem: {
      objective: input.objective,
      capital: input.capital,
      keep: new Set(input.keep),
      base,
      optional,
      limits: input.limits,
      swapFeeWei: fee.swap,
      gasCostBpsIfSwap,
    },
  };
}

function combination(problem: Problem, bits: readonly boolean[]): ArtifactKey[] {
  return inGenesisOrder([...problem.base, ...problem.optional.filter((_, i) => bits[i])]);
}

function suggestionFrom(problem: Problem, best: Evaluation, statesEvaluated: number, iterations: number, seed: number): OptimizerResult {
  if (best.violations.length > 0) {
    return { ok: false, error: `No suggestion fits your limits. ${best.violations.join(" ")}` };
  }
  return {
    ok: true,
    suggestion: {
      objective: problem.objective,
      artifacts: best.artifacts,
      added: best.artifacts.filter((key) => !problem.keep.has(key)),
      targets: best.targets,
      allocation: allocationToInput(best.targets),
      evaluation: best,
      statesEvaluated,
      iterations,
      seed,
    },
  };
}

/**
 * Runs simulated annealing: each step flips one optional artifact or moves the ETH target by one step (sometimes
 * jumps), and accepts a worse state with probability exp(−Δ/T) while the temperature T cools down geometrically.
 * The best state seen is returned; a state that breaks a rule is never suggested.
 */
export function optimize(input: OptimizerInput): OptimizerResult {
  const prepared = prepare(input);
  if (!prepared.ok) return prepared;
  const { problem } = prepared;
  const seed = input.seed ?? ANNEALING.defaultSeed;
  const iterations = input.iterations ?? ANNEALING.iterations;
  const random = seededRandom(seed);
  const cache = new Map<string, Evaluation>();
  const score = (bits: boolean[], step: number) => {
    const key = `${bits.map(Number).join("")}:${step}`;
    let found = cache.get(key);
    if (!found) {
      found = evaluate(problem, combination(problem, bits), ETH_STEPS[step]);
      cache.set(key, found);
    }
    return found;
  };

  let bits = problem.optional.map(() => false);
  // Start with all capital kept in the capital asset.
  let step = input.capital.asset === "ETH" ? ETH_STEPS.length - 1 : 0;
  let current = score(bits, step);
  let best = current;
  const cooling = Math.pow(ANNEALING.endTemperature / ANNEALING.startTemperature, 1 / Math.max(iterations - 1, 1));
  let temperature = ANNEALING.startTemperature;

  for (let i = 0; i < iterations; i++) {
    let nextBits = bits;
    let nextStep = step;
    const roll = random();
    if (problem.optional.length > 0 && roll < 0.45) {
      const flip = Math.floor(random() * problem.optional.length);
      nextBits = bits.map((on, j) => (j === flip ? !on : on));
    } else if (roll < 0.9) {
      nextStep = Math.min(ETH_STEPS.length - 1, Math.max(0, step + (random() < 0.5 ? -1 : 1)));
    } else {
      nextStep = Math.floor(random() * ETH_STEPS.length);
    }
    const next = score(nextBits, nextStep);
    const delta = next.energy - current.energy;
    if (delta <= 0 || random() < Math.exp(-delta / temperature)) {
      bits = nextBits;
      step = nextStep;
      current = next;
      if (current.energy < best.energy) best = current;
    }
    temperature *= cooling;
  }
  return suggestionFrom(problem, best, cache.size, iterations, seed);
}

/** Evaluates every state (the space is small). Used by the tests to check the annealing result. */
export function searchAll(input: OptimizerInput): OptimizerResult {
  const prepared = prepare(input);
  if (!prepared.ok) return prepared;
  const { problem } = prepared;
  let best: Evaluation | null = null;
  let count = 0;
  for (let mask = 0; mask < 1 << problem.optional.length; mask++) {
    const bits = problem.optional.map((_, i) => (mask & (1 << i)) !== 0);
    for (const ethBps of ETH_STEPS) {
      const e = evaluate(problem, combination(problem, bits), ethBps);
      count++;
      if (!best || e.energy < best.energy) best = e;
    }
  }
  return suggestionFrom(problem, best!, count, 0, 0);
}

/** "ETH 40% · USDG 60%" for the suggestion card. */
export function targetsSummary(targets: AllocationTargets): string {
  return ASSET_KEYS.map((key) => `${key} ${formatBps(targets[key])}%`).join(" · ");
}
