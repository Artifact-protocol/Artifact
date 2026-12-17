import { describe, expect, it } from "vitest";
import { ARTIFACT_KEYS } from "@/artifacts/module";
import { ACCESS_LEVELS, ADVANCED_TOOL_LOCKED_NOTE, ADVANCED_TOOLS_NOTE, ECHO_CAPACITY_NOTE } from "@/config/access";
import { CONFIGURATION_TEMPLATES } from "@/config/templates";
import {
  activeConfigurationBlocker,
  advancedToolsLevel,
  artifactCountBlocker,
  canAddArtifact,
  canUseAdvancedTools,
  echoCapacityBlocker,
  runningEchoCount,
} from "@/lib/access";
import { templateDraft } from "@/lib/templates";

/** What each $ARTF access level unlocks in Quantum Forge and Quantum Echo. */

const [BASE, LEVEL1, LEVEL2, LEVEL3] = ACCESS_LEVELS;
const NOW = new Date("2026-12-13T10:00:00Z");
const at = (ms: number) => new Date(NOW.getTime() + ms);

describe("Forge & Echo limits per level", () => {
  it("are set per level in the config, each level giving at least as much as the one below", () => {
    expect(ACCESS_LEVELS.map((l) => l.maxActiveConfigurations)).toEqual([2, 4, 8, 16]);
    expect(ACCESS_LEVELS.map((l) => l.maxArtifactsPerConfiguration)).toEqual([4, 5, 6, 6]);
    expect(ACCESS_LEVELS.map((l) => l.maxRunningEchoes)).toEqual([1, 3, 6, 12]);
    for (let i = 1; i < ACCESS_LEVELS.length; i++) {
      const [lower, higher] = [ACCESS_LEVELS[i - 1], ACCESS_LEVELS[i]];
      expect(higher.maxActiveConfigurations).toBeGreaterThan(lower.maxActiveConfigurations);
      expect(higher.maxArtifactsPerConfiguration).toBeGreaterThanOrEqual(lower.maxArtifactsPerConfiguration);
      expect(higher.maxRunningEchoes).toBeGreaterThan(lower.maxRunningEchoes);
    }
  });

  it("never allow more artifacts than exist, and Base can still load every template", () => {
    for (const level of ACCESS_LEVELS) expect(level.maxArtifactsPerConfiguration).toBeLessThanOrEqual(ARTIFACT_KEYS.length);
    for (const template of CONFIGURATION_TEMPLATES) {
      const draft = templateDraft(template, NOW.getTime());
      expect(artifactCountBlocker(draft.artifacts.length, null, BASE)).toBeNull();
    }
  });

  it("never promise returns in the new texts", () => {
    const texts = [ADVANCED_TOOLS_NOTE, ADVANCED_TOOL_LOCKED_NOTE, ECHO_CAPACITY_NOTE].join(" ");
    expect(texts).not.toMatch(/\b(profit|earn|yield|APY|guaranteed return)/i);
  });
});

describe("financial machines: active configurations per level", () => {
  it.each([
    { level: BASE, max: 2 },
    { level: LEVEL1, max: 4 },
    { level: LEVEL2, max: 8 },
    { level: LEVEL3, max: 16 },
  ])("$level.name allows $max active configurations", ({ level, max }) => {
    expect(activeConfigurationBlocker(max - 1, level)).toBeNull();
    expect(activeConfigurationBlocker(max, level)).toMatch(new RegExp(`${level.name} access allows ${max} active Machines and you have ${max}`));
    expect(activeConfigurationBlocker(max + 3, level)).not.toBeNull();
  });
});

describe("advanced artifact combinations: artifacts per configuration per level", () => {
  it.each([
    { level: BASE, max: 4 },
    { level: LEVEL1, max: 5 },
    { level: LEVEL2, max: 6 },
    { level: LEVEL3, max: 6 },
  ])("$level.name allows $max artifacts in one configuration", ({ level, max }) => {
    expect(artifactCountBlocker(max, null, level)).toBeNull();
    if (max < ARTIFACT_KEYS.length) {
      expect(artifactCountBlocker(max + 1, null, level)).toMatch(new RegExp(`${level.name} access allows up to ${max} artifacts`));
      expect(canAddArtifact(max, null, level)).toBe(false);
    }
    expect(canAddArtifact(max - 1, null, level)).toBe(true);
  });

  it("lets an edit keep the artifacts a configuration already had after the level drops, but not add more", () => {
    // Saved with 6 artifacts at Level 2, now Base (4).
    expect(artifactCountBlocker(6, 6, BASE)).toBeNull();
    expect(artifactCountBlocker(5, 6, BASE)).toBeNull();
    expect(canAddArtifact(5, 6, BASE)).toBe(true);
    expect(canAddArtifact(6, 6, BASE)).toBe(false);
    // Saved with 5 at Level 1, now Base: adding a sixth is refused.
    expect(artifactCountBlocker(6, 5, BASE)).toMatch(/Base access allows up to 4 artifacts/);
  });
});

describe("premium configuration tools per level", () => {
  it("THE SINGULARITY optimizer and Echo Insights Apply to draft need Level 1 or higher", () => {
    expect(canUseAdvancedTools(BASE)).toBe(false);
    expect(canUseAdvancedTools(LEVEL1)).toBe(true);
    expect(canUseAdvancedTools(LEVEL2)).toBe(true);
    expect(canUseAdvancedTools(LEVEL3)).toBe(true);
    expect(advancedToolsLevel()?.name).toBe("Level 1");
    expect(advancedToolsLevel([BASE])).toBeNull();
  });
});

describe("Quantum Echo simulation capacity per level", () => {
  it.each([
    { level: BASE, max: 1 },
    { level: LEVEL1, max: 3 },
    { level: LEVEL2, max: 6 },
    { level: LEVEL3, max: 12 },
  ])("$level.name allows $max Echo evaluations at the same time", ({ level, max }) => {
    expect(echoCapacityBlocker(max - 1, level)).toBeNull();
    const full = echoCapacityBlocker(max, level);
    expect(full).toMatch(new RegExp(`${level.name} access allows ${max} Echo`));
    expect(full).toMatch(/The Machine is active/);
  });

  it("counts only the newest Echo of active configurations whose evaluation period has not ended", () => {
    const sets = [
      { configurationId: "a", evaluationEndsAt: at(60_000) }, // running
      { configurationId: "b", evaluationEndsAt: at(-1) }, // ended
      { configurationId: "c", evaluationEndsAt: null }, // unsealed: never evaluated
      { configurationId: "d", evaluationEndsAt: at(3_600_000) }, // running, but configuration not active
      { configurationId: "e", evaluationEndsAt: NOW }, // ends exactly now: ended
    ];
    expect(runningEchoCount(sets, new Set(["a", "b", "c", "e"]), NOW)).toBe(1);
    expect(runningEchoCount(sets, new Set(["a", "d"]), NOW)).toBe(2);
    expect(runningEchoCount(sets, new Set(), NOW)).toBe(0);
  });
});
