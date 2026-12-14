/** Stable artifact keys. Stored in `InventoryItem.artifactKey` (Prisma), so never rename one. */
export const ARTIFACT_KEYS = ["GAUNTLET", "AEGIS", "CHRONOS", "PRISM", "REACTOR", "SINGULARITY"] as const;

export type ArtifactKey = (typeof ARTIFACT_KEYS)[number];

export function isArtifactKey(value: unknown): value is ArtifactKey {
  return typeof value === "string" && (ARTIFACT_KEYS as readonly string[]).includes(value);
}

/**
 * How far an artifact's software module is built.
 * - "in-development": the module exists but its function is not usable yet.
 * - "available": the function can be used in the app.
 */
export type ArtifactModuleStatus = "in-development" | "available";

/**
 * The common interface every artifact's software module implements.
 * A module's status switches to "available" only once its behaviour (risk checks,
 * allocation rules, workflows, ...) actually works.
 */
export interface ArtifactModule {
  /** Which artifact this module belongs to. */
  readonly key: ArtifactKey;
  readonly status: ArtifactModuleStatus;
  /** What the module will handle, in plain words (shown to developers, not a promise to users). */
  readonly scope: readonly string[];
}
