import { describe, expect, it } from "vitest";
import { ACCESS_LEVELS, ARTF_TOKEN, DEFAULT_ACCESS_THRESHOLDS } from "@/config/access";
import * as accessConfig from "@/config/access";
import {
  accessView,
  canUseAdvancedTools,
  chronosPermissionBlocker,
  effectiveLevel,
  formatArtf,
  keptSlotsFor,
  levelFor,
  parseThresholds,
  savedConfigurationBlocker,
  slotsFor,
} from "@/lib/access";

const ARTF = (n: number | string) => BigInt(n) * BigInt(10) ** BigInt(18);
const DEFAULTS = parseThresholds(undefined, 18);

describe("$ARTF access levels", () => {
  it("has Base plus three levels, each giving at least as much as the one below", () => {
    expect(ACCESS_LEVELS.map((l) => l.level)).toEqual([0, 1, 2, 3]);
    expect(ACCESS_LEVELS[0]).toMatchObject({ name: "Base", extraSlots: 0, advancedTools: false });
    for (let i = 1; i < ACCESS_LEVELS.length; i++) {
      const [lower, higher] = [ACCESS_LEVELS[i - 1], ACCESS_LEVELS[i]];
      expect(higher.extraSlots).toBeGreaterThan(lower.extraSlots);
      expect(higher.maxSavedConfigurations).toBeGreaterThan(lower.maxSavedConfigurations);
      expect(higher.maxChronosPermissions).toBeGreaterThan(lower.maxChronosPermissions);
      expect(higher.maxRunsPerPermission).toBeGreaterThan(lower.maxRunsPerPermission);
      expect(Number(higher.advancedTools)).toBeGreaterThanOrEqual(Number(lower.advancedTools));
    }
  });

  it("knows the testnet $ARTF token and that mainnet has none yet", () => {
    expect(ARTF_TOKEN.testnet).toEqual({ address: "0x4F718369C2935d6Ce3F506f229963f1FE7f870f0", decimals: 18, symbol: "ARTF" });
    expect(ARTF_TOKEN.mainnet).toBeNull();
  });

  it("never promises returns in its texts", () => {
    const texts = (Object.values(accessConfig) as unknown[]).filter((v): v is string => typeof v === "string").join(" ");
    expect(texts).toContain("does not guarantee financial returns");
    expect(texts).not.toMatch(/\b(profit|earn|yield|APY|guaranteed return)/i);
  });
});

describe("thresholds from ARTIFACT_ACCESS_THRESHOLDS", () => {
  it("uses the provisional defaults when empty", () => {
    expect(DEFAULT_ACCESS_THRESHOLDS).toEqual(["1000", "10000", "100000"]);
    expect(DEFAULTS).toEqual([ARTF(1000), ARTF(10000), ARTF(100000)]);
    expect(parseThresholds("  ", 18)).toEqual(DEFAULTS);
  });

  it("reads other thresholds, decimals allowed", () => {
    expect(parseThresholds("1, 2.5 ,300", 18)).toEqual([ARTF(1), ARTF(25) / BigInt(10), ARTF(300)]);
  });

  it("throws on a mistaken value instead of guessing", () => {
    for (const bad of ["1,2", "1,2,3,4", "1,x,3", "0,2,3", "5,5,6", "3,2,1", "-1,2,3", "1,2,3.1234567890123456789"]) {
      expect(() => parseThresholds(bad, 18)).toThrow(/ARTIFACT_ACCESS_THRESHOLDS/);
    }
  });
});

describe("level from the balance", () => {
  it("is the highest level whose threshold the balance reaches", () => {
    expect(levelFor(BigInt(0), DEFAULTS).name).toBe("Base");
    expect(levelFor(ARTF(1000) - BigInt(1), DEFAULTS).name).toBe("Base");
    expect(levelFor(ARTF(1000), DEFAULTS).name).toBe("Level 1");
    expect(levelFor(ARTF(99999), DEFAULTS).name).toBe("Level 2");
    expect(levelFor(ARTF(100000), DEFAULTS).name).toBe("Level 3");
    expect(levelFor(ARTF(1_000_000_000), DEFAULTS).name).toBe("Level 3");
  });

  it("follows configured thresholds, not numbers fixed in code", () => {
    const low = parseThresholds("1,2,3", 18);
    expect(levelFor(ARTF(2), low).name).toBe("Level 2");
    expect(levelFor(ARTF(2), DEFAULTS).name).toBe("Base");
  });

  it("is Base without a balance", () => {
    expect(effectiveLevel(null, DEFAULTS).level).toBe(0);
  });
});

describe("what each level changes", () => {
  it("adds equipment slots on top of the base slots, at most 12", () => {
    expect(ACCESS_LEVELS.map((l) => slotsFor(3, l))).toEqual([3, 4, 5, 6]);
    expect(slotsFor(11, ACCESS_LEVELS[3])).toBe(12);
    expect(keptSlotsFor(3)).toBe(6);
    expect(keptSlotsFor(12)).toBe(12);
  });

  it("limits new saved configurations", () => {
    const [base, l1] = ACCESS_LEVELS;
    expect(savedConfigurationBlocker(4, base)).toBeNull();
    expect(savedConfigurationBlocker(5, base)).toMatch(/Base access allows 5 saved Machines/);
    expect(savedConfigurationBlocker(9, l1)).toBeNull();
    expect(savedConfigurationBlocker(10, l1)).toMatch(/Level 1 access allows 10/);
  });

  it("limits active THE CHRONOS permissions and runs per permission", () => {
    const [base, l1, , l3] = ACCESS_LEVELS;
    expect(chronosPermissionBlocker(0, 10, base)).toBeNull();
    expect(chronosPermissionBlocker(1, 10, base)).toMatch(/1 active THE CHRONOS permission and/);
    expect(chronosPermissionBlocker(0, 11, base)).toMatch(/at most 10 runs/);
    expect(chronosPermissionBlocker(2, 25, l1)).toBeNull();
    expect(chronosPermissionBlocker(3, 25, l1)).toMatch(/3 active THE CHRONOS permissions/);
    expect(chronosPermissionBlocker(11, 100, l3)).toBeNull();
  });

  it("gives advanced financial tools from Level 1", () => {
    expect(ACCESS_LEVELS.map(canUseAdvancedTools)).toEqual([false, true, true, true]);
  });
});

describe("access view", () => {
  const token = { address: "0x4F718369C2935d6Ce3F506f229963f1FE7f870f0", symbol: "ARTF", decimals: 18 };
  const base = {
    network: "Robinhood Chain Testnet",
    token,
    source: "chain" as const,
    balanceReadAt: new Date("2026-12-13T10:00:00Z"),
    thresholds: DEFAULTS,
    baseSlots: 3,
    usage: { savedConfigurations: 2, chronosPermissions: 1, activeConfigurations: 1, runningEchoes: 1 },
  };

  it("shows the level, limits, all levels with thresholds and what the next level needs", () => {
    const view = accessView({ ...base, balance: ARTF(2500) });
    expect(view.balance).toBe("2500");
    expect(view.level).toMatchObject({ level: 1, name: "Level 1", threshold: "1000" });
    expect(view.next).toMatchObject({ level: 2, threshold: "10000", missing: "7500" });
    expect(view.levels.map((l) => l.threshold)).toEqual(["0", "1000", "10000", "100000"]);
    expect(view.limits).toEqual({
      slots: 4,
      maxSavedConfigurations: 10,
      maxChronosPermissions: 3,
      maxRunsPerPermission: 25,
      advancedTools: true,
      maxActiveConfigurations: 4,
      maxArtifactsPerConfiguration: 5,
      maxRunningEchoes: 3,
      maxOnDemandRunsPerHour: 30,
    });
    expect(view.usage).toEqual(base.usage);
    expect(view.balanceReadAt).toBe("2026-12-13T10:00:00.000Z");
  });

  it("has no next level at the top", () => {
    expect(accessView({ ...base, balance: ARTF(500000) }).next).toBeNull();
  });

  it("is Base with no next level when the network has no $ARTF token", () => {
    const view = accessView({ ...base, token: null, source: "unavailable", balance: null, balanceReadAt: null });
    expect(view).toMatchObject({ token: null, balance: null, next: null, level: { level: 0 }, limits: { slots: 3 } });
  });
});

describe("formatArtf", () => {
  it("groups thousands and cuts to 4 decimals", () => {
    expect(formatArtf("1000000000")).toBe("1,000,000,000");
    expect(formatArtf("1234.56789")).toBe("1,234.5678");
    expect(formatArtf("7.5000")).toBe("7.5");
    expect(formatArtf("0")).toBe("0");
  });
});
