import type { ArtifactModule } from "../module";

/**
 * THE REACTOR software module. It has an integration status per network and the vault deposit and
 * withdraw steps. It is still locked on every network that YIELD_INTEGRATIONS (src/config/reactor.ts) lists no vault
 * for: there its card shows "Integration not yet available" instead of this module status.
 */
export const reactorModule: ArtifactModule = {
  key: "REACTOR",
  status: "available",
  scope: [
    "Connect eligible assets to supported lending and yield protocols, subject to integration availability",
    "Deposit USDG into, and withdraw it from, one supported ERC-4626 vault per network, as THE GAUNTLET steps",
    "Stay disabled on a network without a supported integration",
  ],
};
