import { describe, expect, it } from "vitest";
import { ARTIFACT_KEYS } from "@/artifacts/module";
import { COMPATIBILITY_RULE_IDS, COMPATIBILITY_RULES, MAX_COMBINATION_SIZE } from "@/config/compatibility";

describe("compatibility rules", () => {
  it("has one rule per stable id, in order", () => {
    expect(COMPATIBILITY_RULES.map((rule) => rule.id)).toEqual([...COMPATIBILITY_RULE_IDS]);
  });

  it("only names Genesis artifacts, never requires an artifact of itself, and explains every rule", () => {
    for (const rule of COMPATIBILITY_RULES) {
      const named = [...(rule.requiresAllOf ?? []), ...(rule.requiresOneOf ?? [])];
      expect(named.length).toBeGreaterThan(0);
      for (const key of named) {
        expect(ARTIFACT_KEYS).toContain(key);
        expect(key).not.toBe(rule.appliesTo);
      }
      expect(rule.reason.length).toBeGreaterThan(10);
    }
  });

  it("allows each Genesis artifact once", () => {
    expect(MAX_COMBINATION_SIZE).toBe(ARTIFACT_KEYS.length);
  });

  it("promises no profit or returns in its reasons", () => {
    for (const rule of COMPATIBILITY_RULES) {
      expect(rule.reason).not.toMatch(/profit|guarantee|return|quantum advantage/i);
    }
  });
});
