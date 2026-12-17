import { getAsset, REACTOR_HOLDING, type HoldingKey } from "@/config/assets";
import type { ArtifactKey } from "@/artifacts/module";
import { getArtifact, MODULE_STATUS_LABEL } from "@/config/artifacts";
import { AUTOMATION_INFRASTRUCTURE, CHRONOS_LIMITED_LABEL, CHRONOS_LIMITED_NOTE } from "@/config/chronos";
import { activeNetworkKey, type NetworkKey } from "@/config/networks";
import { REACTOR_STATUS_LABEL, REACTOR_UNAVAILABLE_NOTE, YIELD_INTEGRATIONS, type YieldIntegration } from "@/config/reactor";

/** The yield integration on a network, or null when none is supported. */
export function yieldIntegration(network: NetworkKey = activeNetworkKey): YieldIntegration | null {
  return YIELD_INTEGRATIONS[network];
}

/**
 * Whether an artifact can be activated (added to a configuration) on a network. Only THE REACTOR depends on an
 * outside integration; every other artifact can always be activated.
 */
export function canActivate(key: ArtifactKey, network: NetworkKey = activeNetworkKey): boolean {
  return key !== "REACTOR" || yieldIntegration(network) !== null;
}

/** The artifacts in a list that cannot be activated on a network, in the list's order. */
export function inactiveArtifacts(artifacts: readonly ArtifactKey[], network: NetworkKey = activeNetworkKey): ArtifactKey[] {
  return artifacts.filter((key) => !canActivate(key, network));
}

/** Why a combination cannot be saved because of artifacts that cannot be activated; null when all can. */
export function activationError(artifacts: readonly ArtifactKey[], network: NetworkKey = activeNetworkKey): string | null {
  const inactive = inactiveArtifacts(artifacts, network);
  if (inactive.length === 0) return null;
  const names = inactive.map((key) => getArtifact(key).name).join(", ");
  return `Remove ${names}. ${REACTOR_UNAVAILABLE_NOTE}`;
}

/** The status shown on an artifact card: "Integration not yet available" when it cannot be activated. */
export function artifactStatusLabel(key: ArtifactKey, network: NetworkKey = activeNetworkKey): string {
  if (!canActivate(key, network)) return REACTOR_STATUS_LABEL;
  if (artifactLimitNote(key, network)) return CHRONOS_LIMITED_LABEL;
  return MODULE_STATUS_LABEL[getArtifact(key).module.status];
}

/**
 * What an artifact that can be activated still cannot do on a network, or null: THE CHRONOS without supported
 * automation infrastructure only marks Machines Due, so its card says "Limited · reminders only".
 */
export function artifactLimitNote(key: ArtifactKey, network: NetworkKey = activeNetworkKey): string | null {
  return key === "CHRONOS" && AUTOMATION_INFRASTRUCTURE[network] === null ? CHRONOS_LIMITED_NOTE : null;
}

/** Decimals of a holding: an asset's, or the vault's shares for REACTOR (18 when there is no integration). */
export function holdingDecimals(key: HoldingKey, network: NetworkKey = activeNetworkKey): number {
  if (key === REACTOR_HOLDING) return yieldIntegration(network)?.shareDecimals ?? 18;
  return getAsset(key, network).decimals;
}
