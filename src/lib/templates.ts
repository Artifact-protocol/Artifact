import type { ArtifactKey } from "@/artifacts/module";
import { getArtifact } from "@/config/artifacts";
import type { AssetKey } from "@/config/assets";
import { COMPATIBILITY_RULES } from "@/config/compatibility";
import { activeNetworkKey, type NetworkKey } from "@/config/networks";
import type { ObjectiveKey } from "@/config/objectives";
import { REACTOR_STATUS_LABEL, REACTOR_UNAVAILABLE_NOTE } from "@/config/reactor";
import { CONFIGURATION_TEMPLATES, type ConfigurationTemplate, type TemplateKey } from "@/config/templates";
import { allocationToInput, type AllocationInput } from "@/lib/allocation";
import type { ChronosInput } from "@/lib/chronos";
import { inGenesisOrder } from "@/lib/compatibility";
import { inactiveArtifacts } from "@/lib/reactor";
import { DEFAULT_RISK_LIMITS_INPUT, type RiskLimitsInput } from "@/lib/risk-limits";
import { vaultStepAssets, type WorkflowStepInput } from "@/lib/workflow";

/** Financial configuration templates: pure logic. */

export function getTemplate(key: TemplateKey): ConfigurationTemplate {
  const template = CONFIGURATION_TEMPLATES.find((t) => t.key === key);
  if (!template) throw new Error(`Unknown template: ${key}`);
  return template;
}

/**
 * The artifacts a combination must also hold under the compatibility rules that name every required artifact
 * (`requiresAllOf`), in Genesis order. Rules that leave a choice (`requiresOneOf`) are never filled in automatically.
 */
export function requiredAdditions(artifacts: readonly ArtifactKey[]): ArtifactKey[] {
  const present = new Set(artifacts);
  const added = new Set<ArtifactKey>();
  let changed = true;
  while (changed) {
    changed = false;
    for (const rule of COMPATIBILITY_RULES) {
      if (rule.appliesTo !== "ANY" && !present.has(rule.appliesTo)) continue;
      for (const key of rule.requiresAllOf ?? []) {
        if (!present.has(key)) {
          present.add(key);
          added.add(key);
          changed = true;
        }
      }
    }
  }
  return inGenesisOrder(added);
}

export type TemplateStatus =
  | { loadable: true }
  | { loadable: false; reason: "locked"; label: string; note: string }
  | { loadable: false; reason: "missing"; label: string; note: string };

/**
 * Whether a template can be loaded. Locked when one of its artifacts cannot be activated on the network (THE REACTOR
 * without an integration), or when the Operator does not hold one of the artifacts the draft would contain.
 */
export function templateStatus(
  template: ConfigurationTemplate,
  owned: Iterable<ArtifactKey>,
  network: NetworkKey = activeNetworkKey,
): TemplateStatus {
  if (inactiveArtifacts(template.artifacts, network).length > 0) {
    return { loadable: false, reason: "locked", label: REACTOR_STATUS_LABEL, note: REACTOR_UNAVAILABLE_NOTE };
  }
  const held = new Set(owned);
  const missing = [...template.artifacts, ...requiredAdditions(template.artifacts)].filter((key) => !held.has(key));
  if (missing.length > 0) {
    const names = inGenesisOrder(missing).map((key) => getArtifact(key).name).join(", ");
    return { loadable: false, reason: "missing", label: "Missing artifacts", note: `You do not hold ${names}.` };
  }
  return { loadable: true };
}

/** What a template puts into the Forge draft. The capital amount is always empty. */
export type TemplateDraft = {
  name: string;
  /** The template's artifacts plus `added`, in Genesis order. */
  artifacts: ArtifactKey[];
  /** Artifacts not in the template's table that the compatibility rules require. */
  added: ArtifactKey[];
  asset: AssetKey;
  amount: "";
  objective: ObjectiveKey;
  riskLimits: RiskLimitsInput;
  allocation: AllocationInput | null;
  workflow: WorkflowStepInput[];
  chronos: ChronosInput | null;
};

/** The next whole hour (UTC) after `nowMs`, as an ISO time: the first run of a template's schedule. */
export function nextWholeHourIso(nowMs: number): string {
  const HOUR_MS = 3_600_000;
  return new Date((Math.floor(nowMs / HOUR_MS) + 1) * HOUR_MS).toISOString();
}

/** Builds the draft for a template. Loading replaces the whole draft with a new configuration. */
export function templateDraft(template: ConfigurationTemplate, nowMs: number): TemplateDraft {
  const added = requiredAdditions(template.artifacts);
  return {
    name: template.name,
    artifacts: inGenesisOrder([...template.artifacts, ...added]),
    added,
    asset: template.capitalAsset,
    amount: "",
    objective: template.objective,
    riskLimits: { ...DEFAULT_RISK_LIMITS_INPUT },
    allocation: template.allocationBps ? allocationToInput(template.allocationBps) : null,
    workflow: template.workflow.map((step) =>
      step.action === "DEPOSIT"
        ? { action: "DEPOSIT", ...vaultStepAssets("DEPOSIT", step.sell), percent: step.percent }
        : { action: "SWAP", sell: step.sell, buy: step.buy, percent: step.percent },
    ),
    chronos: template.chronos
      ? {
          schedule: { kind: "RECURRING", start: nextWholeHourIso(nowMs), every: template.chronos.every, unit: template.chronos.unit },
          conditions: [],
        }
      : null,
  };
}
