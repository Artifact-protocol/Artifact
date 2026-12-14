import { aegisModule } from "@/artifacts/aegis";
import { chronosModule } from "@/artifacts/chronos";
import { gauntletModule } from "@/artifacts/gauntlet";
import type { ArtifactKey, ArtifactModule } from "@/artifacts/module";
import { prismModule } from "@/artifacts/prism";
import { reactorModule } from "@/artifacts/reactor";
import { singularityModule } from "@/artifacts/singularity";

export { ARTIFACT_KEYS, isArtifactKey, type ArtifactKey } from "@/artifacts/module";

export type ArtifactDefinition = {
  /** "01" to "06", as in the Genesis Collection table. */
  number: string;
  /** Stable key, also used in the database (InventoryItem.artifactKey). */
  key: ArtifactKey;
  name: string;
  role: string;
  function: string;
  /** The software module behind this artifact. */
  module: ArtifactModule;
};

/** The six Genesis artifacts, word for word from "The Genesis Collection" in the ARTIFACT whitepaper. */
export const GENESIS_ARTIFACTS: readonly ArtifactDefinition[] = [
  {
    number: "01",
    key: "GAUNTLET",
    name: "THE GAUNTLET",
    role: "Execution",
    function: "Enables supported financial actions to be combined into structured transaction workflows.",
    module: gauntletModule,
  },
  {
    number: "02",
    key: "AEGIS",
    name: "THE AEGIS",
    role: "Defense",
    function:
      "Applies configurable risk limits, slippage restrictions, exposure controls, and protective execution conditions.",
    module: aegisModule,
  },
  {
    number: "03",
    key: "CHRONOS",
    name: "THE CHRONOS",
    role: "Automation",
    function:
      "Enables scheduled and condition-based financial actions through supported automation infrastructure.",
    module: chronosModule,
  },
  {
    number: "04",
    key: "PRISM",
    name: "THE PRISM",
    role: "Allocation",
    function: "Distributes capital across supported assets according to predefined allocation rules.",
    module: prismModule,
  },
  {
    number: "05",
    key: "REACTOR",
    name: "THE REACTOR",
    role: "Yield",
    function:
      "Connects eligible assets to supported lending and yield-generating protocols, subject to integration availability.",
    module: reactorModule,
  },
  {
    number: "06",
    key: "SINGULARITY",
    name: "THE SINGULARITY",
    role: "Optimization",
    function:
      "Uses quantum-inspired optimization to evaluate compatible artifact configurations under user-defined objectives and constraints.",
    module: singularityModule,
  },
];

export function getArtifact(key: ArtifactKey): ArtifactDefinition {
  const artifact = GENESIS_ARTIFACTS.find((a) => a.key === key);
  if (!artifact) throw new Error(`Unknown artifact key: ${key}`);
  return artifact;
}

export const MODULE_STATUS_LABEL: Record<ArtifactModule["status"], string> = {
  "in-development": "Module in development",
  available: "Module available",
};
