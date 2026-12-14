import { ASSET_KEYS, isAssetKey, type AssetKey } from "@/config/assets";
import { ALLOCATION_TOTAL_BPS, evenTargetsBps } from "@/config/prism";
import { formatBps } from "@/lib/risk-limits";

/**
 * THE PRISM capital allocation rules: one target per supported asset, in basis points,
 * adding up to exactly 100%.
 */
export type AllocationTargets = Record<AssetKey, number>;

/** How the rules are stored in FinancialConfiguration.definition.allocation. */
export type StoredAllocation = { targetsBps: AllocationTargets };

/** The rules as a person types them: one percentage per asset ("60", "40.5"). */
export type AllocationInput = Record<AssetKey, string>;

/** An asset whose target is wrong, or "total" when the targets do not add up to 100%. */
export type AllocationField = AssetKey | "total";

export type AllocationError = { field: AllocationField; error: string };

export type AllocationCheck = { ok: true; targets: AllocationTargets } | { ok: false; errors: AllocationError[] };

export function allocationToInput(targets: AllocationTargets): AllocationInput {
  return Object.fromEntries(ASSET_KEYS.map((key) => [key, formatBps(targets[key])])) as AllocationInput;
}

/** The starting point in the Forge when allocation rules are turned on (an even split). */
export const DEFAULT_ALLOCATION_INPUT: AllocationInput = allocationToInput(evenTargetsBps());

/** Reads one target percentage with at most 2 decimals, between 0% and 100%. */
export function parseTarget(raw: unknown, asset: AssetKey): { ok: true; bps: number } | { ok: false; error: string } {
  if (typeof raw !== "string" || raw.trim() === "") return { ok: false, error: `Enter a target for ${asset} (0 is allowed).` };
  const match = /^(\d{1,3})(?:\.(\d{1,2}))?$/.exec(raw.trim());
  if (!match) return { ok: false, error: `${asset} target: enter a percentage between 0% and 100%, with at most 2 decimals.` };
  const bps = Number(match[1]) * 100 + Number((match[2] ?? "").padEnd(2, "0"));
  if (bps > ALLOCATION_TOTAL_BPS) return { ok: false, error: `${asset} target must be between 0% and 100%.` };
  return { ok: true, bps };
}

/**
 * Reads allocation rules sent by the Forge or the API and checks them:
 * every supported asset needs a target, the targets must add up to exactly 100%, and no target may be above
 * `maxExposureBps`, the exposure limit per asset that applies to the configuration (THE AEGIS).
 * Every problem is reported.
 */
export function parseAllocation(raw: unknown, maxExposureBps: number): AllocationCheck {
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) {
    return { ok: false, errors: [{ field: "total", error: "Allocation rules must give a target for each asset." }] };
  }
  const input = raw as Record<string, unknown>;
  const errors: AllocationError[] = [];
  for (const key of Object.keys(input)) {
    if (!isAssetKey(key)) errors.push({ field: "total", error: `${key.slice(0, 20)} is not a supported asset.` });
  }
  const targets = {} as AllocationTargets;
  for (const asset of ASSET_KEYS) {
    const parsed = parseTarget(input[asset], asset);
    if (!parsed.ok) {
      errors.push({ field: asset, error: parsed.error });
      continue;
    }
    targets[asset] = parsed.bps;
    if (parsed.bps > maxExposureBps) {
      errors.push({
        field: asset,
        error: `${asset} target of ${formatBps(parsed.bps)}% is above the exposure limit per asset of ${formatBps(maxExposureBps)}% (THE AEGIS).`,
      });
    }
  }
  // The total is only checked when every target could be read.
  if (ASSET_KEYS.every((asset) => targets[asset] !== undefined)) {
    const total = totalBps(targets);
    if (total !== ALLOCATION_TOTAL_BPS) {
      errors.push({ field: "total", error: `The targets add up to ${formatBps(total)}%. They must add up to exactly 100%.` });
    }
  }
  return errors.length > 0 ? { ok: false, errors } : { ok: true, targets };
}

export function totalBps(targets: Partial<AllocationTargets>): number {
  return ASSET_KEYS.reduce((sum, asset) => sum + (targets[asset] ?? 0), 0);
}

export function toStoredAllocation(targets: AllocationTargets): StoredAllocation {
  return { targetsBps: { ...targets } };
}

/** Stored rules, or null when missing, unreadable, out of range or not adding up to 100%. */
export function readStoredAllocation(stored: unknown): AllocationTargets | null {
  if (!stored || typeof stored !== "object" || Array.isArray(stored)) return null;
  const raw = (stored as Record<string, unknown>).targetsBps;
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) return null;
  const targets = {} as AllocationTargets;
  for (const asset of ASSET_KEYS) {
    const bps = (raw as Record<string, unknown>)[asset];
    if (typeof bps !== "number" || !Number.isInteger(bps) || bps < 0 || bps > ALLOCATION_TOTAL_BPS) return null;
    targets[asset] = bps;
  }
  return totalBps(targets) === ALLOCATION_TOTAL_BPS ? targets : null;
}

/** One asset's part of the capital, in the capital asset's smallest units. */
export type CapitalShare = {
  asset: AssetKey;
  targetBps: number;
  /** Part of the capital, in units of the capital asset. */
  units: bigint;
  /** true when this part must be swapped from the capital asset into `asset` at execution. */
  swap: boolean;
};

/**
 * Splits `capitalUnits` of `capitalAsset` by the targets. Each part is rounded down; the few units left over by
 * rounding go to the capital asset's part (or, when its target is 0%, to the first part), so the parts always
 * add up to the capital exactly.
 * Assets with a 0% target are left out. The value of a swapped part in the other asset is only known at
 * execution, from a quote.
 */
export function splitCapital(capitalUnits: bigint, capitalAsset: AssetKey, targets: AllocationTargets): CapitalShare[] {
  const total = BigInt(ALLOCATION_TOTAL_BPS);
  const shares: CapitalShare[] = ASSET_KEYS.map((asset) => ({
    asset,
    targetBps: targets[asset],
    units: (capitalUnits * BigInt(targets[asset])) / total,
    swap: asset !== capitalAsset,
  }));
  const leftover = capitalUnits - shares.reduce((sum, s) => sum + s.units, BigInt(0));
  const kept = shares.filter((s) => s.targetBps > 0);
  const receiver = kept.find((s) => s.asset === capitalAsset) ?? kept[0];
  if (receiver) receiver.units += leftover;
  return kept;
}
