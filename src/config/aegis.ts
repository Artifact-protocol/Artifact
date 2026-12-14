/**
 * THE AEGIS risk limits. The ONLY place where their ranges and defaults live.
 *
 * - Hybrid: the limits can be adjusted only when THE AEGIS is in a configuration. Without THE AEGIS,
 *   every transaction is still checked against the defaults below.
 * - Percentages are stored as basis points (1% = 100 bps) so the checks use whole numbers only.
 * - The gas limit is stored in wei (ETH has 18 decimals), entered in ETH.
 * - The wallet balance is always read again right before a transaction is sent; that condition cannot
 *   be switched off.
 *
 * Stored in FinancialConfiguration.definition.riskLimits, so never rename a key.
 */

export const PERCENT_LIMIT_KEYS = [
  "maxDrawdownBps",
  "maxSlippageBps",
  "maxAssetExposureBps",
  "maxPriceDeviationBps",
] as const;

export type PercentLimitKey = (typeof PERCENT_LIMIT_KEYS)[number];

export type PercentLimit = {
  key: PercentLimitKey;
  label: string;
  /** Shown under the input. Must never promise profit or protection from every loss. */
  help: string;
  minBps: number;
  maxBps: number;
  defaultBps: number;
};

export const PERCENT_LIMITS: readonly PercentLimit[] = [
  {
    key: "maxDrawdownBps",
    label: "Risk limit: maximum drawdown",
    help: "A transaction is not sent if, in the worst case it allows, the Machine would be worth this much less than its starting capital.",
    minBps: 100,
    maxBps: 5_000,
    defaultBps: 1_000,
  },
  {
    key: "maxSlippageBps",
    label: "Slippage limit",
    help: "The lowest amount a swap may return, compared with its quote. A swap that allows more slippage is not sent.",
    minBps: 10,
    maxBps: 500,
    defaultBps: 50,
  },
  {
    key: "maxAssetExposureBps",
    label: "Exposure limit per asset",
    help: "A transaction is not sent if it would make one asset more than this share of the Machine's value.",
    minBps: 1_000,
    maxBps: 10_000,
    defaultBps: 6_000,
  },
  {
    key: "maxPriceDeviationBps",
    label: "Price guard",
    help: "A swap is not sent if its quoted price is further than this from the reference price.",
    minBps: 10,
    maxBps: 1_000,
    defaultBps: 200,
  },
];

const WEI_PER_ETH = BigInt(10) ** BigInt(18);

/** Maximum estimated network fee (gas) for one transaction, in wei. */
export const GAS_FEE_LIMIT = {
  label: "Maximum network fee per transaction",
  help: "A transaction is not sent if its estimated network fee (gas) is above this amount.",
  minWei: WEI_PER_ETH / BigInt(100_000), // 0.00001 ETH
  maxWei: WEI_PER_ETH / BigInt(20), // 0.05 ETH
  defaultWei: WEI_PER_ETH / BigInt(1_000), // 0.001 ETH
} as const;

/** Always on, with or without THE AEGIS. */
export const BALANCE_RECHECK_NOTE =
  "Always on: your wallet balance is read again right before sending, and a transaction your balance cannot cover is not sent.";

export function getPercentLimit(key: PercentLimitKey): PercentLimit {
  const limit = PERCENT_LIMITS.find((l) => l.key === key);
  if (!limit) throw new Error(`Unknown risk limit: ${key}`);
  return limit;
}
