import type { NetworkKey } from "./networks";

/**
 * Quantum Echo on-demand simulation: historical backtests and price scenarios.
 * The ONLY place for their numbers and texts.
 *
 * Both run the five Echo realities of a saved Machine with the same model as the 7-day forward simulation (Uniswap V3
 * math, pool fee, price impact, network fees, THE AEGIS checks) and return the result at once. They are never
 * stored or sealed and never "recorded before evaluation": they are labeled "Historical backtest" or
 * "On-demand scenario" and kept apart from the sealed 7-day Echo sets. Nothing here sends a transaction.
 *
 * Runs per hour per access level: `maxOnDemandRunsPerHour` in src/config/access.ts.
 */

/** The backtest periods a user can pick (the last N days up to now). */
export const BACKTEST_RANGE_DAYS = [1, 3, 7] as const;
export type BacktestRangeDays = (typeof BACKTEST_RANGE_DAYS)[number];

/**
 * One historical sample of the venue pool about every this long: the pool's state after the last Swap event at or
 * before a sample block (read from the chain's event history; a pool price, not an oracle).
 */
export const HISTORY_SAMPLE_INTERVAL_MS = 15 * 60_000;
/** Samples older than this are deleted (the longest backtest plus a margin). */
export const HISTORY_KEEP_MS = 8 * 24 * 60 * 60_000;
/** A request reading history stops starting new samples after this long; it continues on the next request. */
export const HISTORY_FILL_TIME_BUDGET_MS = 15_000;
/**
 * Samples read from the chain at the same time (each needs two requests). The public mainnet RPC answers "429 Too
 * Many Requests" at 8 (16 requests at once, checked 2026-12-15) but not at 4 requests at once.
 */
export const HISTORY_FILL_CONCURRENCY = 2;
/** The history reader retries a refused or failed RPC request this many times, waiting this long first (doubling). */
export const HISTORY_RPC_RETRIES = 4;
export const HISTORY_RPC_RETRY_DELAY_MS = 1_000;
/**
 * The Swap events before a sample block are searched backwards in ranges of at most this many blocks (the public
 * RPC refuses more than 10,000 events per query; the mainnet pool has about two swaps per second). A refused range is
 * halved.
 */
export const HISTORY_SEARCH_BLOCKS: Record<NetworkKey, bigint> = { testnet: BigInt(500_000), mainnet: BigInt(2_000) };
/**
 * A sample with no known neighbour state searches at most this many ranges back for a Swap event; forward samples
 * otherwise search only back to the sample before.
 */
export const HISTORY_FIRST_SEARCH_RANGES = 20;

/** The ETH price change a scenario can ask for, in whole percent. */
export const SCENARIO_CHANGE_MIN_PERCENT = -50;
export const SCENARIO_CHANGE_MAX_PERCENT = 100;
/** The scenario lengths a user can pick. */
export const SCENARIO_DURATION_DAYS = [1, 3, 7] as const;
export type ScenarioDurationDays = (typeof SCENARIO_DURATION_DAYS)[number];
/** One scenario price point this often (as the historical samples). */
export const SCENARIO_STEP_MS = HISTORY_SAMPLE_INTERVAL_MS;

/** Texts. They must never promise profit or returns. */
export const ON_DEMAND_TITLE = "On-demand simulation";
export const ON_DEMAND_HELP =
  "Run the five Quantum Echo realities of any saved Machine now, without waiting for a 7-day evaluation: over the venue pool's real prices of the last days (historical backtest) or over an ETH price path you choose (price scenario). The same simulation model as the 7-day Echo is used.";
export const ON_DEMAND_LABELS = { backtest: "Historical backtest", scenario: "On-demand scenario" } as const;
export const ON_DEMAND_NOT_SEALED =
  "Not sealed and not stored: computed when you ask and shown only here. Unlike the 7-day Echo, it is not recorded before its period, so it is never part of a sealed Echo result.";
export const ON_DEMAND_NOT_A_PREDICTION =
  "Past prices and chosen price paths do not predict future outcomes, and a simulation does not guarantee profitable outcomes.";
export const BACKTEST_DATA_NOTE =
  "Historical prices: the venue pool's state after its last Swap event about every 15 minutes, read from the chain (a pool price, not an oracle). Network fees use today's fee per gas.";
export const SCENARIO_DATA_NOTE =
  "Price scenario: the ETH price moves in a straight line from the pool price now to your chosen change, one point every 15 minutes, with the pool's current in-range liquidity. It is a what-if, not a forecast.";
export const BACKTEST_LOADING =
  "Reading the pool's price history from the chain, newest first. This happens once for everyone: about a minute for the last day and a few minutes for 7 days. This page asks again automatically.";
export const BACKTEST_COMPARE_TITLE = "Backtest vs 7-day forward Echo";
export const BACKTEST_COMPARE_HELP =
  "The backtest uses past prices; the 7-day Echo uses prices after it was recorded. Both are simulations with the same model.";
export const BACKTEST_COMPARE_NONE =
  "This Machine has no sealed 7-day Echo to compare with yet. Activate it to record one.";
export const ON_DEMAND_NO_VENUE = "On-demand simulation is not available on this network: there is no supported venue pool.";
export const ON_DEMAND_NO_MACHINE = "Save a Machine in Quantum Forge first.";
export const ON_DEMAND_RUNS_NOTE = "On-demand runs (backtests and scenarios together) are limited per hour by your access level.";
