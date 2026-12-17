import {
  BACKTEST_RANGE_DAYS,
  SCENARIO_CHANGE_MAX_PERCENT,
  SCENARIO_CHANGE_MIN_PERCENT,
  SCENARIO_DURATION_DAYS,
  type BacktestRangeDays,
  type ScenarioDurationDays,
} from "@/config/echo-on-demand";
import { activeNetworkKey, type NetworkKey } from "@/config/networks";
import { parseDefinition } from "@/lib/configuration";
import { generateRealities, toRealityView, type EchoInput, type EchoRealityView, type RealityDraft } from "@/lib/echo";
import type { EvaluationWindow } from "@/lib/echo-seal";
import {
  simulateReality,
  toSimulationView,
  type PoolModel,
  type PricePoint,
  type RealitySimulationView,
  type SimulationOutcome,
} from "@/lib/echo-simulation";
import type { VenueTokens } from "@/lib/execution";

/**
 * Quantum Echo on-demand simulation (historical backtest and price scenario).
 * Pure: no network, no database. The five realities of a saved Machine are made with the same rules as a 7-day Echo
 * (`generateRealities`) and each is simulated with the same model (`simulateReality`) over the given price points.
 * The result is not stored or sealed. Nothing here sends a transaction.
 */

const ZERO = BigInt(0);
const ONE = BigInt(1);
const DAY_MS = 24 * 60 * 60 * 1000;

export type OnDemandInput = {
  /** Makes the realities: the Machine's definition, the Operator's artifacts and the market at the start. */
  echo: EchoInput;
  window: EvaluationWindow;
  /** Price points by time: the last one at or before the start and every one after it, up to the end. */
  points: readonly PricePoint[];
  /** Fee per gas used for network fees when no point carries one. */
  feePerGasWei: bigint | null;
  pool: PoolModel;
  network?: NetworkKey;
};

export type OnDemandOutput =
  | { ok: false; error: string }
  | { ok: true; realities: { reality: RealityDraft; outcome: SimulationOutcome | null }[] };

/**
 * One on-demand run (the "echo.backtest" or "echo.scenario" NEXUS workload): the realities, then each available one
 * simulated over the whole window (as at the end of its period). An unavailable reality is not simulated.
 */
export function runOnDemand(input: OnDemandInput): OnDemandOutput {
  const generated = generateRealities(input.echo);
  if (!generated.ok) return generated;
  const network = input.network ?? input.echo.network ?? activeNetworkKey;
  return {
    ok: true,
    realities: generated.realities.map((reality) => ({
      reality,
      outcome:
        reality.status === "unavailable" || !reality.definition
          ? null
          : simulateReality({
              // Through JSON, exactly as a stored 7-day Echo reality is read back.
              definition: parseDefinition(JSON.stringify(reality.definition)),
              window: input.window,
              points: input.points,
              recordedFeePerGasWei: input.feePerGasWei,
              pool: input.pool,
              now: input.window.endsAt,
              network,
            }),
    })),
  };
}

/** The integer square root (floor) of a non-negative bigint. */
export function isqrt(n: bigint): bigint {
  if (n < ZERO) throw new Error("isqrt of a negative number");
  if (n < BigInt(2)) return n;
  let x = n;
  let y = (x + ONE) / BigInt(2);
  while (y < x) {
    x = y;
    y = (x + n / x) / BigInt(2);
  }
  return x;
}

const SCALE = BigInt(10) ** BigInt(18);
const BPS = BigInt(10_000);

/**
 * The pool's sqrtPriceX96 when the ETH price (in USDG) is `factorBps`/10,000 times its price at `sqrtPriceX96`.
 * When WETH is token0 the pool price is USDG per ETH, so sqrtPrice grows with √factor; otherwise it shrinks.
 */
export function scaledSqrtPrice(tokens: VenueTokens, sqrtPriceX96: bigint, factorBps: bigint): bigint {
  const rootScaled = isqrt((factorBps * SCALE * SCALE) / BPS); // √factor × 10^18
  const ethIsToken0 = tokens.ETH.toLowerCase() < tokens.USDG.toLowerCase();
  return ethIsToken0 ? (sqrtPriceX96 * rootScaled) / SCALE : (sqrtPriceX96 * SCALE) / rootScaled;
}

/**
 * An ETH price path from the pool state `start` to `changeBps` (e.g. −2,000 = −20%) over `durationMs`, straight
 * in the ETH price, one point every `stepMs` and one at the end. The in-range liquidity stays the pool's current one.
 */
export function scenarioPoints(
  start: { at: Date; sqrtPriceX96: bigint; liquidity: bigint },
  tokens: VenueTokens,
  changeBps: number,
  durationMs: number,
  stepMs: number,
): PricePoint[] {
  const t0 = start.at.getTime();
  const points: PricePoint[] = [{ at: start.at, sqrtPriceX96: start.sqrtPriceX96, liquidity: start.liquidity, feePerGasWei: null }];
  for (let elapsed = stepMs; ; elapsed += stepMs) {
    const done = elapsed >= durationMs;
    const e = done ? durationMs : elapsed;
    // factor = 1 + change × e / duration, in basis points.
    const factorBps = BPS + (BigInt(changeBps) * BigInt(e)) / BigInt(durationMs);
    points.push({ at: new Date(t0 + e), sqrtPriceX96: scaledSqrtPrice(tokens, start.sqrtPriceX96, factorBps), liquidity: start.liquidity, feePerGasWei: null });
    if (done) break;
  }
  return points;
}

/** Sample blocks `step` apart after `from` (or from `from` itself when `includeFrom`), up to `to`. */
export function sampleBlocks(from: bigint, to: bigint, step: bigint, includeFrom: boolean): bigint[] {
  const blocks: bigint[] = [];
  const s = step > ZERO ? step : ONE;
  for (let b = includeFrom ? from : from + s; b <= to; b += s) blocks.push(b);
  return blocks;
}

/** Blocks per sample interval, from two blocks and their times (at least 1). */
export function blocksPerInterval(a: { blockNumber: bigint; at: Date }, b: { blockNumber: bigint; at: Date }, intervalMs: number): bigint {
  const ms = b.at.getTime() - a.at.getTime();
  if (ms <= 0 || b.blockNumber <= a.blockNumber) return ONE;
  const step = ((b.blockNumber - a.blockNumber) * BigInt(intervalMs)) / BigInt(ms);
  return step > ZERO ? step : ONE;
}

export type OnDemandRequest =
  | { mode: "backtest"; configurationId: string; rangeDays: BacktestRangeDays }
  | { mode: "scenario"; configurationId: string; changePercent: number; durationDays: ScenarioDurationDays };

/** Reads the browser's request; only the listed periods, durations and whole percentages are accepted. */
export function parseOnDemandRequest(body: unknown): { ok: true; request: OnDemandRequest } | { ok: false; error: string } {
  if (!body || typeof body !== "object" || Array.isArray(body)) return { ok: false, error: "Send a JSON object." };
  const b = body as Record<string, unknown>;
  if (typeof b.configurationId !== "string" || b.configurationId.length === 0 || b.configurationId.length > 100) {
    return { ok: false, error: "Choose a saved Machine." };
  }
  if (b.mode === "backtest") {
    if (!(BACKTEST_RANGE_DAYS as readonly unknown[]).includes(b.rangeDays)) {
      return { ok: false, error: `Choose a period of ${BACKTEST_RANGE_DAYS.join(", ")} days.` };
    }
    return { ok: true, request: { mode: "backtest", configurationId: b.configurationId, rangeDays: b.rangeDays as BacktestRangeDays } };
  }
  if (b.mode === "scenario") {
    const change = b.changePercent;
    if (typeof change !== "number" || !Number.isInteger(change) || change < SCENARIO_CHANGE_MIN_PERCENT || change > SCENARIO_CHANGE_MAX_PERCENT) {
      return { ok: false, error: `The ETH price change must be a whole percentage from ${SCENARIO_CHANGE_MIN_PERCENT}% to +${SCENARIO_CHANGE_MAX_PERCENT}%.` };
    }
    if (!(SCENARIO_DURATION_DAYS as readonly unknown[]).includes(b.durationDays)) {
      return { ok: false, error: `Choose a length of ${SCENARIO_DURATION_DAYS.join(", ")} days.` };
    }
    return {
      ok: true,
      request: { mode: "scenario", configurationId: b.configurationId, changePercent: change, durationDays: b.durationDays as ScenarioDurationDays },
    };
  }
  return { ok: false, error: "Choose a historical backtest or a price scenario." };
}

export const daysToMs = (days: number) => days * DAY_MS;

export type OnDemandRealityView = EchoRealityView & { simulation: RealitySimulationView };

export type OnDemandView = {
  mode: OnDemandRequest["mode"];
  configurationId: string;
  configurationName: string;
  window: { startsAt: string; endsAt: string };
  /** Backtest: the period in days. Scenario: the change and length. */
  rangeDays: number | null;
  changePercent: number | null;
  durationDays: number | null;
  pricePoints: number;
  computedAt: string;
  realities: OnDemandRealityView[];
};

/** The browser view of a run's realities (no amounts are rounded here; the simulation view formats them). */
export function toOnDemandRealities(output: Extract<OnDemandOutput, { ok: true }>, network: NetworkKey): OnDemandRealityView[] {
  return output.realities.flatMap(({ reality, outcome }) => {
    const view = toRealityView(
      {
        position: reality.position,
        kind: reality.kind,
        status: reality.status,
        definition: reality.definition ? JSON.stringify(reality.definition) : "{}",
        details: JSON.stringify(reality.details),
      },
      network,
    );
    if (!view) return [];
    return [{ ...view, simulation: outcome ? toSimulationView(outcome, network) : { state: "not-simulated" as const } }];
  });
}
