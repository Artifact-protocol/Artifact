import { formatUnits, parseUnits } from "viem";
import type { ArtifactKey } from "@/artifacts/module";
import { GAS_FEE_LIMIT, PERCENT_LIMIT_KEYS, PERCENT_LIMITS, type PercentLimit, type PercentLimitKey } from "@/config/aegis";

/** THE AEGIS limits as the checks use them. Percentages in basis points, gas in wei. */
export type RiskLimits = Record<PercentLimitKey, number> & { maxGasFeeWei: bigint };

/** How the limits are stored in FinancialConfiguration.definition.riskLimits (JSON has no bigint). */
export type StoredRiskLimits = Record<PercentLimitKey, number> & { maxGasFeeWei: string };

/** The limits as a person types them: percentages ("0.5") and the gas limit in ETH ("0.001"). */
export type RiskLimitsInput = {
  maxDrawdown: string;
  maxSlippage: string;
  maxAssetExposure: string;
  maxPriceDeviation: string;
  maxGasFee: string;
};

export type RiskLimitsField = keyof RiskLimitsInput;

/**
 * The limits a configuration's transactions are checked against.
 * "aegis": set with THE AEGIS in the configuration. "default": THE AEGIS is not in it, so the defaults apply.
 */
export type RiskLimitsView = { source: "aegis" | "default"; values: RiskLimitsInput };

const INPUT_FIELD: Record<PercentLimitKey, RiskLimitsField> = {
  maxDrawdownBps: "maxDrawdown",
  maxSlippageBps: "maxSlippage",
  maxAssetExposureBps: "maxAssetExposure",
  maxPriceDeviationBps: "maxPriceDeviation",
};

export const RISK_LIMIT_FIELDS: readonly RiskLimitsField[] = [...PERCENT_LIMIT_KEYS.map((k) => INPUT_FIELD[k]), "maxGasFee"];

export const DEFAULT_RISK_LIMITS: RiskLimits = {
  ...(Object.fromEntries(PERCENT_LIMITS.map((l) => [l.key, l.defaultBps])) as Record<PercentLimitKey, number>),
  maxGasFeeWei: GAS_FEE_LIMIT.defaultWei,
};

/** 50 → "0.5", 1000 → "10", 1234 → "12.34". */
export function formatBps(bps: number): string {
  const whole = Math.floor(bps / 100);
  const fraction = String(bps % 100).padStart(2, "0").replace(/0+$/, "");
  return fraction ? `${whole}.${fraction}` : String(whole);
}

export function formatGasFee(wei: bigint): string {
  return formatUnits(wei, 18);
}

type Parsed<T> = { ok: true; value: T } | { ok: false; error: string };

/** Reads a percentage with at most 2 decimals ("0.5", "10") and checks its range. */
export function parsePercent(raw: unknown, limit: PercentLimit): Parsed<number> {
  const range = `between ${formatBps(limit.minBps)}% and ${formatBps(limit.maxBps)}%`;
  if (typeof raw !== "string" || raw.trim() === "") return { ok: false, error: `Enter the ${limit.label.toLowerCase()}.` };
  const text = raw.trim();
  const match = /^(\d{1,3})(?:\.(\d{1,2}))?$/.exec(text);
  if (!match) return { ok: false, error: `${limit.label}: enter a percentage ${range}, with at most 2 decimals.` };
  const bps = Number(match[1]) * 100 + Number((match[2] ?? "").padEnd(2, "0"));
  if (bps < limit.minBps || bps > limit.maxBps) return { ok: false, error: `${limit.label} must be ${range}.` };
  return { ok: true, value: bps };
}

/** Reads the gas limit in ETH ("0.001") and checks its range. */
export function parseGasFee(raw: unknown): Parsed<bigint> {
  const range = `between ${formatGasFee(GAS_FEE_LIMIT.minWei)} and ${formatGasFee(GAS_FEE_LIMIT.maxWei)} ETH`;
  if (typeof raw !== "string" || raw.trim() === "") return { ok: false, error: "Enter the maximum network fee." };
  const text = raw.trim();
  if (text.length > 30 || !/^\d+(\.\d{1,18})?$/.test(text)) {
    return { ok: false, error: `Maximum network fee: enter an ETH amount ${range}.` };
  }
  const wei = parseUnits(text, 18);
  if (wei < GAS_FEE_LIMIT.minWei || wei > GAS_FEE_LIMIT.maxWei) {
    return { ok: false, error: `Maximum network fee must be ${range}.` };
  }
  return { ok: true, value: wei };
}

export type RiskLimitsCheck =
  | { ok: true; limits: RiskLimits }
  | { ok: false; errors: { field: RiskLimitsField; error: string }[] };

/**
 * Reads limits sent by the Forge or the API. A field that is left out keeps its default;
 * a field that is present must be valid. Every invalid field is reported.
 */
export function parseRiskLimits(raw: unknown): RiskLimitsCheck {
  if (raw === undefined || raw === null) return { ok: true, limits: { ...DEFAULT_RISK_LIMITS } };
  if (typeof raw !== "object" || Array.isArray(raw)) {
    return { ok: false, errors: [{ field: "maxDrawdown", error: "Risk limits must be an object." }] };
  }
  const input = raw as Record<string, unknown>;
  const limits: RiskLimits = { ...DEFAULT_RISK_LIMITS };
  const errors: { field: RiskLimitsField; error: string }[] = [];
  for (const limit of PERCENT_LIMITS) {
    const field = INPUT_FIELD[limit.key];
    if (input[field] === undefined) continue;
    const parsed = parsePercent(input[field], limit);
    if (parsed.ok) limits[limit.key] = parsed.value;
    else errors.push({ field, error: parsed.error });
  }
  if (input.maxGasFee !== undefined) {
    const parsed = parseGasFee(input.maxGasFee);
    if (parsed.ok) limits.maxGasFeeWei = parsed.value;
    else errors.push({ field: "maxGasFee", error: parsed.error });
  }
  return errors.length > 0 ? { ok: false, errors } : { ok: true, limits };
}

export function toStoredRiskLimits(limits: RiskLimits): StoredRiskLimits {
  return { ...limits, maxGasFeeWei: limits.maxGasFeeWei.toString() };
}

/** Stored limits, or null when missing, unreadable or out of range (then the defaults apply). */
export function readStoredRiskLimits(stored: unknown): RiskLimits | null {
  if (!stored || typeof stored !== "object" || Array.isArray(stored)) return null;
  const s = stored as Record<string, unknown>;
  const limits = { ...DEFAULT_RISK_LIMITS };
  for (const limit of PERCENT_LIMITS) {
    const bps = s[limit.key];
    if (typeof bps !== "number" || !Number.isInteger(bps) || bps < limit.minBps || bps > limit.maxBps) return null;
    limits[limit.key] = bps;
  }
  if (typeof s.maxGasFeeWei !== "string" || !/^\d{1,30}$/.test(s.maxGasFeeWei)) return null;
  const wei = BigInt(s.maxGasFeeWei);
  if (wei < GAS_FEE_LIMIT.minWei || wei > GAS_FEE_LIMIT.maxWei) return null;
  limits.maxGasFeeWei = wei;
  return limits;
}

/**
 * The limits that apply to a configuration's transactions (hybrid):
 * with THE AEGIS, the stored limits (or the defaults if none are stored yet); without it, the defaults.
 */
export function effectiveRiskLimits(
  artifacts: readonly ArtifactKey[] | null,
  stored: unknown,
): { source: RiskLimitsView["source"]; limits: RiskLimits } {
  if (!artifacts?.includes("AEGIS")) return { source: "default", limits: { ...DEFAULT_RISK_LIMITS } };
  return { source: "aegis", limits: readStoredRiskLimits(stored) ?? { ...DEFAULT_RISK_LIMITS } };
}

export function riskLimitsToInput(limits: RiskLimits): RiskLimitsInput {
  return {
    maxDrawdown: formatBps(limits.maxDrawdownBps),
    maxSlippage: formatBps(limits.maxSlippageBps),
    maxAssetExposure: formatBps(limits.maxAssetExposureBps),
    maxPriceDeviation: formatBps(limits.maxPriceDeviationBps),
    maxGasFee: formatGasFee(limits.maxGasFeeWei),
  };
}

export const DEFAULT_RISK_LIMITS_INPUT: RiskLimitsInput = riskLimitsToInput(DEFAULT_RISK_LIMITS);
