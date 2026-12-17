import { describe, expect, it } from "vitest";
import { DISCLAIMERS, FOOTER_DISCLAIMERS, PAGE_DISCLAIMERS, type DisclaimerKey } from "./disclaimers";

/** The five statements of the ARTIFACT whitepaper, word for word, in the order they appear, with their section. */
const WHITEPAPER_STATEMENTS = [
  { section: "Quantum Core", text: "ARTIFACT does not claim quantum advantage or physical quantum computing capabilities at launch." },
  { section: "Initial Token Utility", text: "$ARTF is designed to provide access to financial technology. Token ownership does not guarantee financial returns." },
  { section: "An Economy Built on Real Usage", text: "ARTIFACT does not depend on promising fixed returns to token holders." },
  { section: "The First Evolution", text: "All releases are development targets and remain subject to technical readiness, integration availability, and security testing." },
  { section: "Beyond June 2027", text: "All roadmap milestones represent planned development rather than guaranteed release dates." },
];
const order = WHITEPAPER_STATEMENTS.map((s) => s.text);

describe("disclaimers", () => {
  it("has the five statements of the whitepaper, word for word", () => {
    const keys = Object.keys(DISCLAIMERS) as DisclaimerKey[];
    expect(keys).toHaveLength(5);
    for (const key of keys) {
      expect(DISCLAIMERS[key].key).toBe(key);
      expect(order.filter((text) => text === DISCLAIMERS[key].text), key).toHaveLength(1);
    }
  });

  it("names the section each statement comes from", () => {
    for (const { text, source } of Object.values(DISCLAIMERS)) {
      expect(WHITEPAPER_STATEMENTS.find((s) => s.text === text)?.section, text).toBe(source);
    }
  });

  it("shows all five in the footer, in the order of the whitepaper", () => {
    expect([...FOOTER_DISCLAIMERS].sort()).toEqual(Object.keys(DISCLAIMERS).sort());
    const positions = FOOTER_DISCLAIMERS.map((key) => order.indexOf(DISCLAIMERS[key].text));
    expect(positions).toEqual([...positions].sort((a, b) => a - b));
  });

  it("puts the token, quantum and roadmap statements on their own pages too", () => {
    expect(PAGE_DISCLAIMERS.token).toEqual(["TOKEN_NO_RETURNS", "NO_FIXED_RETURNS"]);
    expect(PAGE_DISCLAIMERS.quantumCore).toEqual(["NO_QUANTUM_ADVANTAGE"]);
    expect(PAGE_DISCLAIMERS.about).toEqual(["RELEASES_ARE_TARGETS", "ROADMAP_IS_PLANNED"]);
  });
});
