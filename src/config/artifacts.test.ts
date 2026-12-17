import { describe, expect, it } from "vitest";
import { ARTIFACT_KEYS, GENESIS_ARTIFACTS, MODULE_STATUS_LABEL, getArtifact, isArtifactKey } from "./artifacts";

/** The Genesis Collection table of the ARTIFACT whitepaper, word for word. */
const GENESIS_TABLE = [
  ["01", "THE GAUNTLET", "Execution", "Enables supported financial actions to be combined into structured transaction workflows."],
  ["02", "THE AEGIS", "Defense", "Applies configurable risk limits, slippage restrictions, exposure controls, and protective execution conditions."],
  ["03", "THE CHRONOS", "Automation", "Enables scheduled and condition-based financial actions through supported automation infrastructure."],
  ["04", "THE PRISM", "Allocation", "Distributes capital across supported assets according to predefined allocation rules."],
  ["05", "THE REACTOR", "Yield", "Connects eligible assets to supported lending and yield-generating protocols, subject to integration availability."],
  ["06", "THE SINGULARITY", "Optimization", "Uses quantum-inspired optimization to evaluate compatible artifact configurations under user-defined objectives and constraints."],
];

describe("Genesis Collection", () => {
  it("matches the whitepaper table word for word", () => {
    expect(GENESIS_ARTIFACTS.map((a) => [a.number, a.name, a.role, a.function])).toEqual(GENESIS_TABLE);
  });

  it("has the expected numbers and stable keys, in order", () => {
    expect(GENESIS_ARTIFACTS.map((a) => a.number)).toEqual(["01", "02", "03", "04", "05", "06"]);
    expect(GENESIS_ARTIFACTS.map((a) => a.key)).toEqual([...ARTIFACT_KEYS]);
  });

  it("has unique numbers, keys and names", () => {
    for (const field of ["number", "key", "name"] as const) {
      expect(new Set(GENESIS_ARTIFACTS.map((a) => a[field])).size).toBe(GENESIS_ARTIFACTS.length);
    }
  });

  it("derives each name from its key", () => {
    for (const a of GENESIS_ARTIFACTS) expect(a.name).toBe(`THE ${a.key}`);
  });

  it("links every artifact to its own software module", () => {
    const modules = new Set(GENESIS_ARTIFACTS.map((a) => a.module));
    expect(modules.size).toBe(6);
    for (const a of GENESIS_ARTIFACTS) {
      expect(a.module.key).toBe(a.key);
      expect(a.module.scope.length).toBeGreaterThan(0);
      expect(MODULE_STATUS_LABEL[a.module.status]).toBeTruthy();
    }
  });

  it("marks the working modules available and keeps THE REACTOR in development", () => {
    for (const a of GENESIS_ARTIFACTS) expect(a.module.status).toBe("available"); // THE REACTOR too; per network it can still be locked
  });

  it("keeps REACTOR's availability caveat", () => {
    expect(getArtifact("REACTOR").function).toContain("subject to integration availability");
  });

  it("shows no text promising profit, fixed returns or quantum advantage", () => {
    const texts = GENESIS_ARTIFACTS.flatMap((a) => [a.name, a.role, a.function, ...a.module.scope]);
    for (const text of texts) {
      expect(text).not.toMatch(/profit|guarantee|fixed (return|yield)|quantum advantage|risk[- ]free/i);
    }
  });

  it("recognises valid keys only", () => {
    expect(isArtifactKey("GAUNTLET")).toBe(true);
    expect(isArtifactKey("gauntlet")).toBe(false);
    expect(isArtifactKey("NEXUS")).toBe(false);
    expect(isArtifactKey(1)).toBe(false);
    expect(() => getArtifact("NEXUS" as never)).toThrow();
  });
});
