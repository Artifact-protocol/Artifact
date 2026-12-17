import type { NetworkKey } from "./networks";

/**
 * THE CHRONOS schedules and conditions. The ONLY place for their formats, limits and texts.
 *
 * - Research 2026-12-13: Robinhood Chain Testnet 46630 has no supported automation infrastructure. Chainlink
 *   Automation and Gelato do not list it; MetaMask's Advanced Permissions (ERC-7715) tables do not list Robinhood
 *   Chain; Phantom documents no permission API. So V1 runs no transaction on its own.
 * - A configuration with THE CHRONOS may hold a schedule (once, or recurring every N hours/days) and up to
 *   MAX_CONDITIONS price conditions (ETH price in USDG from the venue pool's own price, not an oracle).
 * - With a limited permission the Operator approved (expiry date + most runs, revocable at any time), ARTIFACT marks
 *   the configuration "Due" when the schedule and every condition are met, checked while the app is open. The
 *   Operator then reviews it and signs every transaction; THE AEGIS checks each swap (guardedSend / guardedSendBatch).
 * - A permission covers exactly the schedule and conditions it was granted for: changing them needs a new approval.
 *
 * Stored in FinancialConfiguration.definition.chronos, so never rename a key or a kind.
 */

export const SCHEDULE_KINDS = ["ONCE", "RECURRING"] as const;
export type ScheduleKind = (typeof SCHEDULE_KINDS)[number];

export const INTERVAL_UNITS = ["HOURS", "DAYS"] as const;
export type IntervalUnit = (typeof INTERVAL_UNITS)[number];
export const INTERVAL_UNIT_HOURS: Record<IntervalUnit, number> = { HOURS: 1, DAYS: 24 };
export const INTERVAL_UNIT_LABELS: Record<IntervalUnit, string> = { HOURS: "hours", DAYS: "days" };

/** A recurring schedule repeats every 1 hour to 90 days. */
export const INTERVAL_MIN_HOURS = 1;
export const INTERVAL_MAX_HOURS = 90 * 24;

export const CONDITION_METRICS = ["ETH_PRICE_USDG"] as const;
export type ConditionMetric = (typeof CONDITION_METRICS)[number];
export const CONDITION_METRIC_LABELS: Record<ConditionMetric, string> = { ETH_PRICE_USDG: "ETH price in USDG" };

export const CONDITION_OPERATORS = ["ABOVE", "BELOW"] as const;
export type ConditionOperator = (typeof CONDITION_OPERATORS)[number];
export const CONDITION_OPERATOR_LABELS: Record<ConditionOperator, string> = { ABOVE: "at or above", BELOW: "at or below" };

export const MAX_CONDITIONS = 2;
/** Price thresholds are USDG amounts: at most 6 decimals, above 0, at most this much. */
export const PRICE_DECIMALS = 6;
export const PRICE_MAX = "1000000000";

/** Without a schedule, a configuration whose conditions are met is due again at most once per this many hours. */
export const CONDITION_ONLY_COOLDOWN_HOURS = 24;

/** The limited permission the Operator approves. */
export const PERMISSION_DAYS = { min: 1, max: 90, default: 30 } as const;
export const PERMISSION_RUNS = { min: 1, max: 100, default: 10 } as const;

/** How often the app checks schedules and conditions while it is open. */
export const CHRONOS_CHECK_INTERVAL_MS = 60_000;

/**
 * Automation infrastructure that could run actions without the Operator present. None is supported on either
 * network (see the research note above), so ARTIFACT never runs a transaction on its own.
 */
export const AUTOMATION_INFRASTRUCTURE: Record<NetworkKey, { name: string } | null> = { testnet: null, mainnet: null };

/** Texts. They must never promise profit or returns. */
export const CHRONOS_HELP =
  "Set when this Machine should run: a time, a repeating interval, price conditions, or a mix. When everything is met, ARTIFACT marks it Due while the app is open. You still review it and sign every transaction yourself, and THE AEGIS checks each swap.";

/**
 * The status of THE CHRONOS on its artifact card where no automation infrastructure is supported (partial features are
 * labeled Limited). The artifact's function text stays word for word.
 */
export const CHRONOS_LIMITED_LABEL = "Limited · reminders only";

export const CHRONOS_LIMITED_NOTE =
  "On this network THE CHRONOS only marks a Machine Due when its schedule or price conditions are met. Nothing runs on its own: you review and sign every transaction yourself.";

export const NO_AUTOMATION_NOTE =
  "Automatic execution: not available on this network. No supported automation infrastructure exists here yet, so nothing is ever sent without your signature.";

export const PRICE_SOURCE_NOTE = "Prices come from the swap pool's own price (not an oracle) and are checked while ARTIFACT is open.";

export const PERMISSION_HELP =
  "This permission only lets ARTIFACT mark this Machine Due and prepare its review when the schedule and conditions are met. It cannot sign or send anything. It ends on its expiry date or after its last run, and you can revoke it at any time.";

export const PERMISSION_UNDERSTOOD =
  "I understand that every transaction still needs my signature, and that changing the schedule or conditions ends this permission.";
