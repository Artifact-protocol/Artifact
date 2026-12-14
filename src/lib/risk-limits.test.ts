import { describe, expect, it } from "vitest";
import { GAS_FEE_LIMIT, getPercentLimit, PERCENT_LIMITS } from "@/config/aegis";
import {
  DEFAULT_RISK_LIMITS,
  DEFAULT_RISK_LIMITS_INPUT,
  effectiveRiskLimits,
  formatBps,
  parsePercent,
  parseGasFee,
  parseRiskLimits,
  readStoredRiskLimits,
  riskLimitsToInput,
  toStoredRiskLimits,
} from "@/lib/risk-limits";

describe("AEGIS limit config", () => {
  it("keeps every default inside its own range", () => {
    for (const l of PERCENT_LIMITS) {
      expect(l.defaultBps).toBeGreaterThanOrEqual(l.minBps);
      expect(l.defaultBps).toBeLessThanOrEqual(l.maxBps);
    }
    expect(GAS_FEE_LIMIT.defaultWei >= GAS_FEE_LIMIT.minWei && GAS_FEE_LIMIT.defaultWei <= GAS_FEE_LIMIT.maxWei).toBe(true);
  });

  it("uses the approved defaults: 10% drawdown, 0.5% slippage, 60% exposure, 2% price guard, 0.001 ETH gas", () => {
    expect(DEFAULT_RISK_LIMITS_INPUT).toEqual({
      maxDrawdown: "10",
      maxSlippage: "0.5",
      maxAssetExposure: "60",
      maxPriceDeviation: "2",
      maxGasFee: "0.001",
    });
  });

  it("never promises profit in its wording", () => {
    const text = [...PERCENT_LIMITS.flatMap((l) => [l.label, l.help]), GAS_FEE_LIMIT.label, GAS_FEE_LIMIT.help].join(" ");
    expect(text).not.toMatch(/profit|guarantee|\breturns\b|safe from/i);
  });
});

describe("parsePercent / formatBps", () => {
  const slippage = getPercentLimit("maxSlippageBps");

  it("reads percentages with up to 2 decimals into basis points", () => {
    expect(parsePercent("0.5", slippage)).toEqual({ ok: true, value: 50 });
    expect(parsePercent(" 1.25 ", slippage)).toEqual({ ok: true, value: 125 });
    expect(parsePercent("5", slippage)).toEqual({ ok: true, value: 500 });
  });

  it("refuses text, too many decimals, empty values and values outside the range", () => {
    expect(parsePercent("abc", slippage).ok).toBe(false);
    expect(parsePercent("0.555", slippage).ok).toBe(false);
    expect(parsePercent("", slippage).ok).toBe(false);
    expect(parsePercent(1, slippage).ok).toBe(false);
    expect(parsePercent("-1", slippage).ok).toBe(false);
    expect(parsePercent("0.09", slippage)).toEqual({ ok: false, error: "Slippage limit must be between 0.1% and 5%." });
    expect(parsePercent("5.01", slippage).ok).toBe(false);
  });

  it("formats basis points back to the typed form", () => {
    expect(formatBps(50)).toBe("0.5");
    expect(formatBps(1000)).toBe("10");
    expect(formatBps(1234)).toBe("12.34");
    expect(formatBps(5)).toBe("0.05");
  });
});

describe("parseGasFee", () => {
  it("reads ETH into wei within the range", () => {
    expect(parseGasFee("0.002")).toEqual({ ok: true, value: BigInt(2) * BigInt(10) ** BigInt(15) });
    expect(parseGasFee("0.000001").ok).toBe(false);
    expect(parseGasFee("1").ok).toBe(false);
    expect(parseGasFee("1e-3").ok).toBe(false);
    expect(parseGasFee("").ok).toBe(false);
  });
});

describe("parseRiskLimits", () => {
  it("uses the defaults when nothing is sent, and for fields left out", () => {
    expect(parseRiskLimits(undefined)).toEqual({ ok: true, limits: DEFAULT_RISK_LIMITS });
    expect(parseRiskLimits({ maxSlippage: "1" })).toEqual({ ok: true, limits: { ...DEFAULT_RISK_LIMITS, maxSlippageBps: 100 } });
  });

  it("reads all five limits", () => {
    const result = parseRiskLimits({
      maxDrawdown: "5",
      maxSlippage: "0.3",
      maxAssetExposure: "80",
      maxPriceDeviation: "1.5",
      maxGasFee: "0.0005",
    });
    expect(result).toEqual({
      ok: true,
      limits: {
        maxDrawdownBps: 500,
        maxSlippageBps: 30,
        maxAssetExposureBps: 8000,
        maxPriceDeviationBps: 150,
        maxGasFeeWei: BigInt(5) * BigInt(10) ** BigInt(14),
      },
    });
  });

  it("reports every invalid field", () => {
    const result = parseRiskLimits({ maxDrawdown: "90", maxSlippage: "x", maxGasFee: "2" });
    expect(result.ok).toBe(false);
    if (!result.ok) expect(result.errors.map((e) => e.field)).toEqual(["maxDrawdown", "maxSlippage", "maxGasFee"]);
    expect(parseRiskLimits("10").ok).toBe(false);
    expect(parseRiskLimits([]).ok).toBe(false);
  });
});

describe("stored limits and the hybrid rule", () => {
  const custom = { ...DEFAULT_RISK_LIMITS, maxDrawdownBps: 500, maxSlippageBps: 100 };

  it("round-trips through JSON storage", () => {
    const stored = JSON.parse(JSON.stringify(toStoredRiskLimits(custom)));
    expect(readStoredRiskLimits(stored)).toEqual(custom);
    expect(riskLimitsToInput(custom).maxDrawdown).toBe("5");
  });

  it("refuses stored limits that are missing, malformed or out of range", () => {
    expect(readStoredRiskLimits(undefined)).toBeNull();
    expect(readStoredRiskLimits({ ...toStoredRiskLimits(custom), maxSlippageBps: 9999 })).toBeNull();
    expect(readStoredRiskLimits({ ...toStoredRiskLimits(custom), maxGasFeeWei: 1000 })).toBeNull();
    expect(readStoredRiskLimits({ ...toStoredRiskLimits(custom), maxGasFeeWei: "1" })).toBeNull();
  });

  it("applies stored limits only with THE AEGIS; otherwise the defaults", () => {
    const stored = toStoredRiskLimits(custom);
    expect(effectiveRiskLimits(["GAUNTLET", "AEGIS"], stored)).toEqual({ source: "aegis", limits: custom });
    expect(effectiveRiskLimits(["GAUNTLET"], stored)).toEqual({ source: "default", limits: DEFAULT_RISK_LIMITS });
    expect(effectiveRiskLimits(null, stored)).toEqual({ source: "default", limits: DEFAULT_RISK_LIMITS });
    expect(effectiveRiskLimits(["GAUNTLET", "AEGIS"], { broken: true })).toEqual({
      source: "aegis",
      limits: DEFAULT_RISK_LIMITS,
    });
  });
});
