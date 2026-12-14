import type { NetworkKey } from "./networks";

/**
 * THE REACTOR integration status. The ONLY place where a lending or yield integration is listed.
 *
 * Research 2026-12-13 (official docs and read-only on-chain checks):
 * - docs.robinhood.com/chain lists Morpho as "Lending" in its ecosystem table. Its token and protocol contract pages
 *   list no lending or yield protocol, and nothing for the testnet.
 * - docs.morpho.org (Addresses) lists "Robinhood Chain" for Morpho Blue, Vaults V2, Midnight and Bundles, with no
 *   Robinhood testnet. Morpho Blue 0x9D53d5E3bd5E8d4Cbfa6DB1ca238AEA02E651010 has code on mainnet 4663 and none on
 *   testnet 46630 (the same holds for VaultV2Factory, Midnight and BlueBundlesV1).
 * So no supported lending or yield protocol exists on testnet 46630. Mainnet has Morpho, but ARTIFACT does not
 * integrate it: mainnet only comes with the mainnet launch, and a new integration is its own task.
 *
 * While the active network has no integration, THE REACTOR cannot be activated: Quantum Forge shows it locked and
 * the server refuses to save a configuration that contains it. Configurations saved before it was locked keep it, with a note
 * that it is inactive; it never did anything, and it must be removed before such a configuration is saved again.
 */
export const YIELD_INTEGRATIONS: Record<NetworkKey, { name: string } | null> = { testnet: null, mainnet: null };

/** Texts. They must never promise yield, profit or returns. */
export const REACTOR_STATUS_LABEL = "Integration not yet available";
export const REACTOR_UNAVAILABLE_NOTE =
  "Integration not yet available. THE REACTOR cannot be activated until a supported lending or yield protocol is integrated on this network.";
export const REACTOR_INACTIVE_NOTE =
  "THE REACTOR is inactive in this Machine: integration not yet available. It does nothing, and it must be removed before you save changes.";
