import { describe, expect, it } from "vitest";
import { ARTIFACT_KEYS, type ArtifactKey } from "@/artifacts/module";
import { COMPATIBILITY_RULES } from "@/config/compatibility";
import {
  checkCompatibility,
  compatibilityNotes,
  joinNames,
  parseCombination,
  ruleSummary,
} from "@/lib/compatibility";

const rules = (keys: ArtifactKey[]) => checkCompatibility(keys).issues.map((issue) => issue.rule);

describe("checkCompatibility (Balanced rules)", () => {
  it.each<[ArtifactKey[]]>([
    [["GAUNTLET"]],
    [["GAUNTLET", "PRISM"]],
    [["GAUNTLET", "AEGIS"]],
    [["GAUNTLET", "AEGIS", "REACTOR"]],
    [["GAUNTLET", "AEGIS", "CHRONOS"]],
    [["GAUNTLET", "PRISM", "SINGULARITY"]],
    [["GAUNTLET", "AEGIS", "CHRONOS", "SINGULARITY"]],
    [[...ARTIFACT_KEYS]],
  ])("accepts %j", (keys) => {
    const result = checkCompatibility(keys);
    expect(result.compatible).toBe(true);
    expect(result.issues).toEqual([]);
  });

  it("requires THE GAUNTLET in every combination", () => {
    expect(rules(["PRISM"])).toEqual(["EXECUTION_REQUIRED"]);
    const [issue] = checkCompatibility(["AEGIS"]).issues;
    expect(issue).toMatchObject({ artifact: null, missing: ["GAUNTLET"], needs: "all" });
    expect(issue.message).toContain("Every combination needs THE GAUNTLET.");
  });

  it("requires THE AEGIS with THE REACTOR", () => {
    expect(rules(["GAUNTLET", "REACTOR"])).toEqual(["REACTOR_NEEDS_AEGIS"]);
    expect(checkCompatibility(["GAUNTLET", "REACTOR"]).issues[0].message).toContain("THE REACTOR needs THE AEGIS.");
  });

  it("requires THE AEGIS with THE CHRONOS", () => {
    expect(rules(["GAUNTLET", "CHRONOS"])).toEqual(["CHRONOS_NEEDS_AEGIS"]);
  });

  it("requires one more artifact to optimize with THE SINGULARITY (THE GAUNTLET does not count)", () => {
    expect(rules(["GAUNTLET", "SINGULARITY"])).toEqual(["SINGULARITY_NEEDS_TARGET"]);
    const issue = checkCompatibility(["GAUNTLET", "SINGULARITY"]).issues[0];
    expect(issue).toMatchObject({ artifact: "SINGULARITY", needs: "one", missing: ["AEGIS", "CHRONOS", "PRISM", "REACTOR"] });
    expect(issue.message).toContain("THE AEGIS, THE CHRONOS, THE PRISM or THE REACTOR");
    for (const target of ["AEGIS", "PRISM"] as const) {
      expect(checkCompatibility(["GAUNTLET", "SINGULARITY", target]).compatible).toBe(true);
    }
  });

  it("lists every broken rule at once", () => {
    expect(rules(["REACTOR", "CHRONOS", "SINGULARITY"])).toEqual([
      "EXECUTION_REQUIRED",
      "REACTOR_NEEDS_AEGIS",
      "CHRONOS_NEEDS_AEGIS",
    ]);
    expect(rules(["SINGULARITY"])).toEqual(["EXECUTION_REQUIRED", "SINGULARITY_NEEDS_TARGET"]);
  });

  it("returns the artifacts in Genesis Collection order whatever order they came in", () => {
    expect(checkCompatibility(["REACTOR", "GAUNTLET", "AEGIS"]).artifacts).toEqual(["GAUNTLET", "AEGIS", "REACTOR"]);
  });

  it("treats an empty combination as not compatible", () => {
    expect(checkCompatibility([]).compatible).toBe(false);
  });
});

describe("parseCombination", () => {
  it("accepts known keys once each, in Genesis order", () => {
    expect(parseCombination(["PRISM", "GAUNTLET"])).toEqual({ ok: true, artifacts: ["GAUNTLET", "PRISM"] });
  });

  it.each([
    [undefined, "NOT_A_LIST"],
    ["GAUNTLET", "NOT_A_LIST"],
    [[], "EMPTY"],
    [["GAUNTLET", "NOPE"], "UNKNOWN_ARTIFACT"],
    [["gauntlet"], "UNKNOWN_ARTIFACT"],
    [["GAUNTLET", 5], "UNKNOWN_ARTIFACT"],
    [["AEGIS", "AEGIS"], "DUPLICATE_ARTIFACT"],
    [[...ARTIFACT_KEYS, "GAUNTLET"], "TOO_MANY"],
  ])("refuses %j (%s)", (raw, problem) => {
    const parsed = parseCombination(raw);
    expect(parsed.ok).toBe(false);
    if (!parsed.ok) {
      expect(parsed.problem).toBe(problem);
      expect(parsed.error).not.toBe("");
    }
  });

  it("names the duplicated artifact", () => {
    const parsed = parseCombination(["AEGIS", "AEGIS"]);
    expect(!parsed.ok && parsed.error).toBe("THE AEGIS is in the combination more than once.");
  });
});

describe("compatibility information", () => {
  it("describes what each artifact asks of a combination", () => {
    expect(compatibilityNotes("GAUNTLET")).toEqual(["Required in every combination."]);
    expect(compatibilityNotes("REACTOR")).toEqual(["Needs THE AEGIS."]);
    expect(compatibilityNotes("CHRONOS")).toEqual(["Needs THE AEGIS."]);
    expect(compatibilityNotes("SINGULARITY")).toEqual([
      "Needs THE AEGIS, THE CHRONOS, THE PRISM or THE REACTOR as well.",
    ]);
    expect(compatibilityNotes("AEGIS")).toEqual([]);
    expect(compatibilityNotes("PRISM")).toEqual([]);
  });

  it("summarises every rule in one sentence", () => {
    expect(COMPATIBILITY_RULES.map(ruleSummary)).toEqual([
      "Every combination needs THE GAUNTLET.",
      "THE REACTOR needs THE AEGIS.",
      "THE CHRONOS needs THE AEGIS.",
      "THE SINGULARITY needs THE AEGIS, THE CHRONOS, THE PRISM or THE REACTOR.",
    ]);
  });

  it("joins names for people", () => {
    expect(joinNames(["AEGIS"], "and")).toBe("THE AEGIS");
    expect(joinNames(["AEGIS", "PRISM"], "or")).toBe("THE AEGIS or THE PRISM");
  });
});
