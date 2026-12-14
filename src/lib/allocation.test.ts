import { describe, expect, it } from "vitest";
import { ALLOCATION_HELP, ALLOCATION_TOTAL_BPS, evenTargetsBps, NO_ALLOCATION_NOTE } from "@/config/prism";
import {
  allocationToInput,
  DEFAULT_ALLOCATION_INPUT,
  parseAllocation,
  parseTarget,
  readStoredAllocation,
  splitCapital,
  toStoredAllocation,
} from "@/lib/allocation";

const EXPOSURE_60 = 6_000;
const EXPOSURE_100 = 10_000;

describe("PRISM allocation config", () => {
  it("starts from an even split that adds up to 100%", () => {
    expect(evenTargetsBps()).toEqual({ ETH: 5_000, USDG: 5_000 });
    expect(DEFAULT_ALLOCATION_INPUT).toEqual({ ETH: "50", USDG: "50" });
    expect(evenTargetsBps(["ETH"])).toEqual({ ETH: ALLOCATION_TOTAL_BPS, USDG: 0 });
  });

  it("never promises profit in its wording", () => {
    expect(`${ALLOCATION_HELP} ${NO_ALLOCATION_NOTE}`).not.toMatch(/profit|guarantee|\breturns?\b|yield/i);
  });
});

describe("parseTarget", () => {
  it("reads percentages with up to 2 decimals, 0 included", () => {
    expect(parseTarget("0", "ETH")).toEqual({ ok: true, bps: 0 });
    expect(parseTarget("40.5", "ETH")).toEqual({ ok: true, bps: 4_050 });
    expect(parseTarget(" 12.34 ", "ETH")).toEqual({ ok: true, bps: 1_234 });
    expect(parseTarget("100", "ETH")).toEqual({ ok: true, bps: 10_000 });
  });

  it("refuses empty, negative, over 100%, too many decimals and non-numbers", () => {
    for (const raw of ["", "  ", "-5", "100.01", "1.234", "abc", "1e2", undefined, 50]) {
      expect(parseTarget(raw, "USDG").ok).toBe(false);
    }
  });
});

describe("parseAllocation", () => {
  it("accepts targets that add up to 100% within the exposure limit", () => {
    expect(parseAllocation({ ETH: "60", USDG: "40" }, EXPOSURE_60)).toEqual({ ok: true, targets: { ETH: 6_000, USDG: 4_000 } });
    expect(parseAllocation({ ETH: "0", USDG: "100" }, EXPOSURE_100)).toEqual({ ok: true, targets: { ETH: 0, USDG: 10_000 } });
    expect(parseAllocation({ ETH: "49.99", USDG: "50.01" }, EXPOSURE_60).ok).toBe(true);
  });

  it("refuses a total other than exactly 100%", () => {
    const under = parseAllocation({ ETH: "50", USDG: "40" }, EXPOSURE_100);
    expect(under).toEqual({
      ok: false,
      errors: [{ field: "total", error: "The targets add up to 90%. They must add up to exactly 100%." }],
    });
    const over = parseAllocation({ ETH: "60", USDG: "40.01" }, EXPOSURE_100);
    expect(over.ok).toBe(false);
    if (!over.ok) expect(over.errors[0].error).toContain("100.01%");
  });

  it("refuses a target above the exposure limit per asset (THE AEGIS), naming both numbers", () => {
    const result = parseAllocation({ ETH: "70", USDG: "30" }, EXPOSURE_60);
    expect(result).toEqual({
      ok: false,
      errors: [{ field: "ETH", error: "ETH target of 70% is above the exposure limit per asset of 60% (THE AEGIS)." }],
    });
    expect(parseAllocation({ ETH: "70", USDG: "30" }, 8_000).ok).toBe(true);
  });

  it("reports every problem at once", () => {
    const result = parseAllocation({ ETH: "abc", USDG: "75", BTC: "5" }, EXPOSURE_60);
    expect(result.ok).toBe(false);
    if (result.ok) return;
    expect(result.errors.map((e) => e.field)).toEqual(["total", "ETH", "USDG"]);
    // the total cannot be checked while a target is unreadable
    expect(result.errors.filter((e) => e.error.includes("add up"))).toEqual([]);
  });

  it("needs a target for every supported asset and an object", () => {
    const missing = parseAllocation({ ETH: "100" }, EXPOSURE_100);
    expect(missing.ok).toBe(false);
    if (!missing.ok) expect(missing.errors).toEqual([{ field: "USDG", error: "Enter a target for USDG (0 is allowed)." }]);
    for (const raw of [null, undefined, "60/40", [60, 40]]) expect(parseAllocation(raw, EXPOSURE_100).ok).toBe(false);
  });
});

describe("stored allocation", () => {
  it("round-trips through storage and the input form", () => {
    const targets = { ETH: 4_050, USDG: 5_950 };
    const stored = JSON.parse(JSON.stringify(toStoredAllocation(targets)));
    expect(stored).toEqual({ targetsBps: targets });
    expect(readStoredAllocation(stored)).toEqual(targets);
    expect(allocationToInput(targets)).toEqual({ ETH: "40.5", USDG: "59.5" });
  });

  it("treats damaged rules as missing", () => {
    for (const stored of [
      undefined,
      null,
      "x",
      { targetsBps: null },
      { targetsBps: { ETH: 5_000 } },
      { targetsBps: { ETH: 5_000, USDG: 4_000 } },
      { targetsBps: { ETH: 5_000.5, USDG: 4_999.5 } },
      { targetsBps: { ETH: -1, USDG: 10_001 } },
    ]) {
      expect(readStoredAllocation(stored)).toBeNull();
    }
  });
});

describe("splitCapital", () => {
  const ETH_1 = BigInt(10) ** BigInt(18);

  it("splits the capital by target, marking the parts that are swapped at execution", () => {
    expect(splitCapital(ETH_1, "ETH", { ETH: 6_000, USDG: 4_000 })).toEqual([
      { asset: "ETH", targetBps: 6_000, units: (ETH_1 * BigInt(6)) / BigInt(10), swap: false },
      { asset: "USDG", targetBps: 4_000, units: (ETH_1 * BigInt(4)) / BigInt(10), swap: true },
    ]);
  });

  it("always adds up to the capital exactly; rounding leftovers stay in the capital asset", () => {
    const shares = splitCapital(BigInt(7), "USDG", { ETH: 3_333, USDG: 6_667 });
    expect(shares.reduce((sum, s) => sum + s.units, BigInt(0))).toBe(BigInt(7));
    expect(shares.find((s) => s.asset === "ETH")?.units).toBe(BigInt(2));
    expect(shares.find((s) => s.asset === "USDG")?.units).toBe(BigInt(5));
  });

  it("leaves out 0% assets; with 0% in the capital asset the whole capital is swapped", () => {
    expect(splitCapital(BigInt(1_000_001), "USDG", { ETH: 10_000, USDG: 0 })).toEqual([
      { asset: "ETH", targetBps: 10_000, units: BigInt(1_000_001), swap: true },
    ]);
  });
});
