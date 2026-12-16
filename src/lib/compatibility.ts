import { ARTIFACT_KEYS, isArtifactKey, type ArtifactKey } from "@/artifacts/module";
import { getArtifact } from "@/config/artifacts";
import {
  COMPATIBILITY_RULES,
  MAX_COMBINATION_SIZE,
  type CompatibilityRule,
  type CompatibilityRuleId,
} from "@/config/compatibility";

/** Problems with the list itself, found before the rules are checked. */
export type CombinationProblem = "EMPTY" | "NOT_A_LIST" | "UNKNOWN_ARTIFACT" | "DUPLICATE_ARTIFACT" | "TOO_MANY";

/** One broken rule, with the reason shown to the person. */
export type CompatibilityIssue = {
  rule: CompatibilityRuleId;
  /** The artifact the rule is about, or null for a rule that applies to every combination. */
  artifact: ArtifactKey | null;
  /** Artifacts that would fix the issue (all of them, or any one of them; see `needs`). */
  missing: ArtifactKey[];
  needs: "all" | "one";
  message: string;
};

export type CompatibilityResult = {
  compatible: boolean;
  /** The combination in Genesis Collection order. */
  artifacts: ArtifactKey[];
  issues: CompatibilityIssue[];
};

/** Body of POST /api/compatibility. */
export type CompatibilityRequest = { artifacts: ArtifactKey[] };

export type ParsedCombination =
  | { ok: true; artifacts: ArtifactKey[] }
  | { ok: false; problem: CombinationProblem; error: string };

function displayName(key: ArtifactKey): string {
  return getArtifact(key).name;
}

/** "THE AEGIS", "THE AEGIS and THE PRISM", "THE AEGIS, THE PRISM or THE REACTOR". */
export function joinNames(keys: readonly ArtifactKey[], word: "and" | "or"): string {
  const names = keys.map(displayName);
  if (names.length <= 1) return names.join("");
  return `${names.slice(0, -1).join(", ")} ${word} ${names[names.length - 1]}`;
}

/** Sorts keys into Genesis Collection order (01 to 06). */
export function inGenesisOrder(keys: Iterable<ArtifactKey>): ArtifactKey[] {
  const set = new Set(keys);
  return ARTIFACT_KEYS.filter((key) => set.has(key));
}

/** Reads a list of artifact keys sent by a browser: known keys only, each once, at least one. */
export function parseCombination(raw: unknown): ParsedCombination {
  if (!Array.isArray(raw)) {
    return { ok: false, problem: "NOT_A_LIST", error: "Send the artifacts as a list of artifact keys." };
  }
  if (raw.length === 0) {
    return { ok: false, problem: "EMPTY", error: "Choose at least one artifact." };
  }
  if (raw.length > MAX_COMBINATION_SIZE) {
    return {
      ok: false,
      problem: "TOO_MANY",
      error: `A combination holds at most ${MAX_COMBINATION_SIZE} artifacts.`,
    };
  }
  const seen = new Set<ArtifactKey>();
  for (const value of raw) {
    if (!isArtifactKey(value)) {
      return { ok: false, problem: "UNKNOWN_ARTIFACT", error: "One of the artifacts is not a Genesis artifact." };
    }
    if (seen.has(value)) {
      return {
        ok: false,
        problem: "DUPLICATE_ARTIFACT",
        error: `${displayName(value)} is in the combination more than once.`,
      };
    }
    seen.add(value);
  }
  return { ok: true, artifacts: inGenesisOrder(seen) };
}

function issueFor(rule: CompatibilityRule, present: ReadonlySet<ArtifactKey>): CompatibilityIssue | null {
  if (rule.appliesTo !== "ANY" && !present.has(rule.appliesTo)) return null;
  const artifact = rule.appliesTo === "ANY" ? null : rule.appliesTo;
  const subject = artifact ? displayName(artifact) : "Every combination";

  if (rule.requiresAllOf) {
    const missing = rule.requiresAllOf.filter((key) => !present.has(key));
    if (missing.length > 0) {
      return {
        rule: rule.id,
        artifact,
        missing,
        needs: "all",
        message: `${subject} needs ${joinNames(missing, "and")}. ${rule.reason}`,
      };
    }
  }
  if (rule.requiresOneOf) {
    const options = rule.requiresOneOf.filter((key) => key !== artifact);
    if (!options.some((key) => present.has(key))) {
      return {
        rule: rule.id,
        artifact,
        missing: [...options],
        needs: "one",
        message: `${subject} needs ${joinNames(options, "or")}. ${rule.reason}`,
      };
    }
  }
  return null;
}

/**
 * Checks a combination of distinct artifacts against every compatibility rule.
 * Returns all broken rules at once, so the person can fix them together.
 */
export function checkCompatibility(artifacts: readonly ArtifactKey[]): CompatibilityResult {
  const ordered = inGenesisOrder(artifacts);
  const present = new Set(ordered);
  const issues = COMPATIBILITY_RULES.flatMap((rule) => {
    const issue = issueFor(rule, present);
    return issue ? [issue] : [];
  });
  return { compatible: ordered.length > 0 && issues.length === 0, artifacts: ordered, issues };
}

/** What one artifact asks of a combination, in plain words (shown on each artifact card). */
export function compatibilityNotes(key: ArtifactKey): string[] {
  return COMPATIBILITY_RULES.flatMap((rule) => {
    if (rule.appliesTo === "ANY") {
      return rule.requiresAllOf?.includes(key) ? ["Required in every combination."] : [];
    }
    if (rule.appliesTo !== key) return [];
    const notes: string[] = [];
    if (rule.requiresAllOf) notes.push(`Needs ${joinNames(rule.requiresAllOf, "and")}.`);
    if (rule.requiresOneOf) notes.push(`Needs ${joinNames(rule.requiresOneOf, "or")} as well.`);
    return notes;
  });
}

/** Every rule as one sentence, for the rules list in the UI. */
export function ruleSummary(rule: CompatibilityRule): string {
  const subject = rule.appliesTo === "ANY" ? "Every combination" : displayName(rule.appliesTo);
  const parts: string[] = [];
  if (rule.requiresAllOf) parts.push(`needs ${joinNames(rule.requiresAllOf, "and")}`);
  if (rule.requiresOneOf) parts.push(`needs ${joinNames(rule.requiresOneOf, "or")}`);
  return `${subject} ${parts.join(" and ")}.`;
}
