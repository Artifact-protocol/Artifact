import { describe, expect, it } from "vitest";
import { ACCESS_LEVELS, NO_TOKEN_BASE_ACCESS } from "@/config/access";
import { accessLevelsFor, canUseAdvancedTools, echoCapacityBlocker, onDemandRunBlocker } from "./access";

describe("Advanced Simulation Access on a network without $ARTF", () => {
  it("keeps the configured levels where $ARTF exists", () => {
    expect(accessLevelsFor(true)).toBe(ACCESS_LEVELS);
    expect(canUseAdvancedTools(accessLevelsFor(true)[0])).toBe(false);
  });

  it("gives Base the simulation tools and Level 1's Echo capacity where $ARTF does not exist, nothing else", () => {
    const levels = accessLevelsFor(false);
    const base = levels[0];
    expect(canUseAdvancedTools(base)).toBe(true);
    expect(base.maxRunningEchoes).toBe(NO_TOKEN_BASE_ACCESS.maxRunningEchoes);
    expect(base.maxRunningEchoes).toBe(ACCESS_LEVELS[1].maxRunningEchoes);
    expect(echoCapacityBlocker(2, base)).toBeNull();
    expect(echoCapacityBlocker(3, base)).not.toBeNull();
    // Everything that is not a simulation tool stays Base.
    expect(base).toEqual({ ...ACCESS_LEVELS[0], advancedTools: true, maxRunningEchoes: NO_TOKEN_BASE_ACCESS.maxRunningEchoes });
    expect(levels.slice(1)).toEqual(ACCESS_LEVELS.slice(1));
  });
});

describe("on-demand Echo runs per hour", () => {
  it("allows runs below the level's hourly limit", () => {
    expect(ACCESS_LEVELS.map((l) => l.maxOnDemandRunsPerHour)).toEqual([10, 30, 60, 120]);
    expect(onDemandRunBlocker(9, ACCESS_LEVELS[0])).toBeNull();
    expect(onDemandRunBlocker(10, ACCESS_LEVELS[0])).toMatch(/10 on-demand Quantum Echo runs per hour/);
    expect(onDemandRunBlocker(10, ACCESS_LEVELS[1])).toBeNull();
  });
});
