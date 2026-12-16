import type { ArtifactModule } from "../module";

/** THE AEGIS software module. */
export const aegisModule: ArtifactModule = {
  key: "AEGIS",
  status: "available",
  scope: [
    "Configurable risk limits",
    "Slippage restrictions",
    "Exposure controls",
    "Protective execution conditions",
  ],
};
