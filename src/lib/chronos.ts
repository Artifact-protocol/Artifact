import { formatUnits, parseUnits } from "viem";
import {
  CONDITION_METRICS,
  CONDITION_ONLY_COOLDOWN_HOURS,
  CONDITION_OPERATORS,
  INTERVAL_MAX_HOURS,
  INTERVAL_MIN_HOURS,
  INTERVAL_UNIT_HOURS,
  INTERVAL_UNITS,
  MAX_CONDITIONS,
  PERMISSION_DAYS,
  PERMISSION_RUNS,
  PRICE_DECIMALS,
  PRICE_MAX,
  type ConditionMetric,
  type ConditionOperator,
  type IntervalUnit,
} from "@/config/chronos";

/** THE CHRONOS: pure logic for schedules, conditions and the limited permission. */

const HOUR_MS = 3_600_000;
const DAY_MS = 24 * HOUR_MS;

export type Schedule =
  | { kind: "ONCE"; atMs: number }
  | { kind: "RECURRING"; startMs: number; intervalHours: number };

export type Condition = { metric: ConditionMetric; operator: ConditionOperator; thresholdUnits: bigint };

export type ChronosSettings = { schedule: Schedule | null; conditions: Condition[] };

/** As the Forge sends it and the API returns it. Times are ISO strings (UTC); prices are USDG decimals. */
export type ScheduleInput =
  | { kind: "ONCE"; at: string }
  | { kind: "RECURRING"; start: string; every: string; unit: IntervalUnit };
export type ConditionInput = { metric: ConditionMetric; operator: ConditionOperator; price: string };
export type ChronosInput = { schedule: ScheduleInput | null; conditions: ConditionInput[] };

/** How it is stored in FinancialConfiguration.definition.chronos. */
export type StoredChronos = {
  schedule: { kind: "ONCE"; at: string } | { kind: "RECURRING"; start: string; intervalHours: number } | null;
  conditions: { metric: ConditionMetric; operator: ConditionOperator; thresholdUnits: string }[];
};

export type ChronosField = "schedule" | "at" | "start" | "every" | "unit" | "conditions" | "operator" | "price";
/** `condition` is the 0-based condition index, or null for the schedule or the whole setting. */
export type ChronosError = { condition: number | null; field: ChronosField; error: string };

const isOneOf = <T extends string>(list: readonly T[], value: unknown): value is T =>
  typeof value === "string" && (list as readonly string[]).includes(value);

/** Reads an ISO time ("2026-12-14T09:00:00.000Z"); null when it is not one. */
export function parseTime(raw: unknown): number | null {
  if (typeof raw !== "string" || raw.length > 40 || !/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}/.test(raw)) return null;
  const ms = Date.parse(raw);
  return Number.isFinite(ms) ? ms : null;
}

function parseSchedule(raw: unknown, errors: ChronosError[]): Schedule | null {
  if (raw === undefined || raw === null) return null;
  const s = (typeof raw === "object" && !Array.isArray(raw) ? raw : {}) as Record<string, unknown>;
  if (s.kind === "ONCE") {
    const atMs = parseTime(s.at);
    if (atMs === null) {
      errors.push({ condition: null, field: "at", error: "Choose the date and time to run." });
      return null;
    }
    return { kind: "ONCE", atMs };
  }
  if (s.kind === "RECURRING") {
    const startMs = parseTime(s.start);
    if (startMs === null) errors.push({ condition: null, field: "start", error: "Choose when the schedule starts." });
    if (!isOneOf(INTERVAL_UNITS, s.unit)) {
      errors.push({ condition: null, field: "unit", error: "Choose hours or days." });
      return null;
    }
    const every = typeof s.every === "string" ? s.every.trim() : "";
    const n = /^\d{1,4}$/.test(every) ? Number(every) : NaN;
    const hours = n * INTERVAL_UNIT_HOURS[s.unit];
    if (!Number.isInteger(hours) || hours < INTERVAL_MIN_HOURS || hours > INTERVAL_MAX_HOURS) {
      errors.push({ condition: null, field: "every", error: "Repeat every 1 hour up to 90 days (a whole number)." });
      return null;
    }
    return startMs === null ? null : { kind: "RECURRING", startMs, intervalHours: hours };
  }
  errors.push({ condition: null, field: "schedule", error: "Choose a one-time or a repeating schedule." });
  return null;
}

function parseCondition(raw: unknown, index: number, errors: ChronosError[]): Condition | null {
  const c = (raw && typeof raw === "object" && !Array.isArray(raw) ? raw : {}) as Record<string, unknown>;
  let ok = true;
  if (!isOneOf(CONDITION_METRICS, c.metric)) {
    errors.push({ condition: index, field: "conditions", error: `Condition ${index + 1}: choose what to watch.` });
    ok = false;
  }
  if (!isOneOf(CONDITION_OPERATORS, c.operator)) {
    errors.push({ condition: index, field: "operator", error: `Condition ${index + 1}: choose at or above, or at or below.` });
    ok = false;
  }
  const price = typeof c.price === "string" ? c.price.trim() : "";
  const re = new RegExp(`^\\d{1,10}(\\.\\d{1,${PRICE_DECIMALS}})?$`);
  const units = re.test(price) ? parseUnits(price, PRICE_DECIMALS) : null;
  if (units === null || units <= BigInt(0) || units > parseUnits(PRICE_MAX, PRICE_DECIMALS)) {
    errors.push({
      condition: index,
      field: "price",
      error: `Condition ${index + 1}: enter a price above 0 in USDG, with at most ${PRICE_DECIMALS} decimals.`,
    });
    ok = false;
  }
  return ok && units !== null
    ? { metric: c.metric as ConditionMetric, operator: c.operator as ConditionOperator, thresholdUnits: units }
    : null;
}

export type ChronosCheck = { ok: true; settings: ChronosSettings } | { ok: false; errors: ChronosError[] };

/** Reads the schedule and conditions sent by the Forge or the API. At least one of the two is needed. */
export function parseChronos(raw: unknown): ChronosCheck {
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) {
    return { ok: false, errors: [{ condition: null, field: "schedule", error: "Add a schedule or a condition." }] };
  }
  const input = raw as Record<string, unknown>;
  const errors: ChronosError[] = [];
  const schedule = parseSchedule(input.schedule, errors);
  const rawConditions = input.conditions === undefined || input.conditions === null ? [] : input.conditions;
  const conditions: Condition[] = [];
  if (!Array.isArray(rawConditions)) {
    errors.push({ condition: null, field: "conditions", error: "Conditions must be a list." });
  } else if (rawConditions.length > MAX_CONDITIONS) {
    errors.push({ condition: null, field: "conditions", error: `Use at most ${MAX_CONDITIONS} conditions.` });
  } else {
    rawConditions.forEach((c, i) => {
      const parsed = parseCondition(c, i, errors);
      if (parsed) conditions.push(parsed);
    });
  }
  if (errors.length === 0 && schedule === null && conditions.length === 0) {
    errors.push({ condition: null, field: "schedule", error: "Add a schedule or a condition." });
  }
  return errors.length > 0 ? { ok: false, errors } : { ok: true, settings: { schedule, conditions } };
}

export function toStoredChronos(settings: ChronosSettings): StoredChronos {
  const s = settings.schedule;
  return {
    schedule:
      s === null
        ? null
        : s.kind === "ONCE"
          ? { kind: "ONCE", at: new Date(s.atMs).toISOString() }
          : { kind: "RECURRING", start: new Date(s.startMs).toISOString(), intervalHours: s.intervalHours },
    conditions: settings.conditions.map((c) => ({ ...c, thresholdUnits: c.thresholdUnits.toString() })),
  };
}

/** Stored settings, or null when missing or unreadable. */
export function readStoredChronos(stored: unknown): ChronosSettings | null {
  if (!stored || typeof stored !== "object" || Array.isArray(stored)) return null;
  const s = stored as { schedule?: unknown; conditions?: unknown };
  let schedule: Schedule | null = null;
  if (s.schedule !== null && s.schedule !== undefined) {
    const raw = s.schedule as Record<string, unknown>;
    if (raw.kind === "ONCE") {
      const atMs = parseTime(raw.at);
      if (atMs === null) return null;
      schedule = { kind: "ONCE", atMs };
    } else if (raw.kind === "RECURRING") {
      const startMs = parseTime(raw.start);
      const h = raw.intervalHours;
      if (startMs === null || typeof h !== "number" || !Number.isInteger(h) || h < INTERVAL_MIN_HOURS || h > INTERVAL_MAX_HOURS) {
        return null;
      }
      schedule = { kind: "RECURRING", startMs, intervalHours: h };
    } else return null;
  }
  if (!Array.isArray(s.conditions) || s.conditions.length > MAX_CONDITIONS) return null;
  const conditions: Condition[] = [];
  for (const c of s.conditions as Record<string, unknown>[]) {
    if (!c || !isOneOf(CONDITION_METRICS, c.metric) || !isOneOf(CONDITION_OPERATORS, c.operator)) return null;
    if (typeof c.thresholdUnits !== "string" || !/^\d{1,30}$/.test(c.thresholdUnits) || BigInt(c.thresholdUnits) <= BigInt(0)) return null;
    conditions.push({ metric: c.metric, operator: c.operator, thresholdUnits: BigInt(c.thresholdUnits) });
  }
  if (schedule === null && conditions.length === 0) return null;
  return { schedule, conditions };
}

/** The settings as the Forge edits them. A recurring interval is shown in days when it is whole days. */
export function chronosToInput(settings: ChronosSettings): ChronosInput {
  const s = settings.schedule;
  let schedule: ScheduleInput | null = null;
  if (s?.kind === "ONCE") schedule = { kind: "ONCE", at: new Date(s.atMs).toISOString() };
  else if (s?.kind === "RECURRING") {
    const days = s.intervalHours % 24 === 0;
    schedule = {
      kind: "RECURRING",
      start: new Date(s.startMs).toISOString(),
      every: String(days ? s.intervalHours / 24 : s.intervalHours),
      unit: days ? "DAYS" : "HOURS",
    };
  }
  return {
    schedule,
    conditions: settings.conditions.map((c) => ({
      metric: c.metric,
      operator: c.operator,
      price: formatUnits(c.thresholdUnits, PRICE_DECIMALS),
    })),
  };
}

/** A stable text of the settings: a permission covers exactly the settings it was granted for. */
export function settingsKey(settings: ChronosSettings): string {
  return JSON.stringify(toStoredChronos(settings));
}

/**
 * The schedule occurrence that is due now, or null: the latest occurrence at or before `nowMs` that comes after
 * `lastHandledMs` (missed occurrences collapse into one; nothing piles up).
 */
export function dueOccurrence(schedule: Schedule, nowMs: number, lastHandledMs: number | null): number | null {
  const after = lastHandledMs ?? -Infinity;
  if (schedule.kind === "ONCE") return schedule.atMs <= nowMs && schedule.atMs > after ? schedule.atMs : null;
  if (nowMs < schedule.startMs) return null;
  const step = schedule.intervalHours * HOUR_MS;
  const latest = schedule.startMs + Math.floor((nowMs - schedule.startMs) / step) * step;
  return latest > after ? latest : null;
}

/** The next occurrence after `nowMs`, or null when a one-time schedule has passed. */
export function nextOccurrence(schedule: Schedule, nowMs: number): number | null {
  if (schedule.kind === "ONCE") return schedule.atMs > nowMs ? schedule.atMs : null;
  if (nowMs < schedule.startMs) return schedule.startMs;
  const step = schedule.intervalHours * HOUR_MS;
  return schedule.startMs + (Math.floor((nowMs - schedule.startMs) / step) + 1) * step;
}

/** Whether the time part is met: a due occurrence, or (conditions only) the cooldown has passed. */
export function timeReady(settings: ChronosSettings, nowMs: number, lastHandledMs: number | null): boolean {
  if (settings.schedule) return dueOccurrence(settings.schedule, nowMs, lastHandledMs) !== null;
  return lastHandledMs === null || nowMs - lastHandledMs >= CONDITION_ONLY_COOLDOWN_HOURS * HOUR_MS;
}

/** A condition against the current ETH price in USDG units (null = price unknown, so not met). */
export function conditionMet(condition: Condition, priceUnits: bigint | null): boolean | null {
  if (priceUnits === null) return null;
  return condition.operator === "ABOVE" ? priceUnits >= condition.thresholdUnits : priceUnits <= condition.thresholdUnits;
}

/** The limited permission as stored. */
export type ChronosPermission = {
  settingsKey: string;
  grantedAt: Date;
  expiresAt: Date;
  maxRuns: number;
  runsUsed: number;
  revokedAt: Date | null;
  lastHandledAt: Date | null;
};

export type PermissionStatus = "none" | "active" | "revoked" | "expired" | "used-up" | "outdated";

export function permissionStatus(p: ChronosPermission | null, currentKey: string, now: Date): PermissionStatus {
  if (!p) return "none";
  if (p.revokedAt) return "revoked";
  if (p.settingsKey !== currentKey) return "outdated";
  if (now.getTime() >= p.expiresAt.getTime()) return "expired";
  if (p.runsUsed >= p.maxRuns) return "used-up";
  return "active";
}

export type GrantInput = { expiresInDays: string; maxRuns: string; understood: boolean };
export type GrantCheck =
  | { ok: true; days: number; maxRuns: number }
  | { ok: false; errors: { field: keyof GrantInput; error: string }[] };

function wholeIn(raw: unknown, range: { min: number; max: number }): number | null {
  const text = typeof raw === "string" ? raw.trim() : "";
  if (!/^\d{1,4}$/.test(text)) return null;
  const n = Number(text);
  return n >= range.min && n <= range.max ? n : null;
}

/** Reads a permission request: expiry in whole days, most runs, and the Operator's explicit approval. */
export function parseGrant(raw: unknown): GrantCheck {
  const g = (raw && typeof raw === "object" && !Array.isArray(raw) ? raw : {}) as Record<string, unknown>;
  const errors: { field: keyof GrantInput; error: string }[] = [];
  const days = wholeIn(g.expiresInDays, PERMISSION_DAYS);
  if (days === null) {
    errors.push({ field: "expiresInDays", error: `Expiry: ${PERMISSION_DAYS.min}–${PERMISSION_DAYS.max} days (a whole number).` });
  }
  const maxRuns = wholeIn(g.maxRuns, PERMISSION_RUNS);
  if (maxRuns === null) {
    errors.push({ field: "maxRuns", error: `Most runs: ${PERMISSION_RUNS.min}–${PERMISSION_RUNS.max} (a whole number).` });
  }
  if (g.understood !== true) errors.push({ field: "understood", error: "Tick the box to approve this permission." });
  return errors.length > 0 || days === null || maxRuns === null ? { ok: false, errors } : { ok: true, days, maxRuns };
}

export function permissionExpiry(now: Date, days: number): Date {
  return new Date(now.getTime() + days * DAY_MS);
}

/** "deactivated": the permission is fine but the configuration itself is not active. */
export type ChronosState = "permission-needed" | "inactive" | "deactivated" | "waiting" | "due";

export type ChronosEvaluation = {
  state: ChronosState;
  permission: PermissionStatus;
  /** Whether the time part is met right now. */
  timeReady: boolean;
  /** Next schedule occurrence (ms) after now, or null. */
  nextAtMs: number | null;
  /** Per condition: met, not met, or null when the price is unknown. */
  conditions: (boolean | null)[];
};

/**
 * Whether a configuration is Due: an active permission covering these settings, the time part met, and every
 * condition met at the current pool price, and the configuration activated by the Operator.
 * Being Due only means ARTIFACT prepares a review for the Operator.
 */
export function evaluateChronos(
  settings: ChronosSettings,
  permission: ChronosPermission | null,
  priceUnits: bigint | null,
  now: Date,
  configurationActive: boolean,
): ChronosEvaluation {
  const nowMs = now.getTime();
  const status = permissionStatus(permission, settingsKey(settings), now);
  const lastHandledMs = permission?.lastHandledAt?.getTime() ?? null;
  const ready = timeReady(settings, nowMs, lastHandledMs);
  const conditions = settings.conditions.map((c) => conditionMet(c, priceUnits));
  const nextAtMs = settings.schedule ? nextOccurrence(settings.schedule, nowMs) : null;
  let state: ChronosState;
  if (status === "none") state = "permission-needed";
  else if (status !== "active") state = "inactive";
  else if (!configurationActive) state = "deactivated";
  else state = ready && conditions.every((c) => c === true) ? "due" : "waiting";
  return { state, permission: status, timeReady: ready, nextAtMs, conditions };
}
