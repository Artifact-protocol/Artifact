import type { ArtifactKey } from "@/artifacts/module";
import { ACTIVE_STATUS_ORDER, type ActiveStatusKey } from "@/config/active-configurations";
import { activeNetworkKey, type NetworkKey } from "@/config/networks";
import type { ChronosState } from "@/lib/chronos";
import type { ConfigurationView } from "@/lib/configuration";
import { inactiveArtifacts } from "@/lib/reactor";

/** Active financial configurations: pure logic. */

type Activatable = Pick<ConfigurationView, "artifacts" | "capital" | "objective">;

/**
 * Why a saved configuration cannot be activated yet, or null when it can. Configurations saved by older versions may
 * miss artifacts, capital or an objective; they must be completed in Quantum Forge first.
 */
export function activationBlocker(config: Activatable): string | null {
  const missing: string[] = [];
  if (!config.artifacts || config.artifacts.length === 0) missing.push("artifacts");
  if (!config.capital) missing.push("capital");
  if (!config.objective) missing.push("an objective");
  if (missing.length === 0) return null;
  const list = missing.length === 1 ? missing[0] : `${missing.slice(0, -1).join(", ")} and ${missing[missing.length - 1]}`;
  return `This Machine has no ${list} yet. Edit it in Quantum Forge before you activate it.`;
}

/** Reads the body of POST /api/configurations/[id]/activation: { active: true | false }. */
export function parseActivation(body: unknown): boolean | null {
  if (!body || typeof body !== "object") return null;
  const active = (body as { active?: unknown }).active;
  return typeof active === "boolean" ? active : null;
}

/** THE CHRONOS status of one configuration, as GET /api/chronos returns it (only what the panel needs). */
export type ChronosStatusInput = { state: ChronosState; nextAt: string | null };

export type ActiveStatus = {
  key: ActiveStatusKey;
  /** Next THE CHRONOS schedule occurrence (ISO) while waiting, else null. */
  nextAt: string | null;
  /** Artifacts in the configuration that cannot be activated on this network (THE REACTOR). */
  partlyInactive: ArtifactKey[];
  lastExecution: ConfigurationView["lastExecution"];
};

/**
 * The main status of an active configuration. With THE CHRONOS settings it follows THE CHRONOS (Due, waiting, or a
 * permission to approve); without them it is ready to review. `chronos` undefined = THE CHRONOS not read yet.
 */
export function activeStatus(
  config: ConfigurationView,
  chronos: ChronosStatusInput | undefined,
  network: NetworkKey = activeNetworkKey,
): ActiveStatus {
  let key: ActiveStatusKey;
  let nextAt: string | null = null;
  if (!config.chronos) key = "ready";
  else if (!chronos) key = "checking";
  else {
    switch (chronos.state) {
      case "due":
        key = "due";
        break;
      case "waiting":
        key = "waiting";
        nextAt = chronos.nextAt;
        break;
      case "permission-needed":
        key = "permission-needed";
        break;
      case "inactive":
        key = "permission-ended";
        break;
      case "deactivated":
        // Only while the activation is still on its way to THE CHRONOS (it is checked every minute).
        key = "checking";
        break;
    }
  }
  return {
    key,
    nextAt,
    partlyInactive: inactiveArtifacts(config.artifacts ?? [], network),
    lastExecution: config.lastExecution,
  };
}

export type ActiveEntry = { configuration: ConfigurationView; status: ActiveStatus };

/**
 * Every active configuration with its status: the most urgent status first (Due, then permissions to approve,
 * waiting, ready), then the most recently activated first.
 */
export function activeEntries(
  configurations: readonly ConfigurationView[],
  /** THE CHRONOS status per configuration id; null or a missing id = not read yet ("checking"). */
  chronosById: ReadonlyMap<string, ChronosStatusInput> | null,
  network: NetworkKey = activeNetworkKey,
): ActiveEntry[] {
  return configurations
    .filter((c) => c.activatedAt !== null)
    .map((c) => ({
      configuration: c,
      status: activeStatus(c, chronosById?.get(c.id), network),
    }))
    .sort(
      (a, b) =>
        ACTIVE_STATUS_ORDER.indexOf(a.status.key) - ACTIVE_STATUS_ORDER.indexOf(b.status.key) ||
        (b.configuration.activatedAt ?? "").localeCompare(a.configuration.activatedAt ?? ""),
    );
}
