import { ASSET_KEYS, getAsset, type AssetKey } from "@/config/assets";
import { STEP_PERCENT_MAX_BPS, type WorkflowAction } from "@/config/gauntlet";
import { ALLOCATION_TOTAL_BPS } from "@/config/prism";
import { APPROVAL_GAS_UNITS, FEE_DISPLAY_DECIMALS, SWAP_GAS_UNITS } from "@/config/review";
import { parseAllocation, splitCapital, type AllocationTargets } from "@/lib/allocation";
import { parseAmount, type ConfigurationView } from "@/lib/configuration";
import { parseRiskLimits, type RiskLimits, type RiskLimitsView } from "@/lib/risk-limits";
import { parseWorkflow, startingHoldings, type WorkflowStep } from "@/lib/workflow";

/**
 * Workflow review before authorization: the ordered list of transactions a saved configuration
 * would ask the Operator to sign, with amounts, an estimated network fee and THE AEGIS limits. Pure: no network,
 * no wallet, no clock. Nothing here is stored or sent.
 */

/** What the review needs, already checked. Amounts in each asset's smallest units. */
export type ReviewInput = {
  capital: { asset: AssetKey; units: bigint };
  /** THE PRISM targets, or null when all capital stays in the capital asset. */
  allocation: AllocationTargets | null;
  /** THE GAUNTLET steps in order (may be empty). */
  steps: WorkflowStep[];
  limits: RiskLimits;
  limitsSource: RiskLimitsView["source"];
};

/**
 * How much a step sells.
 * - exact: known from the capital alone.
 * - share: a percentage of what the configuration holds of the asset at that point, which includes what the listed
 *   earlier steps (1-based) receive; that is only known from their quotes at execution.
 */
export type SellAmount =
  | { kind: "exact"; units: bigint }
  | { kind: "share"; percentBps: number; receivedInSteps: number[]; knownUnits: bigint };

export type PlannedTransaction = {
  kind: "approval" | "swap";
  gasUnits: bigint;
  /** Estimated fee in wei, or null when the fee per gas could not be read. */
  feeWei: bigint | null;
  /** true when the estimate is above THE AEGIS network fee limit per transaction. */
  overFeeLimit: boolean;
};

export type PlannedStep = {
  /** 1-based position in the whole plan. */
  number: number;
  /** "prism": a swap from THE PRISM split; "gauntlet": one of the Operator's workflow steps. */
  source: "prism" | "gauntlet";
  action: WorkflowAction;
  sell: AssetKey;
  buy: AssetKey;
  /** The step's own percentage (THE PRISM: the target share of the capital). */
  percentBps: number;
  sellAmount: SellAmount;
  /** The amount received is never known before the quote at execution. */
  received: "quote";
  transactions: PlannedTransaction[];
};

export type ReviewPlan = {
  capital: ReviewInput["capital"];
  steps: PlannedStep[];
  limits: RiskLimits;
  limitsSource: RiskLimitsView["source"];
  fees: {
    /** Fee per gas used for the estimate (wei), or null when it could not be read. */
    feePerGasWei: bigint | null;
    transactionCount: number;
    /** Sum of every transaction's estimated fee, or null when the fee per gas is unknown. */
    totalWei: bigint | null;
    /** Transactions whose estimate is above THE AEGIS limit per transaction. */
    overLimitCount: number;
  };
};

export type ReviewInputCheck = { ok: true; input: ReviewInput } | { ok: false; error: string };

const BPS = BigInt(ALLOCATION_TOTAL_BPS);

/**
 * Reads a saved configuration (as the API returns it) into review input. The server checked everything when it was
 * saved, so a failure here means the stored configuration is incomplete or damaged; it is not reviewed then.
 */
export function reviewInputFromView(view: ConfigurationView): ReviewInputCheck {
  if (!view.capital) return { ok: false, error: "This Machine has no capital set. Edit it in Quantum Forge first." };
  const asset = getAsset(view.capital.asset);
  const amount = parseAmount(view.capital.amount, asset.decimals, asset.symbol);
  if (!amount.ok) return { ok: false, error: "This Machine's capital cannot be read. Edit it in Quantum Forge first." };

  const limitCheck = parseRiskLimits(view.riskLimits.values);
  if (!limitCheck.ok) return { ok: false, error: "This Machine's risk limits cannot be read. Edit it in Quantum Forge first." };

  let allocation: AllocationTargets | null = null;
  if (view.allocation) {
    // The exposure limit was checked on save; here only the format and the 100% total matter.
    const parsed = parseAllocation(view.allocation, ALLOCATION_TOTAL_BPS);
    if (!parsed.ok) return { ok: false, error: "This Machine's allocation rules cannot be read. Edit it in Quantum Forge first." };
    allocation = parsed.targets;
  }

  const workflow = parseWorkflow(view.workflow ?? [], startingHoldings(view.capital.asset, allocation));
  if (!workflow.ok) return { ok: false, error: "This Machine's workflow cannot be read. Edit it in Quantum Forge first." };

  return {
    ok: true,
    input: {
      capital: { asset: view.capital.asset, units: amount.units },
      allocation,
      steps: workflow.steps,
      limits: limitCheck.limits,
      limitsSource: view.riskLimits.source,
    },
  };
}

/** What the configuration holds of one asset while the plan is followed. */
type Holding = { knownUnits: bigint; receivedInSteps: number[] };

function transactionsFor(sell: AssetKey, feePerGasWei: bigint | null, limits: RiskLimits): PlannedTransaction[] {
  const kinds: PlannedTransaction["kind"][] = getAsset(sell).kind === "erc20" ? ["approval", "swap"] : ["swap"];
  return kinds.map((kind) => {
    const gasUnits = kind === "approval" ? APPROVAL_GAS_UNITS : SWAP_GAS_UNITS;
    const feeWei = feePerGasWei === null ? null : gasUnits * feePerGasWei;
    return { kind, gasUnits, feeWei, overFeeLimit: feeWei !== null && feeWei > limits.maxGasFeeWei };
  });
}

/**
 * Builds the ordered plan: THE PRISM split swaps (from the capital asset, exact amounts) first, then THE GAUNTLET
 * steps. A step's sold amount is exact while the sold asset has only come from the capital; once an earlier step has
 * bought that asset, the amount depends on that step's quote and is shown as a share.
 * `feePerGasWei` is the live fee per gas (null when it could not be read).
 */
export function buildReviewPlan(input: ReviewInput, feePerGasWei: bigint | null): ReviewPlan {
  const holdings = Object.fromEntries(
    ASSET_KEYS.map((asset) => [asset, { knownUnits: BigInt(0), receivedInSteps: [] } as Holding]),
  ) as Record<AssetKey, Holding>;
  const steps: PlannedStep[] = [];

  const shares = input.allocation
    ? splitCapital(input.capital.units, input.capital.asset, input.allocation)
    : [{ asset: input.capital.asset, targetBps: ALLOCATION_TOTAL_BPS, units: input.capital.units, swap: false }];
  for (const share of shares) {
    if (!share.swap) {
      holdings[share.asset].knownUnits += share.units;
      continue;
    }
    const number = steps.length + 1;
    steps.push({
      number,
      source: "prism",
      action: "SWAP",
      sell: input.capital.asset,
      buy: share.asset,
      percentBps: share.targetBps,
      sellAmount: { kind: "exact", units: share.units },
      received: "quote",
      transactions: transactionsFor(input.capital.asset, feePerGasWei, input.limits),
    });
    holdings[share.asset].receivedInSteps.push(number);
  }

  for (const step of input.steps) {
    const number = steps.length + 1;
    const from = holdings[step.sell];
    const percent = BigInt(step.percentBps);
    const soldKnown = (from.knownUnits * percent) / BPS;
    const sellAmount: SellAmount =
      from.receivedInSteps.length === 0
        ? { kind: "exact", units: soldKnown }
        : { kind: "share", percentBps: step.percentBps, receivedInSteps: [...from.receivedInSteps], knownUnits: from.knownUnits };
    steps.push({
      number,
      source: "gauntlet",
      action: step.action,
      sell: step.sell,
      buy: step.buy,
      percentBps: step.percentBps,
      sellAmount,
      received: "quote",
      transactions: transactionsFor(step.sell, feePerGasWei, input.limits),
    });
    if (step.percentBps >= STEP_PERCENT_MAX_BPS) {
      holdings[step.sell] = { knownUnits: BigInt(0), receivedInSteps: [] };
    } else {
      from.knownUnits -= soldKnown;
    }
    holdings[step.buy].receivedInSteps.push(number);
  }

  const transactions = steps.flatMap((s) => s.transactions);
  return {
    capital: input.capital,
    steps,
    limits: input.limits,
    limitsSource: input.limitsSource,
    fees: {
      feePerGasWei,
      transactionCount: transactions.length,
      totalWei: feePerGasWei === null ? null : transactions.reduce((sum, t) => sum + (t.feeWei ?? BigInt(0)), BigInt(0)),
      overLimitCount: transactions.filter((t) => t.overFeeLimit).length,
    },
  };
}

/** The fee of one step's transactions, or null when unknown. */
export function stepFeeWei(step: PlannedStep): bigint | null {
  if (step.transactions.some((t) => t.feeWei === null)) return null;
  return step.transactions.reduce((sum, t) => sum + (t.feeWei as bigint), BigInt(0));
}

/**
 * An ETH amount in wei for display, rounded UP to FEE_DISPLAY_DECIMALS so a fee never looks smaller than it is:
 * 1234567890123 wei → "0.00000124". 0 → "0".
 */
export function formatFeeEth(wei: bigint): string {
  if (wei <= BigInt(0)) return "0";
  const step = BigInt(10) ** BigInt(18 - FEE_DISPLAY_DECIMALS);
  const rounded = ((wei + step - BigInt(1)) / step) * step;
  const whole = rounded / BigInt(10) ** BigInt(18);
  const fraction = (rounded % BigInt(10) ** BigInt(18)).toString().padStart(18, "0").slice(0, FEE_DISPLAY_DECIMALS).replace(/0+$/, "");
  return fraction ? `${whole}.${fraction}` : whole.toString();
}

/** "Step 1", "steps 1 and 3", "steps 1, 2 and 4". */
export function stepList(numbers: readonly number[]): string {
  if (numbers.length === 1) return `step ${numbers[0]}`;
  return `steps ${numbers.slice(0, -1).join(", ")} and ${numbers.at(-1)}`;
}
