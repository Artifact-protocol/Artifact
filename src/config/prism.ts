import { ASSET_KEYS, type AssetKey } from "./assets";

/**
 * THE PRISM capital allocation rules. The ONLY place for their format and limits.
 *
 * - A rule is one target percentage per supported asset (src/config/assets.ts). 0% is allowed (the asset
 *   gets nothing); the targets must add up to exactly 100%.
 * - Rules can be set for any configuration, with or without THE PRISM in it. Without rules, all capital
 *   stays in the capital asset.
 * - No target may be above the exposure limit per asset that applies to the configuration (THE AEGIS,
 *   the Operator's limit with THE AEGIS, otherwise the default 60%). Such rules are refused
 *   when saving, so a split that the guard would block is caught before execution.
 * - Percentages are stored as basis points (1% = 100 bps), at most 2 decimals.
 *
 * Stored in FinancialConfiguration.definition.allocation, so never rename a key.
 */

/** 100% in basis points: the targets must add up to exactly this. */
export const ALLOCATION_TOTAL_BPS = 10_000;

/** Short text shown in the Forge. Must never promise profit or returns. */
export const ALLOCATION_HELP =
  "Set what share of this Machine's capital goes to each supported asset. The targets must add up to 100%. The part for another asset is swapped into it when the Machine is executed, after you sign.";

export const NO_ALLOCATION_NOTE = "No allocation rules: all capital stays in the capital asset.";

/** The starting point when an Operator turns allocation rules on: an even split across the supported assets. */
export function evenTargetsBps(assets: readonly AssetKey[] = ASSET_KEYS): Record<AssetKey, number> {
  const base = Math.floor(ALLOCATION_TOTAL_BPS / assets.length);
  const targets = Object.fromEntries(ASSET_KEYS.map((key) => [key, 0])) as Record<AssetKey, number>;
  assets.forEach((key, i) => {
    targets[key] = base + (i === 0 ? ALLOCATION_TOTAL_BPS - base * assets.length : 0);
  });
  return targets;
}
