import type { ArtifactModule } from "../module";

/**
 * THE REACTOR software module. It stays locked while
 * YIELD_INTEGRATIONS (src/config/reactor.ts) lists none for the active network, which is the case on both networks.
 */
export const reactorModule: ArtifactModule = {
  key: "REACTOR",
  status: "in-development",
  scope: [
    "Connect eligible assets to supported lending and yield protocols, subject to integration availability",
    "Stay disabled until a supported integration exists",
  ],
};
