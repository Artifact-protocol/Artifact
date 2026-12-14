import { describe, expect, it } from "vitest";
import { getObjective, isObjectiveKey, OBJECTIVE_KEYS, OBJECTIVES } from "@/config/objectives";

describe("configuration objectives", () => {
  it("has the two V1 objectives, one entry per key", () => {
    expect(OBJECTIVES.map((o) => o.key)).toEqual([...OBJECTIVE_KEYS]);
    expect(getObjective("MIN_TRANSACTION_COST").label).toBe("Minimize transaction costs");
    expect(isObjectiveKey("MAX_OUTCOME_WITHIN_DRAWDOWN")).toBe(true);
    expect(isObjectiveKey("GET_RICH")).toBe(false);
  });

  it("never promises profit, returns or quantum advantage", () => {
    for (const o of OBJECTIVES) {
      const text = `${o.label} ${o.description}`;
      expect(text).not.toMatch(/guarantee(d)? (profit|return)|risk-free|quantum advantage|fixed (yield|return)/i);
    }
    expect(getObjective("MAX_OUTCOME_WITHIN_DRAWDOWN").description).toMatch(/not guarantees/);
  });
});
