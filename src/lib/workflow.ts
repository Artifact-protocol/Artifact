import { ASSET_KEYS, isAssetKey, REACTOR_HOLDING, type AssetKey, type HoldingKey } from "@/config/assets";
import {
  DEFAULT_STEP_PERCENT,
  isVaultAction,
  isWorkflowAction,
  MAX_WORKFLOW_STEPS,
  STEP_PERCENT_MAX_BPS,
  STEP_PERCENT_MIN_BPS,
  type WorkflowAction,
} from "@/config/gauntlet";
import type { AllocationTargets } from "@/lib/allocation";
import { formatBps } from "@/lib/risk-limits";

/**
 * THE GAUNTLET structured transaction workflows: an ordered list of swap steps inside one
 * configuration. Each step swaps a share of what the configuration holds of the sold asset at that point.
 */
export type WorkflowStep = {
  action: WorkflowAction;
  /**
   * SWAP: two different supported assets. THE REACTOR's vault steps are stored in one fixed form:
   * DEPOSIT sells the vault's asset (USDG) and buys "REACTOR" (vault shares); WITHDRAW sells "REACTOR" and buys the
   * vault's asset. See vaultStepAssets.
   */
  sell: HoldingKey;
  buy: HoldingKey;
  /** Share of the configuration's holding of `sell` at this step, in basis points (100–10000). */
  percentBps: number;
};

/** A step as a person types it in the Forge ("50", "12.5"). */
export type WorkflowStepInput = { action: WorkflowAction; sell: HoldingKey; buy: HoldingKey; percent: string };

/** The fixed sell/buy of THE REACTOR's vault steps for a vault whose asset is `asset`. */
export function vaultStepAssets(action: "DEPOSIT" | "WITHDRAW", asset: AssetKey): { sell: HoldingKey; buy: HoldingKey } {
  return action === "DEPOSIT" ? { sell: asset, buy: REACTOR_HOLDING } : { sell: REACTOR_HOLDING, buy: asset };
}

/** How the steps are stored in FinancialConfiguration.definition.workflow, in order. */
export type StoredWorkflow = { steps: WorkflowStep[] };

/** The part of a step that is wrong; "steps" is about the list as a whole. */
export type WorkflowField = "action" | "sell" | "buy" | "percent" | "steps";

/** `step` is the 0-based position of the step, or null for a problem with the whole list. */
export type WorkflowError = { step: number | null; field: WorkflowField; error: string };

export type WorkflowCheck = { ok: true; steps: WorkflowStep[] } | { ok: false; errors: WorkflowError[] };

/**
 * What the configuration holds before the Operator's first step: the assets that get a part of the capital
 * (THE PRISM, after its split), or only the capital asset without allocation rules.
 */
export function startingHoldings(capitalAsset: AssetKey, allocation: AllocationTargets | null): AssetKey[] {
  if (!allocation) return [capitalAsset];
  return ASSET_KEYS.filter((asset) => allocation[asset] > 0);
}

/** Reads a step percentage: 1% to 100%, at most 2 decimals. */
export function parseStepPercent(raw: unknown): { ok: true; bps: number } | { ok: false; error: string } {
  const range = `between ${formatBps(STEP_PERCENT_MIN_BPS)}% and ${formatBps(STEP_PERCENT_MAX_BPS)}%`;
  if (typeof raw !== "string" || raw.trim() === "") return { ok: false, error: `Enter a percentage ${range}.` };
  const match = /^(\d{1,3})(?:\.(\d{1,2}))?$/.exec(raw.trim());
  if (!match) return { ok: false, error: `Enter a percentage ${range}, with at most 2 decimals.` };
  const bps = Number(match[1]) * 100 + Number((match[2] ?? "").padEnd(2, "0"));
  if (bps < STEP_PERCENT_MIN_BPS || bps > STEP_PERCENT_MAX_BPS) return { ok: false, error: `The percentage must be ${range}.` };
  return { ok: true, bps };
}

/** Applies one step to the set of held assets: the bought asset is held after it; selling 100% empties the sold one. */
function applyStep(held: Set<HoldingKey>, step: Pick<WorkflowStep, "sell" | "buy" | "percentBps">): void {
  held.add(step.buy);
  if (step.percentBps >= STEP_PERCENT_MAX_BPS) held.delete(step.sell);
}

/**
 * Reads the steps sent by the Forge or the API and checks them, in order. `startingAssets` is what the
 * configuration holds before the first step (see startingHoldings). Every problem is reported:
 * - at most MAX_WORKFLOW_STEPS steps;
 * - a supported action and two different supported assets per step;
 * - a percentage between 1% and 100%;
 * - a step may only sell an asset the configuration holds at that point (from the start or bought earlier).
 * An empty list is valid and means no workflow.
 * `firstStepNumber` is the number shown for the first step in messages: 2 when the locked "Apply PRISM split"
 * step comes first in the Forge (see workflowFirstStepNumber). `step` in each error stays 0-based.
 * `reactorAsset` is the asset of THE REACTOR's vault when the Machine has THE REACTOR and the network has a
 * yield integration; only then are DEPOSIT and WITHDRAW steps allowed. A WITHDRAW step redeems a share of the
 * Machine's REACTOR position (from earlier runs and earlier deposits), so it is allowed from the start; it is refused
 * only after an earlier step withdrew 100%.
 */
export function parseWorkflow(
  raw: unknown,
  startingAssets: readonly HoldingKey[],
  { firstStepNumber = 1, reactorAsset = null }: { firstStepNumber?: number; reactorAsset?: AssetKey | null } = {},
): WorkflowCheck {
  if (!Array.isArray(raw)) {
    return { ok: false, errors: [{ step: null, field: "steps", error: "The workflow must be a list of steps." }] };
  }
  const errors: WorkflowError[] = [];
  if (raw.length > MAX_WORKFLOW_STEPS) {
    errors.push({ step: null, field: "steps", error: `A workflow can have at most ${MAX_WORKFLOW_STEPS} steps.` });
  }
  const held = new Set<HoldingKey>(startingAssets);
  if (reactorAsset) held.add(REACTOR_HOLDING);
  const steps: WorkflowStep[] = [];
  raw.slice(0, MAX_WORKFLOW_STEPS).forEach((value, index) => {
    const n = index + firstStepNumber;
    if (!value || typeof value !== "object" || Array.isArray(value)) {
      errors.push({ step: index, field: "steps", error: `Step ${n} is not a valid step.` });
      return;
    }
    const input = value as Record<string, unknown>;
    if (isVaultAction(input.action)) {
      const vault = parseVaultStep(input, input.action, index, n, held, reactorAsset);
      errors.push(...vault.errors);
      if (vault.step) {
        if (vault.errors.length === 0) steps.push(vault.step);
        applyStep(held, vault.step);
      }
      return;
    }
    const stepErrors: WorkflowError[] = [];
    if (!isWorkflowAction(input.action)) {
      stepErrors.push({ step: index, field: "action", error: `Step ${n}: choose a supported action.` });
    }
    const sellOk = isAssetKey(input.sell);
    const buyOk = isAssetKey(input.buy);
    if (!sellOk) stepErrors.push({ step: index, field: "sell", error: `Step ${n}: choose a supported asset to swap from.` });
    if (!buyOk) stepErrors.push({ step: index, field: "buy", error: `Step ${n}: choose a supported asset to swap into.` });
    if (sellOk && buyOk && input.sell === input.buy) {
      stepErrors.push({ step: index, field: "buy", error: `Step ${n}: swap into a different asset than ${input.sell as string}.` });
    }
    const percent = parseStepPercent(input.percent);
    if (!percent.ok) stepErrors.push({ step: index, field: "percent", error: `Step ${n}: ${percent.error.charAt(0).toLowerCase()}${percent.error.slice(1)}` });
    if (sellOk && !held.has(input.sell as AssetKey)) {
      const sell = input.sell as string;
      stepErrors.push({
        step: index,
        field: "sell",
        error: `Step ${n} swaps ${sell}, but the Machine holds no ${sell} at that point. Swap into ${sell} in an earlier step or give it a share with THE PRISM.`,
      });
    }
    errors.push(...stepErrors);
    if (stepErrors.length === 0 && percent.ok) {
      const step: WorkflowStep = {
        action: input.action as WorkflowAction,
        sell: input.sell as AssetKey,
        buy: input.buy as AssetKey,
        percentBps: percent.bps,
      };
      steps.push(step);
      applyStep(held, step);
    } else if (buyOk && sellOk && input.sell !== input.buy) {
      // Keep following the holdings so later steps are not flagged because of this step's other mistakes.
      applyStep(held, { sell: input.sell as AssetKey, buy: input.buy as AssetKey, percentBps: percent.ok ? percent.bps : 0 });
    }
  });
  return errors.length > 0 ? { ok: false, errors } : { ok: true, steps };
}

/**
 * One THE REACTOR vault step. Its sell/buy are fixed by the action (vaultStepAssets); what the request sends for
 * them is ignored. Returns the step to follow the holdings with (also when only its percentage is wrong).
 */
function parseVaultStep(
  input: Record<string, unknown>,
  action: "DEPOSIT" | "WITHDRAW",
  index: number,
  n: number,
  held: Set<HoldingKey>,
  reactorAsset: AssetKey | null,
): { errors: WorkflowError[]; step: WorkflowStep | null } {
  if (!reactorAsset) {
    return {
      errors: [
        {
          step: index,
          field: "action",
          error: `Step ${n}: deposit and withdraw need THE REACTOR in this Machine and a yield integration on this network.`,
        },
      ],
      step: null,
    };
  }
  const errors: WorkflowError[] = [];
  const { sell, buy } = vaultStepAssets(action, reactorAsset);
  const percent = parseStepPercent(input.percent);
  if (!percent.ok) errors.push({ step: index, field: "percent", error: `Step ${n}: ${percent.error.charAt(0).toLowerCase()}${percent.error.slice(1)}` });
  if (!held.has(sell)) {
    errors.push({
      step: index,
      field: "action",
      error:
        action === "DEPOSIT"
          ? `Step ${n} deposits ${sell}, but the Machine holds no ${sell} at that point. Swap into ${sell} in an earlier step or give it a share with THE PRISM.`
          : `Step ${n} withdraws from THE REACTOR, but an earlier step already withdrew all of the Machine's REACTOR position.`,
    });
  }
  return { errors, step: { action, sell, buy, percentBps: percent.ok ? percent.bps : 0 } };
}

export function toStoredWorkflow(steps: WorkflowStep[]): StoredWorkflow {
  return { steps: steps.map((s) => ({ ...s })) };
}

/** Stored steps, or null when there are none or they are unreadable. Holdings were checked when saved. */
export function readStoredWorkflow(stored: unknown): WorkflowStep[] | null {
  if (!stored || typeof stored !== "object" || Array.isArray(stored)) return null;
  const raw = (stored as Record<string, unknown>).steps;
  if (!Array.isArray(raw) || raw.length === 0 || raw.length > MAX_WORKFLOW_STEPS) return null;
  const steps: WorkflowStep[] = [];
  for (const value of raw) {
    if (!value || typeof value !== "object") return null;
    const s = value as Record<string, unknown>;
    if (!isWorkflowAction(s.action)) return null;
    if (isVaultAction(s.action)) {
      // THE REACTOR vault steps: only their fixed form, for a supported asset.
      const asset = s.action === "DEPOSIT" ? s.sell : s.buy;
      if (!isAssetKey(asset)) return null;
      const fixed = vaultStepAssets(s.action, asset);
      if (s.sell !== fixed.sell || s.buy !== fixed.buy) return null;
    } else if (!isAssetKey(s.sell) || !isAssetKey(s.buy) || s.sell === s.buy) {
      return null;
    }
    const bps = s.percentBps;
    if (typeof bps !== "number" || !Number.isInteger(bps) || bps < STEP_PERCENT_MIN_BPS || bps > STEP_PERCENT_MAX_BPS) {
      return null;
    }
    steps.push({ action: s.action, sell: s.sell as HoldingKey, buy: s.buy as HoldingKey, percentBps: bps });
  }
  return steps;
}

export function workflowToInput(steps: WorkflowStep[]): WorkflowStepInput[] {
  return steps.map((s) => ({ action: s.action, sell: s.sell, buy: s.buy, percent: formatBps(s.percentBps) }));
}

/**
 * A sensible new step to add after `steps`: swap DEFAULT_STEP_PERCENT of the asset held last (the latest bought,
 * or a starting asset) into another supported asset.
 */
export function nextStepInput(startingAssets: readonly HoldingKey[], steps: readonly WorkflowStepInput[]): WorkflowStepInput {
  const last = steps.at(-1);
  const firstAsset = startingAssets.find(isAssetKey) ?? ASSET_KEYS[0];
  const sell = last && isAssetKey(last.buy) ? last.buy : firstAsset;
  const buy = ASSET_KEYS.find((asset) => asset !== sell) ?? sell;
  return { action: "SWAP", sell, buy, percent: DEFAULT_STEP_PERCENT };
}

/** Moves the step at `from` to `to` (both 0-based), returning a new list. Out-of-range moves change nothing. */
export function moveStep<T>(steps: readonly T[], from: number, to: number): T[] {
  if (from < 0 || from >= steps.length || to < 0 || to >= steps.length || from === to) return steps.slice();
  const next = steps.slice();
  const [moved] = next.splice(from, 1);
  next.splice(to, 0, moved);
  return next;
}

/** One line for a step: "Swap 50% of the Machine's USDG into ETH", "Deposit 50% of the Machine's USDG into THE REACTOR". */
export function describeStep(step: Pick<WorkflowStepInput, "action" | "sell" | "buy" | "percent">): string {
  if (step.action === "DEPOSIT") return `Deposit ${step.percent}% of the Machine's ${step.sell} into THE REACTOR`;
  if (step.action === "WITHDRAW") return `Withdraw ${step.percent}% of the Machine's REACTOR position as ${step.buy}`;
  return `Swap ${step.percent}% of the Machine's ${step.sell} into ${step.buy}`;
}

/** The number the Forge shows for the first THE GAUNTLET step: 2 after the locked "Apply PRISM split" step. */
export function workflowFirstStepNumber(hasAllocationRules: boolean): number {
  return hasAllocationRules ? 2 : 1;
}
