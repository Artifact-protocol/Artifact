import type { ArtifactKey } from "@/artifacts/module";
import { getArtifact, MODULE_STATUS_LABEL } from "@/config/artifacts";
import { activeNetworkKey, type NetworkKey } from "@/config/networks";
import { REACTOR_STATUS_LABEL, REACTOR_UNAVAILABLE_NOTE, YIELD_INTEGRATIONS } from "@/config/reactor";

/** The yield integration on a network, or null when none is supported. */
export function yieldIntegration(network: NetworkKey = activeNetworkKey): { name: string } | null {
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
  return canActivate(key, network) ? MODULE_STATUS_LABEL[getArtifact(key).module.status] : REACTOR_STATUS_LABEL;
}
