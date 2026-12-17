import { formatUnits } from "viem";
import { ASSET_KEYS, getAsset, HOLDING_KEYS, REACTOR_HOLDING, type AssetKey, type HoldingKey } from "@/config/assets";
import type { ExecutionKind } from "@/config/monitoring";
import { sharesToAssets, VALUE_ASSET, valueOf, type VaultRate, type VenueTokens } from "@/lib/execution";

/**
 * Configuration performance. Pure: no network, no database, no clock.
 *
 * Every Authorize is a run that starts from the configuration's capital (the copy the server stored with the run's
 * first record, or the configuration's current capital for records made before capital was copied onto them). Per run, the confirmed swaps'
 * actual amounts (from receipts) are applied and the network fees of confirmed and failed transactions are paid in
 * ETH. Runs are added up. Value = USDG at the pool's current mid price (slot0): a pool price, not an oracle.
 * The fees are paid from the wallet's ETH, not from what the runs hold, so holdings leave them out (otherwise a USDG
 * Machine shows a negative ETH amount); the value still subtracts them.
 *
 * THE REACTOR: confirmed deposits and withdrawals move the vault's asset into and out of REACTOR shares. The
 * shares are valued at the vault's current share price (convertToAssets, read from the vault); without it the value
 * is not shown. The position's change = value now + withdrawn − deposited: a past difference, not a forecast.
 */

const ZERO = BigInt(0);
const BPS = BigInt(10_000);

export type AssetUnits = { asset: HoldingKey; units: bigint };

export type PerformanceRecord = {
  id: string;
  configurationId: string;
  configurationName: string | null;
  /** Records of one Authorize share a run id; null = a run of its own. */
  runId: string | null;
  kind: ExecutionKind;
  status: string;
  sold: AssetUnits | null;
  received: AssetUnits | null;
  feeWei: bigint;
  /** The configuration's capital when the server recorded this transaction. */
  capital: AssetUnits | null;
  /** The configuration's capital now: used for runs recorded before capital was copied onto them. */
  currentCapital: AssetUnits | null;
  createdAt: Date;
};

export type Amounts = Record<HoldingKey, bigint>;

/** THE REACTOR position of one Machine, all runs together. */
export type ReactorPosition = {
  /** Vault shares the Machine holds now. */
  shares: bigint;
  /** Vault asset units deposited and withdrawn by confirmed actions. */
  deposited: bigint;
  withdrawn: bigint;
  /** The shares in the vault's asset at its current share price; null without it. */
  valueNow: bigint | null;
  /** valueNow + withdrawn − deposited; null without a share price. */
  change: bigint | null;
};

export type ConfigurationPerformance = {
  configurationId: string;
  configurationName: string | null;
  /** Runs with at least one confirmed or failed transaction. */
  runs: number;
  /** Runs that could not be measured: no capital is known for them. */
  skippedRuns: number;
  /** Transactions still pending or not found: not counted yet. */
  openTransactions: number;
  startingCapital: Amounts;
  /** What the runs hold now per asset: capital ± confirmed swaps. Network fees are kept apart in feesWei. */
  holdings: Amounts;
  feesWei: bigint;
  /** null when no pool price is available (or THE REACTOR's share price, while the Machine holds REACTOR shares). */
  value: { starting: bigint; current: bigint; difference: bigint; differenceBps: number | null } | null;
  /** THE REACTOR position; null when the Machine never used THE REACTOR. */
  reactor: ReactorPosition | null;
};

const zeros = (): Amounts => Object.fromEntries(HOLDING_KEYS.map((a) => [a, ZERO])) as Amounts;

/** Value in USDG units of a signed amount. */
function signedValue(asset: HoldingKey, units: bigint, tokens: VenueTokens, sqrtPriceX96: bigint, vault?: VaultRate | null): bigint {
  if (units < ZERO) return -valueOf(asset, -units, tokens, sqrtPriceX96, vault);
  return valueOf(asset, units, tokens, sqrtPriceX96, vault);
}

export function amountsValue(amounts: Amounts, tokens: VenueTokens, sqrtPriceX96: bigint, vault?: VaultRate | null): bigint {
  return HOLDING_KEYS.reduce((sum, a) => sum + signedValue(a, amounts[a] ?? ZERO, tokens, sqrtPriceX96, vault), ZERO);
}

/** Change in basis points (rounded toward zero); null without a starting value. */
export function differenceBps(starting: bigint, current: bigint): number | null {
  if (starting <= ZERO) return null;
  return Number(((current - starting) * BPS) / starting);
}

const counted = (status: string) => status === "confirmed" || status === "failed";

/** One configuration's performance from all its records. `vault`: THE REACTOR's current share price, if read. */
export function configurationPerformance(
  records: readonly PerformanceRecord[],
  tokens: VenueTokens | null,
  sqrtPriceX96: bigint | null,
  vault: VaultRate | null = null,
): ConfigurationPerformance {
  const first = records[0];
  const result: ConfigurationPerformance = {
    configurationId: first?.configurationId ?? "",
    configurationName: first?.configurationName ?? null,
    runs: 0,
    skippedRuns: 0,
    openTransactions: records.filter((r) => !counted(r.status)).length,
    startingCapital: zeros(),
    holdings: zeros(),
    feesWei: ZERO,
    value: null,
    reactor: null,
  };
  let deposited = ZERO;
  let withdrawn = ZERO;
  let usedReactor = false;

  const runs = new Map<string, PerformanceRecord[]>();
  for (const r of [...records].sort((a, b) => a.createdAt.getTime() - b.createdAt.getTime())) {
    const key = r.runId ?? `record:${r.id}`;
    runs.set(key, [...(runs.get(key) ?? []), r]);
  }

  for (const run of runs.values()) {
    const done = run.filter((r) => counted(r.status));
    if (done.length === 0) continue;
    const capital = run.find((r) => r.capital)?.capital ?? run.find((r) => r.currentCapital)?.currentCapital ?? null;
    if (!capital) {
      result.skippedRuns += 1;
      continue;
    }
    result.runs += 1;
    result.startingCapital[capital.asset] += capital.units;
    result.holdings[capital.asset] += capital.units;
    for (const r of done) {
      result.feesWei += r.feeWei;
      if (r.kind !== "approval" && r.status === "confirmed" && r.sold && r.received) {
        result.holdings[r.sold.asset] -= r.sold.units;
        result.holdings[r.received.asset] += r.received.units;
        if (r.kind === "deposit") deposited += r.sold.units;
        if (r.kind === "withdraw") withdrawn += r.received.units;
      }
      if (r.kind === "deposit" || r.kind === "withdraw") usedReactor = true;
    }
  }

  const shares = result.holdings[REACTOR_HOLDING];
  if (usedReactor) {
    const valueNow = vault ? sharesToAssets(shares > ZERO ? shares : ZERO, vault) : null;
    result.reactor = {
      shares,
      deposited,
      withdrawn,
      valueNow,
      change: valueNow === null ? null : valueNow + withdrawn - deposited,
    };
  }
  const reactorValued = shares <= ZERO || vault !== null;
  if (tokens && sqrtPriceX96 !== null && sqrtPriceX96 > ZERO && result.runs > 0 && reactorValued) {
    const starting = amountsValue(result.startingCapital, tokens, sqrtPriceX96, vault);
    const current = amountsValue(result.holdings, tokens, sqrtPriceX96, vault) - valueOf("ETH", result.feesWei, tokens, sqrtPriceX96);
    result.value = { starting, current, difference: current - starting, differenceBps: differenceBps(starting, current) };
  }
  return result;
}

/** Performance of every configuration that has records, newest activity first. */
export function performanceByConfiguration(
  records: readonly PerformanceRecord[],
  tokens: VenueTokens | null,
  sqrtPriceX96: bigint | null,
  vault: VaultRate | null = null,
): ConfigurationPerformance[] {
  const groups = new Map<string, PerformanceRecord[]>();
  for (const r of records) groups.set(r.configurationId, [...(groups.get(r.configurationId) ?? []), r]);
  const latest = (rs: PerformanceRecord[]) => Math.max(...rs.map((r) => r.createdAt.getTime()));
  return [...groups.values()]
    .sort((a, b) => latest(b) - latest(a))
    .map((rs) => configurationPerformance(rs, tokens, sqrtPriceX96, vault));
}

/** The API's view: decimal strings. */
export type PerformanceView = {
  configurationId: string;
  configurationName: string | null;
  runs: number;
  skippedRuns: number;
  openTransactions: number;
  startingCapital: { asset: AssetKey; amount: string }[];
  holdings: { asset: AssetKey; amount: string }[];
  fees: { asset: AssetKey; amount: string };
  /** In USDG; null without a pool price or a measured run. */
  value: { asset: AssetKey; starting: string; current: string; difference: string; differenceBps: number | null } | null;
  /**
   * THE REACTOR position. `shares` = vault shares in the smallest unit (used by execution); the amounts are in
   * the vault's asset; `value` and `change` are null without the vault's share price.
   */
  reactor: {
    shares: string;
    sharesAmount: string;
    asset: AssetKey;
    deposited: string;
    withdrawn: string;
    value: string | null;
    change: string | null;
  } | null;
};

const fmt = (asset: AssetKey, units: bigint) => formatUnits(units, getAsset(asset).decimals);

/** `reactor`: the vault's asset and share decimals, to show THE REACTOR position. */
export function toPerformanceView(
  p: ConfigurationPerformance,
  reactor: { asset: AssetKey; shareDecimals: number } | null = null,
): PerformanceView {
  const list = (amounts: Amounts) =>
    ASSET_KEYS.filter((a) => amounts[a] !== ZERO).map((asset) => ({ asset, amount: fmt(asset, amounts[asset]) }));
  const position = p.reactor;
  const asset = reactor?.asset ?? VALUE_ASSET;
  return {
    configurationId: p.configurationId,
    configurationName: p.configurationName,
    runs: p.runs,
    skippedRuns: p.skippedRuns,
    openTransactions: p.openTransactions,
    startingCapital: list(p.startingCapital),
    holdings: list(p.holdings),
    fees: { asset: "ETH", amount: fmt("ETH", p.feesWei) },
    value: p.value
      ? {
          asset: VALUE_ASSET,
          starting: fmt(VALUE_ASSET, p.value.starting),
          current: fmt(VALUE_ASSET, p.value.current),
          difference: fmt(VALUE_ASSET, p.value.difference),
          differenceBps: p.value.differenceBps,
        }
      : null,
    reactor: position
      ? {
          shares: (position.shares > ZERO ? position.shares : ZERO).toString(),
          sharesAmount: formatUnits(position.shares > ZERO ? position.shares : ZERO, reactor?.shareDecimals ?? 18),
          asset,
          deposited: fmt(asset, position.deposited),
          withdrawn: fmt(asset, position.withdrawn),
          value: position.valueNow === null ? null : fmt(asset, position.valueNow),
          change: position.change === null ? null : fmt(asset, position.change),
        }
      : null,
  };
}
