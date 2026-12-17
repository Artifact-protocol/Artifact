import { formatUnits } from "viem";
import type { StoredResultInfo } from "@/lib/echo-result";
import { ASSET_KEYS, getAsset, isAssetKey, REACTOR_HOLDING, type AssetKey, type HoldingKey } from "@/config/assets";
import { activeNetworkKey, type NetworkKey } from "@/config/networks";
import { SIMULATION_TIMELINE_BUCKET_MS } from "@/config/echo";
import { STEP_PERCENT_MAX_BPS } from "@/config/gauntlet";
import { APPROVAL_GAS_UNITS, SWAP_GAS_UNITS } from "@/config/review";
import { checkTransaction } from "@/lib/aegis-guard";
import { readStoredAllocation } from "@/lib/allocation";
import { parseAmount, readArtifacts, readCapitalAndObjective, type ConfigurationDefinition } from "@/lib/configuration";
import type { ExitRule, ExitThreshold } from "@/lib/echo";
import { evaluationPhase, type EvaluationWindow } from "@/lib/echo-seal";
import {
  applySwap,
  buildProposedSwap,
  holdingsValue,
  midAmountOut,
  sellUnitsFor,
  startingHoldingsFor,
  valueOf,
  VALUE_ASSET,
  type Holdings,
  type VaultRate,
  type VenueTokens,
} from "@/lib/execution";
import { differenceBps } from "@/lib/performance";
import { buildReviewPlan } from "@/lib/review";
import { effectiveRiskLimits, type RiskLimits } from "@/lib/risk-limits";
import { readStoredWorkflow } from "@/lib/workflow";

/**
 * Quantum Echo simulated execution. Pure: no network, no database; the caller passes the price
 * points read from the venue pool (a pool price, not an oracle) and the time.
 *
 * A reality is simulated once at the start of its evaluation period: its THE PRISM split and THE GAUNTLET steps, in
 * order, at the pool state when the period begins. Each swap uses Uniswap V3 math with the pool fee and the in-range
 * liquidity at that moment, and THE AEGIS checks it exactly as it checks a real swap; a swap it would stop is not
 * simulated and the remaining steps stop. Alternative Exit then checks its exit rule at every later price point.
 * Nothing here sends a transaction.
 *
 * THE REACTOR (kept simple and honest): a deposit or withdrawal is simulated with its network fee and
 * checked by THE AEGIS like a real one, at a fixed share price of 1 share = 1 unit of the vault's asset. Vault earnings
 * are not simulated, so a REACTOR position keeps its value at entry. A simulated Machine starts without a REACTOR
 * position, so a withdrawal with nothing to withdraw is skipped (as in real execution).
 */

/** Quantum Echo's fixed REACTOR share price: vault earnings are not simulated. */
export const SIMULATED_VAULT_RATE: VaultRate = { asset: "USDG", assets: BigInt(1), shares: BigInt(1) };

const ZERO = BigInt(0);
const ONE = BigInt(1);
const Q96 = BigInt(2) ** BigInt(96);
const FEE_SCALE = BigInt(1_000_000);
const BPS = BigInt(10_000);
const ONE_ETH = BigInt(10) ** BigInt(18);

/** The pool's state after a Swap event or at a live read. */
export type PricePoint = {
  at: Date;
  sqrtPriceX96: bigint;
  /** In-range liquidity (Uniswap V3 L). */
  liquidity: bigint;
  /** Fee per gas in wei (live reads only). */
  feePerGasWei: bigint | null;
};

/** The venue's pool: its tokens (ETH trades as WETH) and fee in hundredths of a basis point (500 = 0.05%). */
export type PoolModel = { tokens: VenueTokens; feePips: number };

export type SwapEstimate = {
  amountOut: bigint;
  /** The pool's price after this swap (same in-range liquidity). */
  sqrtPriceAfter: bigint;
  /** Pool fee taken from the amount sold, in the sold asset's units. */
  poolFee: bigint;
};

function isToken0(token: string, other: string): boolean {
  return token.toLowerCase() < other.toLowerCase();
}

const ceilDiv = (a: bigint, b: bigint) => (a + b - ONE) / b;

/**
 * What selling `amountIn` returns in a Uniswap V3 pool whose in-range liquidity stays `liquidity` (the swap does not
 * cross into another range). Rounded down, like the pool. 0 when there is no liquidity.
 */
export function estimateSwap(pool: PoolModel, sell: AssetKey, buy: AssetKey, amountIn: bigint, sqrtPriceX96: bigint, liquidity: bigint): SwapEstimate {
  if (amountIn <= ZERO || sqrtPriceX96 <= ZERO) return { amountOut: ZERO, sqrtPriceAfter: sqrtPriceX96, poolFee: ZERO };
  const lessFee = (amountIn * (FEE_SCALE - BigInt(pool.feePips))) / FEE_SCALE;
  const poolFee = amountIn - lessFee;
  if (liquidity <= ZERO || lessFee <= ZERO) return { amountOut: ZERO, sqrtPriceAfter: sqrtPriceX96, poolFee };
  const L = liquidity;
  const P = sqrtPriceX96;
  if (isToken0(pool.tokens[sell], pool.tokens[buy])) {
    // token0 in: the price goes down. sqrtNext = L·P / (L + a·P / Q96), rounded up.
    const next = ceilDiv(L * Q96 * P, L * Q96 + lessFee * P);
    return { amountOut: (L * (P - next)) / Q96, sqrtPriceAfter: next, poolFee };
  }
  // token1 in: the price goes up. sqrtNext = P + a·Q96 / L, rounded down.
  const next = P + (lessFee * Q96) / L;
  return { amountOut: (L * Q96 * (next - P)) / (next * P), sqrtPriceAfter: next, poolFee };
}

/** USDG smallest units for 1 ETH at the pool's mid price. */
export function ethPriceAt(tokens: VenueTokens, sqrtPriceX96: bigint): bigint {
  return midAmountOut(tokens.ETH, tokens.USDG, ONE_ETH, sqrtPriceX96);
}

function readThreshold(raw: unknown): ExitThreshold | null {
  if (!raw || typeof raw !== "object") return null;
  const t = raw as Partial<ExitThreshold>;
  if ((t.operator !== "at-or-above" && t.operator !== "at-or-below") || typeof t.ethPriceUsdg !== "string") return null;
  return /^\d{1,60}$/.test(t.ethPriceUsdg) ? { operator: t.operator, ethPriceUsdg: t.ethPriceUsdg } : null;
}

/** Alternative Exit's stored exit rule, or null when there is none or it cannot be read. */
export function readStoredExitRule(raw: unknown): ExitRule | null {
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) return null;
  const r = raw as Partial<ExitRule>;
  const takeProfit = readThreshold(r.takeProfit);
  const stopLoss = readThreshold(r.stopLoss);
  if (!isAssetKey(r.sell) || !isAssetKey(r.buy) || r.sell === r.buy || !takeProfit || !stopLoss) return null;
  const percent = r.percentBps;
  if (typeof percent !== "number" || !Number.isInteger(percent) || percent <= 0 || percent > STEP_PERCENT_MAX_BPS) return null;
  return { ...(r as ExitRule), takeProfit, stopLoss };
}

/** true when the ETH price has reached the threshold (thresholds are read with readStoredExitRule). */
export function thresholdReached(threshold: ExitThreshold, ethPriceUsdg: bigint): boolean {
  const level = BigInt(threshold.ethPriceUsdg);
  return threshold.operator === "at-or-above" ? ethPriceUsdg >= level : ethPriceUsdg <= level;
}

export type SimulatedSwap = {
  /** 1-based; the exit swap comes after the plan's steps. */
  number: number;
  source: "prism" | "gauntlet" | "exit";
  /** REACTOR = THE REACTOR's vault: a deposit buys it, a withdrawal sells it. */
  sell: HoldingKey;
  buy: HoldingKey;
  at: Date;
  /** "filled": simulated; "stopped": THE AEGIS would stop it, so nothing was swapped. */
  status: "filled" | "stopped";
  sold: bigint;
  received: bigint;
  /** Pool fee, in the sold asset's units. */
  poolFee: bigint;
  /** How far the result is below the pool's mid price (pool fee + price impact), in basis points. */
  shortfallBps: number;
  /** Network fee of the swap and any token approval before it; 0 when stopped. */
  networkFeeWei: bigint;
  /** What this swap cost, in USDG units at the pool price when it happened; all 0 when stopped. */
  cost: SwapCost;
  violations: string[];
};

/** Costs in USDG units at the pool price (not an oracle). */
export type SwapCost = { poolFee: bigint; priceImpact: bigint; network: bigint };

/** How a reality's simulated value moved over its evaluation period. */
export type SimulationComparison = {
  /** Value right after the entry swaps (at the pool's recorded entry price, less the entry network fees). */
  entryValue: bigint;
  /** "exit": value right after the exit rule's swap; "now"/"end": the newest value (no exit reached). */
  exit: { kind: "exit" | "now" | "end"; at: Date; value: bigint };
  /** The lowest simulated value in the period so far; the drawdown is how far it is below the starting value (0 if never). */
  lowest: { value: bigint; at: Date };
  drawdownBps: number;
  costs: SwapCost & { total: bigint; bps: number | null; swaps: number };
  /** Simulated value over time: the entry, the newest value in each SIMULATION_TIMELINE_BUCKET_MS, then the horizon. */
  timeline: { at: Date; value: bigint }[];
};

export type SimulationOutcome =
  | { state: "waiting"; startsAt: Date }
  | { state: "no-data" }
  | { state: "unavailable"; reason: "no-fee" | "unreadable" }
  | {
      state: "running" | "ended";
      entryAt: Date;
      swaps: SimulatedSwap[];
      /** true when THE AEGIS stopped a step of the plan (the rest was not simulated). */
      planStopped: boolean;
      exit: { triggered: boolean; at: Date | null; side: "take-profit" | "stop-loss" | null } | null;
      holdings: Holdings;
      networkFeesWei: bigint;
      /** USDG units at the pool price: capital at the start, and the simulated holdings less network fees now. */
      startingValue: bigint;
      value: bigint;
      differenceBps: number | null;
      valuedAt: Date;
      ethPriceUsdg: bigint;
      pointsUsed: number;
      comparison: SimulationComparison;
    };

export type SimulationInput = {
  /** The reality's stored definition (Alternative Exit's carries its exit rule). */
  definition: ConfigurationDefinition;
  window: EvaluationWindow;
  /** Price points sorted by time: the last one at or before the start (if any) and every one after it. */
  points: readonly PricePoint[];
  /** Fee per gas recorded with the Echo set, used when no price point carries one. */
  recordedFeePerGasWei: bigint | null;
  pool: PoolModel;
  now: Date;
  network?: NetworkKey;
  /** Width of a timeline step (default SIMULATION_TIMELINE_BUCKET_MS). */
  timelineBucketMs?: number;
};

type Parts = {
  capital: { asset: AssetKey; units: bigint };
  limits: RiskLimits;
  source: "aegis" | "default";
  allocation: ReturnType<typeof readStoredAllocation>;
  steps: NonNullable<ReturnType<typeof readStoredWorkflow>>;
};

function readParts(definition: ConfigurationDefinition, network: NetworkKey): Parts | null {
  const { capital } = readCapitalAndObjective(definition);
  const artifacts = readArtifacts(definition);
  if (!capital || !artifacts) return null;
  const asset = getAsset(capital.asset, network);
  const amount = parseAmount(capital.amount, asset.decimals, asset.symbol);
  if (!amount.ok) return null;
  const limits = effectiveRiskLimits(artifacts, definition.riskLimits);
  return {
    capital: { asset: capital.asset, units: amount.units },
    limits: limits.limits,
    source: limits.source,
    allocation: readStoredAllocation(definition.allocation),
    steps: readStoredWorkflow(definition.workflow) ?? [],
  };
}

/** The newest fee per gas known at `at`, else the one recorded with the set. */
function feeAt(points: readonly PricePoint[], at: Date, recorded: bigint | null): bigint | null {
  for (let i = points.length - 1; i >= 0; i--) {
    const p = points[i];
    if (p.at.getTime() <= at.getTime() && p.feePerGasWei !== null) return p.feePerGasWei;
  }
  return recorded;
}

type Market = { sqrtPriceX96: bigint; liquidity: bigint };

type TradeRequest = {
  number: number;
  source: SimulatedSwap["source"];
  sell: AssetKey;
  buy: AssetKey;
  sellAmount: bigint;
  /** Network fee of the swap transaction alone (THE AEGIS limit is per transaction), and of everything it needs. */
  swapFeeWei: bigint;
  totalFeeWei: bigint;
};

/** One simulated swap, checked by THE AEGIS exactly like a real one. Returns the new holdings and market. */
function trade(
  pool: PoolModel,
  parts: Parts,
  holdings: Holdings,
  market: Market,
  startingValue: bigint,
  at: Date,
  req: TradeRequest,
): { swap: SimulatedSwap; holdings: Holdings; market: Market } {
  const estimate = estimateSwap(pool, req.sell, req.buy, req.sellAmount, market.sqrtPriceX96, market.liquidity);
  const proposal = buildProposedSwap({
    sell: req.sell,
    buy: req.buy,
    capitalAsset: parts.capital.asset,
    sellAmount: req.sellAmount,
    quotedBuyAmount: estimate.amountOut,
    maxSlippageBps: parts.limits.maxSlippageBps,
    sqrtPriceX96: market.sqrtPriceX96,
    estimatedGasFeeWei: req.swapFeeWei,
    // The simulated configuration holds exactly these amounts; network fees are assumed paid from the wallet.
    freshBalances: { sellAsset: holdings[req.sell], eth: (req.sell === "ETH" ? holdings.ETH : ZERO) + req.swapFeeWei },
    holdings,
    startingValue,
    tokens: pool.tokens,
    vault: SIMULATED_VAULT_RATE,
  });
  const reference = proposal.referenceBuyAmount;
  const shortfall = reference > estimate.amountOut ? reference - estimate.amountOut : ZERO;
  const shortfallBps = reference > ZERO ? Number(ceilDiv(shortfall * BPS, reference)) : 0;
  // A swap back into the capital asset is not held to the exposure limit, in simulation as in real execution.
  const { violations } = checkTransaction(parts.limits, proposal);
  const base = { number: req.number, source: req.source, sell: req.sell, buy: req.buy, at, shortfallBps };
  if (violations.length > 0) {
    return {
      swap: {
        ...base,
        status: "stopped",
        sold: ZERO,
        received: ZERO,
        poolFee: ZERO,
        networkFeeWei: ZERO,
        cost: { poolFee: ZERO, priceImpact: ZERO, network: ZERO },
        violations: violations.map((v) => v.message),
      },
      holdings,
      market,
    };
  }
  return {
    swap: {
      ...base,
      status: "filled",
      sold: req.sellAmount,
      received: estimate.amountOut,
      poolFee: estimate.poolFee,
      networkFeeWei: req.totalFeeWei,
      cost: swapCost(pool, req, estimate.poolFee, shortfall, market.sqrtPriceX96),
      violations: [],
    },
    holdings: applySwap(holdings, req.sell, req.buy, req.sellAmount, estimate.amountOut),
    market: { sqrtPriceX96: estimate.sqrtPriceAfter, liquidity: market.liquidity },
  };
}

/**
 * A filled swap's cost in USDG units at the pool price it saw: the pool fee and the price impact (together, how far the
 * result is below the mid price) and the network fee of the swap and any approval before it.
 */
function swapCost(pool: PoolModel, req: TradeRequest, poolFee: bigint, shortfall: bigint, sqrtPriceX96: bigint): SwapCost {
  const below = valueOf(req.buy, shortfall, pool.tokens, sqrtPriceX96);
  const fee = valueOf(req.sell, poolFee, pool.tokens, sqrtPriceX96);
  const poolFeeValue = fee < below ? fee : below;
  return { poolFee: poolFeeValue, priceImpact: below - poolFeeValue, network: valueOf("ETH", req.totalFeeWei, pool.tokens, sqrtPriceX96) };
}

/**
 * THE REACTOR deposit or withdrawal in simulation: 1 share = 1 unit of the vault's asset, no pool fee, the
 * network fee of the step's transactions; checked by THE AEGIS like a real one (a vault action, with no vault problem).
 */
function vaultTrade(
  parts: Parts,
  pool: PoolModel,
  holdings: Holdings,
  market: Market,
  startingValue: bigint,
  at: Date,
  req: { number: number; sell: HoldingKey; buy: HoldingKey; amount: bigint; mainFeeWei: bigint; totalFeeWei: bigint },
): { swap: SimulatedSwap; holdings: Holdings } {
  const proposal = buildProposedSwap({
    sell: req.sell,
    buy: req.buy,
    capitalAsset: parts.capital.asset,
    sellAmount: req.amount,
    quotedBuyAmount: req.amount,
    maxSlippageBps: parts.limits.maxSlippageBps,
    sqrtPriceX96: market.sqrtPriceX96,
    estimatedGasFeeWei: req.mainFeeWei,
    freshBalances: { sellAsset: holdings[req.sell], eth: req.mainFeeWei },
    holdings,
    startingValue,
    tokens: pool.tokens,
    vault: SIMULATED_VAULT_RATE,
    vaultAction: { referenceBuyAmount: req.amount, problem: null },
  });
  const { violations } = checkTransaction(parts.limits, proposal);
  const base = { number: req.number, source: "gauntlet" as const, sell: req.sell, buy: req.buy, at, shortfallBps: 0, poolFee: ZERO };
  if (violations.length > 0) {
    return {
      swap: {
        ...base,
        status: "stopped",
        sold: ZERO,
        received: ZERO,
        networkFeeWei: ZERO,
        cost: { poolFee: ZERO, priceImpact: ZERO, network: ZERO },
        violations: violations.map((v) => v.message),
      },
      holdings,
    };
  }
  return {
    swap: {
      ...base,
      status: "filled",
      sold: req.amount,
      received: req.amount,
      networkFeeWei: req.totalFeeWei,
      cost: { poolFee: ZERO, priceImpact: ZERO, network: valueOf("ETH", req.totalFeeWei, pool.tokens, market.sqrtPriceX96) },
      violations: [],
    },
    holdings: applySwap(holdings, req.sell, req.buy, req.amount, req.amount),
  };
}

/** Holdings value less the network fees paid so far, both at the same pool price; never below 0. */
function netValue(holdings: Holdings, feesWei: bigint, tokens: VenueTokens, sqrtPriceX96: bigint): bigint {
  const gross = holdingsValue(holdings, tokens, sqrtPriceX96, SIMULATED_VAULT_RATE);
  const fees = valueOf("ETH", feesWei, tokens, sqrtPriceX96);
  return gross > fees ? gross - fees : ZERO;
}

const ceilBps = (part: bigint, whole: bigint): number | null => (whole > ZERO ? Number(ceilDiv(part * BPS, whole)) : null);

/** Network fee of a swap selling `sell`: the swap, plus a token approval before it when `sell` is a token. */
function exitFees(sell: AssetKey, feePerGasWei: bigint, network: NetworkKey) {
  const swap = SWAP_GAS_UNITS * feePerGasWei;
  return { swap, total: swap + (getAsset(sell, network).kind === "erc20" ? APPROVAL_GAS_UNITS * feePerGasWei : ZERO) };
}

/**
 * Simulates one reality over its evaluation period up to `now`. The same input always gives the same result.
 */
export function simulateReality(input: SimulationInput): SimulationOutcome {
  const network = input.network ?? activeNetworkKey;
  const { window, now, pool } = input;
  if (evaluationPhase(window, now) === "upcoming") return { state: "waiting", startsAt: window.startsAt };
  const horizon = now.getTime() < window.endsAt.getTime() ? now : window.endsAt;
  const points = input.points
    .filter((p) => p.at.getTime() <= horizon.getTime())
    .slice()
    .sort((a, b) => a.at.getTime() - b.at.getTime());
  const before = points.filter((p) => p.at.getTime() <= window.startsAt.getTime());
  const entry = before.length > 0 ? before[before.length - 1] : points.find((p) => p.at.getTime() > window.startsAt.getTime());
  if (!entry) return { state: "no-data" };
  const entryAt = entry.at.getTime() > window.startsAt.getTime() ? entry.at : window.startsAt;

  const parts = readParts(input.definition, network);
  if (!parts) return { state: "unavailable", reason: "unreadable" };
  const feePerGas = feeAt(points, entryAt, input.recordedFeePerGasWei);
  if (feePerGas === null) return { state: "unavailable", reason: "no-fee" };

  let holdings = startingHoldingsFor(parts.capital, ASSET_KEYS);
  let market: Market = { sqrtPriceX96: entry.sqrtPriceX96, liquidity: entry.liquidity };
  const startingValue = valueOf(parts.capital.asset, parts.capital.units, pool.tokens, entry.sqrtPriceX96);
  const swaps: SimulatedSwap[] = [];
  let planStopped = false;

  const plan = buildReviewPlan(
    { capital: parts.capital, allocation: parts.allocation, steps: parts.steps, limits: parts.limits, limitsSource: parts.source },
    feePerGas,
  );
  for (const step of plan.steps) {
    const fees = step.transactions.map((t) => t.feeWei ?? ZERO);
    if (step.action !== "SWAP") {
      const amount = sellUnitsFor(step, holdings);
      if (step.action === "WITHDRAW" && amount <= ZERO) continue; // nothing to withdraw, as in real execution
      const mainTx = step.transactions.findIndex((t) => t.kind !== "approval");
      const vault = vaultTrade(parts, pool, holdings, market, startingValue, entryAt, {
        number: step.number,
        sell: step.sell,
        buy: step.buy,
        amount,
        mainFeeWei: mainTx >= 0 ? fees[mainTx] : ZERO,
        totalFeeWei: fees.reduce((a, b) => a + b, ZERO),
      });
      swaps.push(vault.swap);
      holdings = vault.holdings;
      if (vault.swap.status === "stopped") {
        planStopped = true;
        break;
      }
      continue;
    }
    const swapTx = step.transactions.findIndex((t) => t.kind === "swap");
    const result = trade(pool, parts, holdings, market, startingValue, entryAt, {
      number: step.number,
      source: step.source,
      sell: step.sell as AssetKey,
      buy: step.buy as AssetKey,
      sellAmount: sellUnitsFor(step, holdings),
      swapFeeWei: swapTx >= 0 ? fees[swapTx] : ZERO,
      totalFeeWei: fees.reduce((a, b) => a + b, ZERO),
    });
    swaps.push(result.swap);
    holdings = result.holdings;
    market = result.market;
    if (result.swap.status === "stopped") {
      planStopped = true;
      break;
    }
  }

  const entryHoldings = holdings;
  const entryFeesWei = swaps.reduce((sum, s) => sum + s.networkFeeWei, ZERO);

  // After the entry, the pool's own recorded state applies again: the simulated swaps never happened on-chain.
  const later = points.filter((p) => p.at.getTime() > entryAt.getTime());
  const rule = readStoredExitRule(input.definition.exitRule);
  let exit: { triggered: boolean; at: Date | null; side: "take-profit" | "stop-loss" | null } | null = rule
    ? { triggered: false, at: null, side: null }
    : null;
  if (rule && exit) {
    for (const point of later) {
      if (holdings[rule.sell] <= ZERO) break;
      const price = ethPriceAt(pool.tokens, point.sqrtPriceX96);
      const side = thresholdReached(rule.takeProfit, price) ? "take-profit" : thresholdReached(rule.stopLoss, price) ? "stop-loss" : null;
      if (!side) continue;
      const fee = feeAt(points, point.at, input.recordedFeePerGasWei) ?? feePerGas;
      const fees = exitFees(rule.sell, fee, network);
      const amount =
        rule.percentBps >= STEP_PERCENT_MAX_BPS ? holdings[rule.sell] : (holdings[rule.sell] * BigInt(rule.percentBps)) / BPS;
      const result = trade(pool, parts, holdings, { sqrtPriceX96: point.sqrtPriceX96, liquidity: point.liquidity }, startingValue, point.at, {
        number: swaps.length + 1,
        source: "exit",
        sell: rule.sell,
        buy: rule.buy,
        sellAmount: amount,
        swapFeeWei: fees.swap,
        totalFeeWei: fees.total,
      });
      swaps.push(result.swap);
      holdings = result.holdings;
      exit = { triggered: true, at: point.at, side };
      break;
    }
  }

  const last = later.length > 0 ? later[later.length - 1] : entry;
  const networkFeesWei = swaps.reduce((sum, s) => sum + s.networkFeeWei, ZERO);
  const value = netValue(holdings, networkFeesWei, pool.tokens, last.sqrtPriceX96);
  const ended = horizon.getTime() >= window.endsAt.getTime();

  // The simulated value at every price point, the lowest one, and a timeline of one value per step.
  const entryValue = netValue(entryHoldings, entryFeesWei, pool.tokens, entry.sqrtPriceX96);
  const exitAt = exit?.triggered && exit.at ? exit.at.getTime() : null;
  let exitValue: bigint | null = null;
  let lowest = { value: entryValue, at: entryAt };
  const bucketMs = input.timelineBucketMs ?? SIMULATION_TIMELINE_BUCKET_MS;
  const timeline: { at: Date; value: bigint }[] = [{ at: entryAt, value: entryValue }];
  let lastBucket = -1;
  for (const point of later) {
    const afterExit = exitAt !== null && point.at.getTime() >= exitAt;
    const v = afterExit
      ? netValue(holdings, networkFeesWei, pool.tokens, point.sqrtPriceX96)
      : netValue(entryHoldings, entryFeesWei, pool.tokens, point.sqrtPriceX96);
    if (afterExit && exitValue === null) exitValue = v;
    if (v < lowest.value) lowest = { value: v, at: point.at };
    const bucket = Math.floor((point.at.getTime() - entryAt.getTime()) / bucketMs);
    if (bucket === lastBucket) timeline[timeline.length - 1] = { at: point.at, value: v };
    else timeline.push({ at: point.at, value: v });
    lastBucket = bucket;
  }
  if (horizon.getTime() > timeline[timeline.length - 1].at.getTime()) timeline.push({ at: horizon, value });
  const totals = swaps.reduce(
    (sum, s) => ({ poolFee: sum.poolFee + s.cost.poolFee, priceImpact: sum.priceImpact + s.cost.priceImpact, network: sum.network + s.cost.network }),
    { poolFee: ZERO, priceImpact: ZERO, network: ZERO },
  );
  const totalCost = totals.poolFee + totals.priceImpact + totals.network;
  const comparison: SimulationComparison = {
    entryValue,
    exit:
      exitValue !== null && exit?.at
        ? { kind: "exit", at: exit.at, value: exitValue }
        : { kind: ended ? "end" : "now", at: horizon, value },
    lowest,
    drawdownBps: lowest.value < startingValue ? (ceilBps(startingValue - lowest.value, startingValue) ?? 0) : 0,
    costs: { ...totals, total: totalCost, bps: ceilBps(totalCost, startingValue), swaps: swaps.filter((s) => s.status === "filled").length },
    timeline,
  };

  return {
    state: ended ? "ended" : "running",
    entryAt,
    swaps,
    planStopped,
    exit,
    holdings,
    networkFeesWei,
    startingValue,
    value,
    differenceBps: differenceBps(startingValue, value),
    valuedAt: last.at.getTime() > entryAt.getTime() ? last.at : entryAt,
    ethPriceUsdg: ethPriceAt(pool.tokens, last.sqrtPriceX96),
    pointsUsed: 1 + later.length,
    comparison,
  };
}

// ---------------------------------------------------------------------------------------------------------------
// Views (what GET /api/echo/simulation returns)
// ---------------------------------------------------------------------------------------------------------------

export type SimulatedSwapView = {
  number: number;
  source: SimulatedSwap["source"];
  sell: HoldingKey;
  buy: HoldingKey;
  at: string;
  status: SimulatedSwap["status"];
  sold: string;
  received: string;
  poolFee: string;
  /** Pool fee + price impact below the mid price, as a percentage text. */
  shortfallPercent: string;
  networkFeeEth: string;
  violations: string[];
};

export type RealitySimulationView =
  | { state: "waiting"; startsAt: string }
  | { state: "no-data" | "not-evaluated" | "no-venue" | "not-simulated" }
  | { state: "unavailable"; reason: "no-fee" | "unreadable" }
  | {
      state: "running" | "ended";
      entryAt: string;
      swaps: SimulatedSwapView[];
      planStopped: boolean;
      exit: { triggered: boolean; at: string | null; side: "take-profit" | "stop-loss" | null } | null;
      holdings: { asset: HoldingKey; amount: string }[];
      networkFeesEth: string;
      /** USDG, at the pool price (not an oracle). */
      startingValue: string;
      value: string;
      difference: string;
      differenceBps: number | null;
      valuedAt: string;
      ethPrice: string;
      pointsUsed: number;
      comparison: SimulationComparisonView;
    };

/** Amounts in USDG at the pool price (not an oracle); percentages of the starting value in basis points. */
export type SimulationComparisonView = {
  entry: { value: string; bps: number | null };
  exit: { kind: "exit" | "now" | "end"; at: string; value: string; bps: number | null };
  lowest: { value: string; at: string };
  drawdownBps: number;
  costs: { poolFee: string; priceImpact: string; network: string; total: string; bps: number | null; swaps: number };
  /** For the chart: USDG as a plain number (display only). */
  timeline: { at: string; value: number }[];
};

/** Simulated REACTOR units are units of the vault's asset (SIMULATED_VAULT_RATE). */
const units = (asset: HoldingKey, amount: bigint, network: NetworkKey) =>
  formatUnits(amount, getAsset(asset === REACTOR_HOLDING ? SIMULATED_VAULT_RATE.asset : asset, network).decimals);

function percentText(bps: number): string {
  return (bps / 100).toFixed(2);
}

export function toSimulationView(outcome: SimulationOutcome, network: NetworkKey = activeNetworkKey): RealitySimulationView {
  if (outcome.state === "waiting") return { state: "waiting", startsAt: outcome.startsAt.toISOString() };
  if (outcome.state === "no-data") return { state: "no-data" };
  if (outcome.state === "unavailable") return { state: "unavailable", reason: outcome.reason };
  const usdg = (n: bigint) => units(VALUE_ASSET, n, network);
  const diff = outcome.value - outcome.startingValue;
  return {
    state: outcome.state,
    entryAt: outcome.entryAt.toISOString(),
    swaps: outcome.swaps.map((s) => ({
      number: s.number,
      source: s.source,
      sell: s.sell,
      buy: s.buy,
      at: s.at.toISOString(),
      status: s.status,
      sold: units(s.sell, s.sold, network),
      received: units(s.buy, s.received, network),
      poolFee: units(s.sell, s.poolFee, network),
      shortfallPercent: percentText(s.shortfallBps),
      networkFeeEth: formatUnits(s.networkFeeWei, 18),
      violations: s.violations,
    })),
    planStopped: outcome.planStopped,
    exit: outcome.exit
      ? { triggered: outcome.exit.triggered, at: outcome.exit.at?.toISOString() ?? null, side: outcome.exit.side }
      : null,
    holdings: [...ASSET_KEYS, REACTOR_HOLDING]
      .filter((a) => outcome.holdings[a] > ZERO)
      .map((a) => ({ asset: a, amount: units(a, outcome.holdings[a], network) })),
    networkFeesEth: formatUnits(outcome.networkFeesWei, 18),
    startingValue: usdg(outcome.startingValue),
    value: usdg(outcome.value),
    difference: diff < ZERO ? `-${usdg(-diff)}` : usdg(diff),
    differenceBps: outcome.differenceBps,
    valuedAt: outcome.valuedAt.toISOString(),
    ethPrice: usdg(outcome.ethPriceUsdg),
    pointsUsed: outcome.pointsUsed,
    comparison: toComparisonView(outcome.comparison, outcome.startingValue, network),
  };
}

function toComparisonView(c: SimulationComparison, startingValue: bigint, network: NetworkKey): SimulationComparisonView {
  const usdg = (n: bigint) => units(VALUE_ASSET, n, network);
  return {
    entry: { value: usdg(c.entryValue), bps: differenceBps(startingValue, c.entryValue) },
    exit: { kind: c.exit.kind, at: c.exit.at.toISOString(), value: usdg(c.exit.value), bps: differenceBps(startingValue, c.exit.value) },
    lowest: { value: usdg(c.lowest.value), at: c.lowest.at.toISOString() },
    drawdownBps: c.drawdownBps,
    costs: {
      poolFee: usdg(c.costs.poolFee),
      priceImpact: usdg(c.costs.priceImpact),
      network: usdg(c.costs.network),
      total: usdg(c.costs.total),
      bps: c.costs.bps,
      swaps: c.costs.swaps,
    },
    timeline: c.timeline.map((p) => ({ at: p.at.toISOString(), value: Number(usdg(p.value)) })),
  };
}

export type EchoSimulationView = {
  setId: string;
  configurationId: string;
  /** Price points stored for this period so far, and the newest. */
  lastPriceAt: string | null;
  realities: { position: number; kind: string; simulation: RealitySimulationView }[];
  /**
   * The final result stored when the evaluation period ended (checked against its hash on this
   * read), or null while the simulation is computed from the recorded prices on every read.
   */
  stored: StoredResultInfo | null;
};
