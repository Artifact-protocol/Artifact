import { ACCESS_LEVELS, type AccessLevel } from "@/config/access";
import { ECHO_REALITY_KINDS, EVALUATION_LENGTH_MS } from "@/config/echo";
import {
  NOT_AVAILABLE_YET,
  PROFILE_ATTRIBUTE_KEYS,
  PROFILE_ATTRIBUTES,
  PROFILE_NOT_AVAILABLE,
  type ProfileAttributeKey,
} from "@/config/nexus-profile";
import { ANNEALING } from "@/config/singularity";
import { advancedToolsLevel, type AccessView } from "@/lib/access";

/**
 * The value of one attribute: a limit with its current use, a limit as text, or "Not available yet".
 * Each value is the limit the server enforces: see computationalProfile.
 */
export type ProfileValue =
  | { kind: "usage"; used: number; max: number; unit: string }
  | { kind: "text"; text: string }
  | { kind: "not-available"; text: string };

export type ProfileAttribute = { key: ProfileAttributeKey; name: string; description: string; value: ProfileValue };

export type ProfileInput = {
  level: AccessLevel;
  usage: { activeConfigurations: number; runningEchoes: number };
  /** All access levels, to name the one that unlocks THE SINGULARITY. */
  levels?: readonly AccessLevel[];
};

/** What GET /api/access returns: the $ARTF access view with the computational profile. */
export type AccessOverview = AccessView & { profile: ProfileAttribute[] };

const DAY_MS = 24 * 60 * 60 * 1000;

/** How many realities one Quantum Echo set has (Original + four alternatives). */
export const REALITIES_PER_ECHO = ECHO_REALITY_KINDS.length;

/** The evaluation period of a Quantum Echo set, in whole days. */
export const EVALUATION_DAYS = Math.round(EVALUATION_LENGTH_MS / DAY_MS);

/**
 * The Operator's computational profile (ARTIFACT NEXUS paper, Part 04) from the limits the server enforces:
 * EXECUTION SLOTS = active Machines (activeConfigurationBlocker); PARALLEL CAPACITY = Quantum Echo evaluations at
 * the same time (echoCapacityBlocker); SIMULATION DEPTH = realities per Echo, evaluation period and artifacts per
 * Machine (artifactCountBlocker); OPTIMIZATION BUDGET = THE SINGULARITY's annealing iterations per request, only
 * with the advanced-tools right (403 without it). COMPUTE POWER and NEURAL CAPACITY have no limit yet.
 */
export function computationalProfile(input: ProfileInput): ProfileAttribute[] {
  const { level, usage } = input;
  const unlock = advancedToolsLevel(input.levels ?? ACCESS_LEVELS);
  const values: Record<ProfileAttributeKey, ProfileValue> = {
    COMPUTE_POWER: { kind: "not-available", text: NOT_AVAILABLE_YET },
    NEURAL_CAPACITY: { kind: "not-available", text: NOT_AVAILABLE_YET },
    PARALLEL_CAPACITY: {
      kind: "usage",
      used: usage.runningEchoes,
      max: level.maxRunningEchoes,
      unit: "Quantum Echo evaluations at the same time",
    },
    EXECUTION_SLOTS: {
      kind: "usage",
      used: usage.activeConfigurations,
      max: level.maxActiveConfigurations,
      unit: "active Machines at the same time",
    },
    SIMULATION_DEPTH: {
      kind: "text",
      text: `${REALITIES_PER_ECHO} realities per Echo · ${EVALUATION_DAYS}-day evaluation · Machines of up to ${level.maxArtifactsPerConfiguration} artifacts`,
    },
    OPTIMIZATION_BUDGET: level.advancedTools
      ? { kind: "text", text: `THE SINGULARITY · ${ANNEALING.iterations.toLocaleString("en-US")} annealing iterations per request` }
      : { kind: "text", text: unlock ? `Not included (needs ${unlock.name})` : "Not included" },
  };
  return PROFILE_ATTRIBUTE_KEYS.map((key) => {
    const value = PROFILE_NOT_AVAILABLE.includes(key) ? { kind: "not-available" as const, text: NOT_AVAILABLE_YET } : values[key];
    return { key, ...PROFILE_ATTRIBUTES[key], value };
  });
}
