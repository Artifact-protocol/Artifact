import { formatUnits, parseUnits } from "viem";
import { ACCESS_LEVELS, DEFAULT_ACCESS_THRESHOLDS, NO_TOKEN_BASE_ACCESS, type AccessLevel } from "@/config/access";
import { MAX_EQUIPMENT_SLOTS } from "@/config/equipment";

/** $ARTF-based Operator access levels: pure logic, no chain or database. */

/**
 * Reads ARTIFACT_ACCESS_THRESHOLDS: the holding (in whole $ARTF, decimals allowed) needed for Level 1, 2, 3...,
 * comma-separated, strictly increasing, above 0, one per level above Base. Empty → the provisional defaults.
 * A mistaken value throws instead of silently picking other thresholds.
 */
export function parseThresholds(
  raw: string | undefined,
  decimals: number,
  levels: readonly AccessLevel[] = ACCESS_LEVELS,
): bigint[] {
  const text = raw?.trim();
  const parts = text ? text.split(",").map((p) => p.trim()) : [...DEFAULT_ACCESS_THRESHOLDS];
  const needed = levels.length - 1;
  if (parts.length !== needed) {
    throw new Error(`ARTIFACT_ACCESS_THRESHOLDS needs ${needed} amounts (one per level above Base), got "${raw}"`);
  }
  const pattern = new RegExp(`^\\d+(\\.\\d{1,${decimals}})?$`);
  const values = parts.map((part) => {
    if (!pattern.test(part)) {
      throw new Error(`ARTIFACT_ACCESS_THRESHOLDS: "${part}" is not an $ARTF amount (at most ${decimals} decimals)`);
    }
    return parseUnits(part, decimals);
  });
  values.forEach((value, i) => {
    if (value <= BigInt(0)) throw new Error("ARTIFACT_ACCESS_THRESHOLDS: every amount must be above 0");
    if (i > 0 && value <= values[i - 1]) {
      throw new Error("ARTIFACT_ACCESS_THRESHOLDS: amounts must increase from level to level");
    }
  });
  return values;
}

/**
 * The access levels that apply on a network (Advanced Simulation Access): with $ARTF
 * deployed there, the levels as configured; without it, Base also gets the simulation tools of NO_TOKEN_BASE_ACCESS
 * (never fewer than it already has). Server checks read the levels from here through the access context.
 */
export function accessLevelsFor(tokenAvailable: boolean, levels: readonly AccessLevel[] = ACCESS_LEVELS): readonly AccessLevel[] {
  if (tokenAvailable) return levels;
  return levels.map((l, i) =>
    i === 0
      ? {
          ...l,
          advancedTools: l.advancedTools || NO_TOKEN_BASE_ACCESS.advancedTools,
          maxRunningEchoes: Math.max(l.maxRunningEchoes, NO_TOKEN_BASE_ACCESS.maxRunningEchoes),
        }
      : l,
  );
}

/** The highest level whose threshold the balance reaches (thresholds[i] unlocks level i + 1). */
export function levelFor(balance: bigint, thresholds: readonly bigint[], levels: readonly AccessLevel[] = ACCESS_LEVELS): AccessLevel {
  let index = 0;
  thresholds.forEach((threshold, i) => {
    if (balance >= threshold) index = i + 1;
  });
  return levels[Math.min(index, levels.length - 1)];
}

/** Equipment slots the Operator may use: base slots plus the level's extra slots, at most MAX_EQUIPMENT_SLOTS. */
export function slotsFor(baseSlots: number, level: AccessLevel): number {
  return Math.min(baseSlots + level.extraSlots, MAX_EQUIPMENT_SLOTS);
}

/**
 * Slots whose artifacts are never unequipped automatically: the most any level can give. When the level drops,
 * artifacts in slots above the new level's count stay equipped (keep, block new).
 */
export function keptSlotsFor(baseSlots: number, levels: readonly AccessLevel[] = ACCESS_LEVELS): number {
  return Math.min(baseSlots + Math.max(...levels.map((l) => l.extraSlots)), MAX_EQUIPMENT_SLOTS);
}

/** Refusal text when a new configuration would go above the level's limit, else null. Editing is never limited. */
export function savedConfigurationBlocker(savedCount: number, level: AccessLevel): string | null {
  if (savedCount < level.maxSavedConfigurations) return null;
  return `${level.name} access allows ${level.maxSavedConfigurations} saved Machines and you have ${savedCount}. Hold more $ARTF for a higher access level, or edit an existing Machine instead.`;
}

/**
 * Refusal text when approving a THE CHRONOS permission would go above the level's limits, else null.
 * `otherActive` = active permissions of the Operator's OTHER configurations (renewing one is never blocked by it).
 */
export function chronosPermissionBlocker(otherActive: number, maxRuns: number, level: AccessLevel): string | null {
  if (otherActive >= level.maxChronosPermissions) {
    return `${level.name} access allows ${level.maxChronosPermissions} active THE CHRONOS ${level.maxChronosPermissions === 1 ? "permission" : "permissions"} and you have ${otherActive}. Revoke one first, or hold more $ARTF for a higher access level.`;
  }
  if (maxRuns > level.maxRunsPerPermission) {
    return `${level.name} access allows at most ${level.maxRunsPerPermission} runs per THE CHRONOS permission.`;
  }
  return null;
}

/** An $ARTF decimal string for display: thousands separators, at most 4 decimals (cut, never rounded up). */
export function formatArtf(amount: string): string {
  const [whole, fraction = ""] = amount.split(".");
  const grouped = whole.replace(/\B(?=(\d{3})+(?!\d))/g, ",");
  const cut = fraction.slice(0, 4).replace(/0+$/, "");
  return cut ? `${grouped}.${cut}` : grouped;
}

/**
 * Whether the level gives access to advanced financial tools: THE SINGULARITY optimizer and Quantum Echo Insights
 * "Apply to draft".
 */
export function canUseAdvancedTools(level: AccessLevel): boolean {
  return level.advancedTools;
}

/** The lowest level that includes advanced financial tools, or null when none does. */
export function advancedToolsLevel(levels: readonly AccessLevel[] = ACCESS_LEVELS): AccessLevel | null {
  return levels.find((l) => l.advancedTools) ?? null;
}

/**
 * Refusal text when activating one more configuration (financial machine) would go above the level's limit,
 * else null. `otherActive` = the Operator's OTHER active configurations. Deactivating is never limited, and
 * configurations already active stay active when the level drops.
 */
export function activeConfigurationBlocker(otherActive: number, level: AccessLevel): string | null {
  if (otherActive < level.maxActiveConfigurations) return null;
  return `${level.name} access allows ${level.maxActiveConfigurations} active ${level.maxActiveConfigurations === 1 ? "Machine" : "Machines"} and you have ${otherActive}. Deactivate one first, or hold more $ARTF for a higher access level.`;
}

/**
 * Refusal text when a configuration would hold more artifacts than the level allows (advanced artifact
 * combinations), else null. `previousCount` = the artifacts the configuration already had when it is edited:
 * an edit that does not add artifacts above that is always allowed, so nothing breaks when the level drops.
 */
export function artifactCountBlocker(count: number, previousCount: number | null, level: AccessLevel): string | null {
  if (count <= level.maxArtifactsPerConfiguration) return null;
  if (previousCount !== null && count <= previousCount) return null;
  return `${level.name} access allows up to ${level.maxArtifactsPerConfiguration} artifacts in one Machine. Remove an artifact, or hold more $ARTF for a higher access level.`;
}

/**
 * Whether the configuration's artifact list can grow by one more (for the Forge vault): below the level's limit, or
 * below what the edited configuration already had.
 */
export function canAddArtifact(count: number, previousCount: number | null, level: AccessLevel): boolean {
  return artifactCountBlocker(count + 1, previousCount, level) === null;
}

/**
 * Refusal text when recording one more Quantum Echo would go above the level's simulation capacity, else null.
 * `running` = the Operator's other active configurations whose newest Echo evaluation period has not ended yet.
 * The configuration is still activated; only its Echo is not recorded.
 */
export function echoCapacityBlocker(running: number, level: AccessLevel): string | null {
  if (running < level.maxRunningEchoes) return null;
  return `Quantum Echo was not recorded: ${level.name} access allows ${level.maxRunningEchoes} Echo ${level.maxRunningEchoes === 1 ? "evaluation" : "evaluations"} at the same time and ${running} ${running === 1 ? "is" : "are"} running. The Machine is active. When an evaluation period ends (or you hold more $ARTF), deactivate and activate it again to record its Echo.`;
}

/**
 * Refusal text when one more Quantum Echo on-demand run (backtest or scenario) would go above the level's
 * hourly limit, else null. `used` = the Operator's on-demand runs in the last hour.
 */
export function onDemandRunBlocker(used: number, level: AccessLevel): string | null {
  if (used < level.maxOnDemandRunsPerHour) return null;
  return `${level.name} access allows ${level.maxOnDemandRunsPerHour} on-demand Quantum Echo runs per hour and you have used ${used}. Please try again later.`;
}

/**
 * How many of the given Echo sets count against the simulation capacity at `now`: the newest set of a configuration
 * that is active now, whose evaluation period has not ended yet (sets without one are not evaluated).
 */
export function runningEchoCount(
  sets: readonly { configurationId: string; evaluationEndsAt: Date | null }[],
  activeConfigurationIds: ReadonlySet<string>,
  now: Date,
): number {
  return sets.filter(
    (s) => activeConfigurationIds.has(s.configurationId) && s.evaluationEndsAt !== null && s.evaluationEndsAt.getTime() > now.getTime(),
  ).length;
}

/**
 * Where the balance came from: read now (or from the short cache), the last read kept after a failed read,
 * not readable (Base applies), or no $ARTF token on this network (Base applies).
 */
export type BalanceSource = "chain" | "stale" | "error" | "unavailable";

export type AccessLevelView = AccessLevel & {
  /** Holding needed in $ARTF (decimal string); "0" for Base. */
  threshold: string;
};

export type AccessView = {
  network: string;
  token: { address: string; symbol: string } | null;
  source: BalanceSource;
  /** $ARTF balance (decimal string), or null when it could not be read. */
  balance: string | null;
  balanceReadAt: string | null;
  level: AccessLevelView;
  /** The next level and how much more $ARTF it needs, or null at the top. */
  next: (AccessLevelView & { missing: string }) | null;
  levels: AccessLevelView[];
  limits: {
    slots: number;
    maxSavedConfigurations: number;
    maxChronosPermissions: number;
    maxRunsPerPermission: number;
    advancedTools: boolean;
    maxActiveConfigurations: number;
    maxArtifactsPerConfiguration: number;
    maxRunningEchoes: number;
    maxOnDemandRunsPerHour: number;
  };
  usage: AccessUsage;
};

export type AccessUsage = {
  savedConfigurations: number;
  chronosPermissions: number;
  activeConfigurations: number;
  runningEchoes: number;
};

export type AccessViewInput = {
  network: string;
  token: { address: string; symbol: string; decimals: number } | null;
  source: BalanceSource;
  balance: bigint | null;
  balanceReadAt: Date | null;
  thresholds: readonly bigint[];
  baseSlots: number;
  usage: AccessUsage;
};

/** The level that applies: from the balance, or Base when there is no balance. */
export function effectiveLevel(balance: bigint | null, thresholds: readonly bigint[], levels: readonly AccessLevel[] = ACCESS_LEVELS) {
  return balance === null ? levels[0] : levelFor(balance, thresholds, levels);
}

export function accessView(input: AccessViewInput, levels: readonly AccessLevel[] = ACCESS_LEVELS): AccessView {
  const decimals = input.token?.decimals ?? 18;
  const levelViews = levels.map((l, i): AccessLevelView => ({
    ...l,
    threshold: i === 0 ? "0" : formatUnits(input.thresholds[i - 1], decimals),
  }));
  const current = effectiveLevel(input.balance, input.thresholds, levels);
  const nextIndex = current.level + 1;
  const next =
    nextIndex < levels.length && input.token
      ? {
          ...levelViews[nextIndex],
          missing: formatUnits(input.thresholds[nextIndex - 1] - (input.balance ?? BigInt(0)), decimals),
        }
      : null;
  return {
    network: input.network,
    token: input.token ? { address: input.token.address, symbol: input.token.symbol } : null,
    source: input.source,
    balance: input.balance === null ? null : formatUnits(input.balance, decimals),
    balanceReadAt: input.balanceReadAt?.toISOString() ?? null,
    level: levelViews[current.level],
    next,
    levels: levelViews,
    limits: {
      slots: slotsFor(input.baseSlots, current),
      maxSavedConfigurations: current.maxSavedConfigurations,
      maxChronosPermissions: current.maxChronosPermissions,
      maxRunsPerPermission: current.maxRunsPerPermission,
      advancedTools: current.advancedTools,
      maxActiveConfigurations: current.maxActiveConfigurations,
      maxArtifactsPerConfiguration: current.maxArtifactsPerConfiguration,
      maxRunningEchoes: current.maxRunningEchoes,
      maxOnDemandRunsPerHour: current.maxOnDemandRunsPerHour,
    },
    usage: input.usage,
  };
}
