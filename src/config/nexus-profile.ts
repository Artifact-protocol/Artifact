/**
 * Operator computational profile: the six attributes of the ARTIFACT NEXUS paper (Part 04), word for word, each read
 * from a limit ARTIFACT enforces today. An attribute without such a limit shows
 * NOT_AVAILABLE_YET, never a number. Texts must never promise returns.
 */

export const PROFILE_ATTRIBUTE_KEYS = [
  "COMPUTE_POWER",
  "PARALLEL_CAPACITY",
  "SIMULATION_DEPTH",
  "NEURAL_CAPACITY",
  "EXECUTION_SLOTS",
  "OPTIMIZATION_BUDGET",
] as const;

export type ProfileAttributeKey = (typeof PROFILE_ATTRIBUTE_KEYS)[number];

/** Attribute names and descriptions from the ARTIFACT NEXUS paper (Part 04) (checked by test). */
export const PROFILE_ATTRIBUTES: Record<ProfileAttributeKey, { name: string; description: string }> = {
  COMPUTE_POWER: { name: "COMPUTE POWER", description: "Available computational capacity." },
  PARALLEL_CAPACITY: { name: "PARALLEL CAPACITY", description: "Maximum number of simultaneous simulations." },
  SIMULATION_DEPTH: { name: "SIMULATION DEPTH", description: "Maximum supported simulation complexity." },
  NEURAL_CAPACITY: { name: "NEURAL CAPACITY", description: "Available AI inference resources." },
  EXECUTION_SLOTS: { name: "EXECUTION SLOTS", description: "Maximum number of concurrently active financial machines." },
  OPTIMIZATION_BUDGET: { name: "OPTIMIZATION BUDGET", description: "Available resources for strategy optimization." },
};

/** The attributes that have no backend limit per Operator yet. */
export const PROFILE_NOT_AVAILABLE: readonly ProfileAttributeKey[] = ["COMPUTE_POWER", "NEURAL_CAPACITY"];

export const NOT_AVAILABLE_YET = "Not available yet";

export const PROFILE_TITLE = "Computational profile · NEXUS";

export const PROFILE_HELP =
  "Your computational profile reflects the capabilities available to your Operator. Every value is a limit ARTIFACT enforces today; it follows your $ARTF access level.";

export const PROFILE_NOTES = [
  "Not available yet: there is no per-Operator limit for this resource yet. Compute capacity and AI inference are planned NEXUS features.",
  "Attributes may change as Computational Equipment is introduced (planned).",
  "A higher computational profile does not guarantee better financial outcomes.",
] as const;
