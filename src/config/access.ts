import type { Address } from "viem";
import type { NetworkKey } from "./networks";

/**
 * $ARTF-based Operator access levels. The ONLY place for the levels, what each one changes, the token address
 * per network and the texts.
 *
 * the ARTIFACT whitepaper: "Holding $ARTF can unlock advanced Operator access levels. Different access levels may provide
 * expanded equipment slots, additional saved configurations, higher automation limits, and access to advanced
 * financial tools." and "Exact holding requirements ... will be finalized after technical and economic testing."
 * So every number below is PROVISIONAL:
 * - the holding thresholds are a server setting (ARTIFACT_ACCESS_THRESHOLDS in .env.local), never fixed in code;
 * - what each level gives is listed once in ACCESS_LEVELS.
 *
 * The balance is read on-chain by the server (cached ACCESS_BALANCE_CACHE_MS). When it drops below a threshold,
 * nothing already there is removed (saved configurations, CHRONOS permissions, equipped artifacts stay), but nothing
 * new can be added above the lower level's limits until the balance is back.
 */

export type AccessLevel = {
  /** 0 = Base. Stable: never renumber. */
  level: number;
  name: string;
  /** Equipment slots added on top of the base slots (ARTIFACT_EQUIPMENT_SLOTS). */
  extraSlots: number;
  /** Most financial configurations an Operator can have saved (creating a new one is refused at the limit). */
  maxSavedConfigurations: number;
  /** Most configurations with an active THE CHRONOS permission at the same time. */
  maxChronosPermissions: number;
  /** Most runs one THE CHRONOS permission may allow. */
  maxRunsPerPermission: number;
  /**
   * Access to the premium configuration tools: THE SINGULARITY optimizer in Quantum Forge
   * ("Suggest with THE SINGULARITY") and "Apply to draft" in Quantum Echo Insights. Templates and batching are for all.
   */
  advancedTools: boolean;
  /** Financial machines: most configurations that can be active at the same time. */
  maxActiveConfigurations: number;
  /** Advanced artifact combinations: most artifacts in one configuration. At least 4 (templates need 4). */
  maxArtifactsPerConfiguration: number;
  /** Quantum Echo simulation capacity: most active configurations whose Echo is evaluated at the same time. */
  maxRunningEchoes: number;
  /**
   * Quantum Echo on-demand runs (historical backtests and price scenarios together,
   * provisional): most runs per Operator in any rolling hour, counted from the recorded NEXUS compute jobs.
   */
  maxOnDemandRunsPerHour: number;
};

export const ACCESS_LEVELS: readonly AccessLevel[] = [
  { level: 0, name: "Base", extraSlots: 0, maxSavedConfigurations: 5, maxChronosPermissions: 1, maxRunsPerPermission: 10, advancedTools: false, maxActiveConfigurations: 2, maxArtifactsPerConfiguration: 4, maxRunningEchoes: 1, maxOnDemandRunsPerHour: 10 },
  { level: 1, name: "Level 1", extraSlots: 1, maxSavedConfigurations: 10, maxChronosPermissions: 3, maxRunsPerPermission: 25, advancedTools: true, maxActiveConfigurations: 4, maxArtifactsPerConfiguration: 5, maxRunningEchoes: 3, maxOnDemandRunsPerHour: 30 },
  { level: 2, name: "Level 2", extraSlots: 2, maxSavedConfigurations: 20, maxChronosPermissions: 6, maxRunsPerPermission: 50, advancedTools: true, maxActiveConfigurations: 8, maxArtifactsPerConfiguration: 6, maxRunningEchoes: 6, maxOnDemandRunsPerHour: 60 },
  { level: 3, name: "Level 3", extraSlots: 3, maxSavedConfigurations: 50, maxChronosPermissions: 12, maxRunsPerPermission: 100, advancedTools: true, maxActiveConfigurations: 16, maxArtifactsPerConfiguration: 6, maxRunningEchoes: 12, maxOnDemandRunsPerHour: 120 },
];

/**
 * Advanced Simulation Access on a network without $ARTF: simulation-only tools are not
 * locked behind a token nobody can hold there. Base access then also gets the advanced tools (THE SINGULARITY and
 * "Apply to draft") and as many Quantum Echo evaluations at the same time as Level 1. None of it touches funds.
 * Once $ARTF exists on the network the normal levels apply again; nothing already running is stopped.
 */
export const NO_TOKEN_BASE_ACCESS = { advancedTools: true, maxRunningEchoes: 3 } as const;

/**
 * Holding needed for Level 1, 2, 3 (whole $ARTF, decimals allowed), used when ARTIFACT_ACCESS_THRESHOLDS is empty.
 * Provisional testnet values.
 */
export const DEFAULT_ACCESS_THRESHOLDS = ["1000", "10000", "100000"] as const;

/** The $ARTF token per network; null = not deployed there (mainnet only with the mainnet token launch). */
export type ArtfToken = { address: Address; decimals: number; symbol: string };
export const ARTF_TOKEN: Record<NetworkKey, ArtfToken | null> = {
  testnet: { address: "0x4F718369C2935d6Ce3F506f229963f1FE7f870f0", decimals: 18, symbol: "ARTF" },
  mainnet: null,
};

/** How long a balance read from the chain is reused before reading again. */
export const ACCESS_BALANCE_CACHE_MS = 60_000;

/** Texts. They must never promise profit or returns. */
export const ACCESS_HELP =
  "Holding $ARTF in this wallet can unlock higher Operator access levels: more equipment slots, more saved and active Machines, more artifacts in one Machine, more Quantum Echo evaluations at the same time, higher THE CHRONOS limits and access to advanced financial tools.";
export const ACCESS_PROVISIONAL_NOTE =
  "Provisional values for testing. Exact holding requirements will be finalized after technical and economic testing.";
export const ACCESS_NO_RETURNS_NOTE =
  "$ARTF only changes access limits. Token ownership does not guarantee financial returns.";
export const ACCESS_DROP_NOTE =
  "If your balance falls below a level, nothing you already have is removed, but you cannot add more above the lower level's limits until your balance is back.";
export const ACCESS_UNAVAILABLE_NOTE = "$ARTF is not available on this network yet, so every Operator has Base access.";
/** The Dashboard's level line on a network without $ARTF (there is no next level to reach). */
export const ACCESS_UNAVAILABLE_SHORT = "$ARTF not available on this network yet";
/** Shown with the access levels on a network without $ARTF (NO_TOKEN_BASE_ACCESS). */
export const NO_TOKEN_SIMULATION_NOTE =
  "$ARTF is not on this network yet, so Base access here also includes the simulation tools: THE SINGULARITY optimizer, \"Apply to draft\" in Quantum Echo Insights, and 3 Quantum Echo evaluations at the same time. These tools only simulate and never touch your funds. When $ARTF is available here, the normal access levels apply again. Nothing already running is stopped.";
export const ACCESS_READ_ERROR_NOTE = "Could not read your $ARTF balance right now, so Base access applies until it can be read.";
export const ACCESS_STALE_NOTE = "Could not read your $ARTF balance right now; showing the last balance read.";
export const ADVANCED_TOOLS_NOTE =
  "Advanced financial tools: THE SINGULARITY optimizer in Quantum Forge and \"Apply to draft\" in Quantum Echo Insights. Templates and transaction batching are available at every level.";
/** Shown in place of a premium tool when the Operator's level does not include advanced tools. */
export const ADVANCED_TOOL_LOCKED_NOTE =
  "Requires an access level that includes advanced financial tools. Hold more $ARTF in this wallet to unlock it.";
export const ECHO_CAPACITY_NOTE =
  "Quantum Echo capacity counts active Machines whose Echo evaluation period has not ended yet. It frees up when a period ends or the Machine is deactivated.";
export const TESTNET_TOKEN_NOTE = "Testnet $ARTF has no value.";
/**
 * Testnet $ARTF is not handed out to visitors (no faucet, no request
 * form). Shown in the access panel on testnet only; the getting-started guide says the same.
 */
export const TESTNET_NOT_DISTRIBUTED_NOTE =
  "Testnet $ARTF is not handed out to visitors, so most testnet Operators have Base access. Base access already lets you build, activate and authorize Machines; THE SINGULARITY optimizer and the higher limits need a higher access level.";
