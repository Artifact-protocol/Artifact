import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { ARTIFACT_KEYS } from "@/artifacts/module";
import { testnetTestVault, YIELD_INTEGRATIONS } from "@/config/reactor";
import { CONFIGURATION_TEMPLATES, TEMPLATE_KEYS } from "@/config/templates";
import { parseAllocation } from "./allocation";
import { parseChronos } from "./chronos";
import { checkCompatibility } from "./compatibility";
import { activationError } from "./reactor";
import { DEFAULT_RISK_LIMITS, parseRiskLimits } from "./risk-limits";
import { getTemplate, nextWholeHourIso, requiredAdditions, templateDraft, templateStatus } from "./templates";
import { parseWorkflow, startingHoldings } from "./workflow";

// These tests describe a network without a yield integration; a test that needs
// THE REACTOR turned on sets YIELD_INTEGRATIONS.testnet itself.
const yieldIntegrationsAtStart = { ...YIELD_INTEGRATIONS };
beforeEach(() => {
  YIELD_INTEGRATIONS.testnet = null;
  YIELD_INTEGRATIONS.mainnet = null;
});
afterEach(() => Object.assign(YIELD_INTEGRATIONS, yieldIntegrationsAtStart));

/** The "Practical Use Cases" table of the ARTIFACT whitepaper, word for word. */
const USE_CASE_TABLE = [
  "| The Accumulator | CHRONOS + PRISM + AEGIS | Automatically allocate capital toward supported assets according to predefined schedules, allocation rules, and risk restrictions. |",
  "| The Profit Extractor | GAUNTLET + AEGIS + PRISM | Execute predefined profit-taking conditions and allocate a portion of realized proceeds into selected assets. |",
  "| The Adaptive Portfolio | PRISM + SINGULARITY + AEGIS | Evaluate alternative portfolio allocations while respecting user-defined exposure, transaction costs, and risk constraints. |",
  "| The Yield Machine | REACTOR + CHRONOS + AEGIS | Allocate eligible idle assets to supported yield protocols under predefined conditions and risk boundaries, once the required integrations are available. |",
].join("\n");

const NOW = Date.parse("2026-12-13T10:25:00.000Z");
const ALL = [...ARTIFACT_KEYS];

describe("financial configuration templates", () => {
  it("copies the Practical Use Cases table from the ARTIFACT whitepaper word for word", () => {
    const doc = USE_CASE_TABLE;
    expect(CONFIGURATION_TEMPLATES.map((t) => t.key)).toEqual([...TEMPLATE_KEYS]);
    for (const t of CONFIGURATION_TEMPLATES) {
      expect(doc).toContain(`| ${t.name} | ${t.combination} | ${t.useCase} |`);
    }
  });

  it("holds exactly the artifacts of each table row", () => {
    expect(getTemplate("ACCUMULATOR").artifacts).toEqual(["CHRONOS", "PRISM", "AEGIS"]);
    expect(getTemplate("PROFIT_EXTRACTOR").artifacts).toEqual(["GAUNTLET", "AEGIS", "PRISM"]);
    expect(getTemplate("ADAPTIVE_PORTFOLIO").artifacts).toEqual(["PRISM", "SINGULARITY", "AEGIS"]);
    expect(getTemplate("YIELD_MACHINE").artifacts).toEqual(["REACTOR", "CHRONOS", "AEGIS"]);
    for (const t of CONFIGURATION_TEMPLATES) expect(t.artifacts.join(" + ")).toBe(t.combination);
  });

  it("adds only what the compatibility rules require", () => {
    expect(requiredAdditions(["CHRONOS", "PRISM", "AEGIS"])).toEqual(["GAUNTLET"]);
    expect(requiredAdditions(["GAUNTLET", "AEGIS", "PRISM"])).toEqual([]);
    expect(requiredAdditions(["REACTOR"])).toEqual(["GAUNTLET", "AEGIS"]);
    // A rule that leaves a choice is never filled in.
    expect(requiredAdditions(["GAUNTLET", "SINGULARITY"])).toEqual([]);
  });

  it("loads every template with the table's artifacts plus THE GAUNTLET where the rules require it", () => {
    const loaded = Object.fromEntries(CONFIGURATION_TEMPLATES.map((t) => [t.key, templateDraft(t, NOW)]));
    expect(loaded.ACCUMULATOR.artifacts).toEqual(["GAUNTLET", "AEGIS", "CHRONOS", "PRISM"]);
    expect(loaded.ACCUMULATOR.added).toEqual(["GAUNTLET"]);
    expect(loaded.PROFIT_EXTRACTOR.artifacts).toEqual(["GAUNTLET", "AEGIS", "PRISM"]);
    expect(loaded.PROFIT_EXTRACTOR.added).toEqual([]);
    expect(loaded.ADAPTIVE_PORTFOLIO.artifacts).toEqual(["GAUNTLET", "AEGIS", "PRISM", "SINGULARITY"]);
    expect(loaded.ADAPTIVE_PORTFOLIO.added).toEqual(["GAUNTLET"]);
    expect(loaded.YIELD_MACHINE.artifacts).toEqual(["GAUNTLET", "AEGIS", "CHRONOS", "REACTOR"]);
    for (const t of CONFIGURATION_TEMPLATES) {
      const draft = loaded[t.key];
      for (const key of t.artifacts) expect(draft.artifacts).toContain(key);
      expect(draft.artifacts.length).toBe(t.artifacts.length + draft.added.length);
    }
  });

  it("fills a starting point that passes every Forge check, with the capital left empty", () => {
    for (const t of CONFIGURATION_TEMPLATES) {
      const draft = templateDraft(t, NOW);
      expect(draft.name).toBe(t.name);
      expect(draft.amount).toBe("");
      expect(checkCompatibility(draft.artifacts).compatible).toBe(true);
      expect(parseRiskLimits(draft.riskLimits).ok).toBe(true);
      const allocation = draft.allocation ? parseAllocation(draft.allocation, DEFAULT_RISK_LIMITS.maxAssetExposureBps) : null;
      expect(allocation?.ok ?? true).toBe(true);
      const targets = allocation?.ok ? allocation.targets : null;
      const reactorAsset = draft.artifacts.includes("REACTOR") ? "USDG" : null; // The Yield Machine deposits to THE REACTOR
      expect(parseWorkflow(draft.workflow, startingHoldings(draft.asset, targets), { reactorAsset }).ok).toBe(true);
      if (draft.chronos) {
        expect(draft.artifacts).toContain("CHRONOS");
        expect(parseChronos(draft.chronos).ok).toBe(true);
      }
    }
  });

  it("uses the agreed starting values", () => {
    const acc = templateDraft(getTemplate("ACCUMULATOR"), NOW);
    expect(acc.allocation).toEqual({ ETH: "50", USDG: "50" });
    expect(acc.chronos).toEqual({
      schedule: { kind: "RECURRING", start: "2026-12-13T11:00:00.000Z", every: "7", unit: "DAYS" },
      conditions: [],
    });
    const pe = templateDraft(getTemplate("PROFIT_EXTRACTOR"), NOW);
    expect(pe.asset).toBe("ETH");
    expect(pe.workflow).toEqual([{ action: "SWAP", sell: "ETH", buy: "USDG", percent: "50" }]);
    expect(pe.chronos).toBeNull();
    expect(templateDraft(getTemplate("ADAPTIVE_PORTFOLIO"), NOW).workflow).toEqual([]);
  });

  it("shows The Yield Machine locked while no yield integration exists, and every other template loadable", () => {
    const yieldMachine = templateStatus(getTemplate("YIELD_MACHINE"), ALL, "testnet");
    expect(yieldMachine).toMatchObject({ loadable: false, reason: "locked", label: "Integration not yet available" });
    expect(templateStatus(getTemplate("YIELD_MACHINE"), ALL, "mainnet").loadable).toBe(false);
    expect(activationError(templateDraft(getTemplate("YIELD_MACHINE"), NOW).artifacts, "testnet")).not.toBeNull();
    for (const key of ["ACCUMULATOR", "PROFIT_EXTRACTOR", "ADAPTIVE_PORTFOLIO"] as const) {
      expect(templateStatus(getTemplate(key), ALL, "testnet")).toEqual({ loadable: true });
    }
  });

  it("unlocks The Yield Machine once a yield integration is listed", () => {
    YIELD_INTEGRATIONS.testnet = testnetTestVault("0x00000000000000000000000000000000000000aa");
    expect(templateStatus(getTemplate("YIELD_MACHINE"), ALL, "testnet")).toEqual({ loadable: true });
  });

  it("cannot be loaded when the Operator does not hold an artifact the draft needs", () => {
    const status = templateStatus(getTemplate("ACCUMULATOR"), ["CHRONOS", "PRISM", "AEGIS"], "testnet");
    expect(status).toMatchObject({ loadable: false, reason: "missing", note: "You do not hold THE GAUNTLET." });
  });

  it("starts schedules at the next whole hour", () => {
    expect(nextWholeHourIso(Date.parse("2026-12-13T10:00:00.000Z"))).toBe("2026-12-13T11:00:00.000Z");
    expect(nextWholeHourIso(Date.parse("2026-12-31T23:59:59.000Z"))).toBe("2027-01-01T00:00:00.000Z");
  });
});
