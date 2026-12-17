import type { Address } from "viem";
import type { AssetKey } from "./assets";
import type { NetworkKey } from "./networks";

/**
 * THE REACTOR yield integration. The ONLY place where a lending or yield vault
 * is listed.
 *
 * Research 2026-12-15 (official docs and read-only on-chain checks):
 * - docs.robinhood.com/chain lists one lending protocol in its ecosystem table: Morpho. Nothing for the testnet.
 * - Testnet 46630: Morpho Blue 0x9D53d5E3bd5E8d4Cbfa6DB1ca238AEA02E651010 still has no code, and Morpho lists no
 *   Robinhood testnet. So the testnet uses ARTIFACT's own test vault (contracts/TestYieldVault.sol, a plain
 *   OpenZeppelin ERC-4626 over Mock USDG) to test the same deposit / redeem calls.
 * - Mainnet 4663: Morpho Vault V2 "Steakhouse USDG" 0xBeEff033F34C046626B8D0A041844C5d1A5409dd, curated by
 *   Steakhouse Financial and listed by Morpho; the largest USDG vault on the chain (about 574 million USDG on
 *   2026-12-15). Read on-chain: asset() = official USDG, performance and management fee 0, all four gates
 *   (receive/send shares, receive/send assets) unset, so any wallet can deposit and redeem; 18-decimal shares.
 *   WETH vaults on the chain are nearly empty, so THE REACTOR only takes USDG.
 *   Note: a Morpho Vault V2 always returns 0 from maxDeposit/maxWithdraw by design; ARTIFACT never reads them.
 *
 * A network's entry stays null until its vault is turned on (testnet first):
 * - testnet: the test vault (TESTNET_TEST_VAULT), on since 2026-12-15;
 * - mainnet: STEAKHOUSE_USDG_VAULT, on since 2026-12-15 after a testnet deposit and withdraw passed
 *   (re-checked on-chain that day: asset = official USDG, all four gates unset, fees 0, 1 share ≈ 1.0165 USDG).
 * While the active network's entry is null, THE REACTOR cannot be activated.
 */
export type YieldIntegration = {
  /** Shown to people: "Morpho · Steakhouse USDG". */
  name: string;
  protocol: string;
  /** The ERC-4626 vault: deposit(assets, receiver) and redeem(shares, receiver, owner). */
  vault: Address;
  /** The vault's underlying asset; the only asset THE REACTOR deposits. */
  asset: AssetKey;
  /** Decimals of the vault's shares. */
  shareDecimals: number;
  /** true for a Morpho Vault V2: its four access gates are read before every action and must be unset. */
  gates: boolean;
  /** Short caution shown next to the integration, if any. */
  note?: string;
};

/** Mainnet candidate, checked 2026-12-15. Turned on in YIELD_INTEGRATIONS.mainnet after the testnet test. */
export const STEAKHOUSE_USDG_VAULT: YieldIntegration = {
  name: "Morpho · Steakhouse USDG",
  protocol: "Morpho Vault V2",
  vault: "0xBeEff033F34C046626B8D0A041844C5d1A5409dd",
  asset: "USDG",
  shareDecimals: 18,
  gates: true,
  note: "Third-party lending vault curated by Steakhouse Financial on Morpho. Its value can go down, and a withdrawal can wait for available liquidity.",
};

/** Builds the testnet entry for the deployed test vault (6-decimal shares, like Mock USDG). */
export function testnetTestVault(vault: Address): YieldIntegration {
  return {
    name: "ARTIFACT Test Yield Vault",
    protocol: "ERC-4626 test vault",
    vault,
    asset: "USDG",
    shareDecimals: 6,
    gates: false,
    note: "Testnet test vault over Mock USDG, deployed for ARTIFACT testing. It is not a real yield protocol and has no value.",
  };
}

/** Testnet test vault deployed on 2026-12-15 (ignition/deployments/chain-46630), verified on the explorer. */
export const TESTNET_TEST_VAULT = "0x49185B5520a5EcF86d6FB481E77a83eaB808D4Ab" as const;

export const YIELD_INTEGRATIONS: Record<NetworkKey, YieldIntegration | null> = {
  testnet: testnetTestVault(TESTNET_TEST_VAULT),
  mainnet: STEAKHOUSE_USDG_VAULT,
};

/** Gas assumed for a vault deposit and a redeem (like SWAP_GAS_UNITS, src/config/review.ts). */
export const VAULT_DEPOSIT_GAS_UNITS = BigInt(250_000);
export const VAULT_WITHDRAW_GAS_UNITS = BigInt(250_000);

/**
 * THE AEGIS check of a vault action: what the vault previews right before sending may be at most this far below
 * what the vault's own share price gives (convertToShares / convertToAssets). The ERC-4626 calls take no minimum, so
 * this is checked before sending, not on-chain.
 */
export const VAULT_PREVIEW_TOLERANCE_BPS = 10;

/** Texts. They must never promise yield, profit, returns or an APY. */
export const REACTOR_STATUS_LABEL = "Integration not yet available";
export const REACTOR_UNAVAILABLE_NOTE =
  "Integration not yet available. THE REACTOR cannot be activated until a supported lending or yield protocol is integrated on this network.";
export const REACTOR_INACTIVE_NOTE =
  "THE REACTOR is inactive in this Machine: integration not yet available. It does nothing, and it must be removed before you save changes.";
export const REACTOR_RISK_NOTE =
  "THE REACTOR deposits USDG into a lending vault (ERC-4626). Its value can go up or down, and ARTIFACT does not promise any yield or return.";
export const REACTOR_POSITION_TITLE = "THE REACTOR position";
export const REACTOR_POSITION_NOTE =
  "Value read from the vault now (its share price). The change is the past difference since the deposits, not a forecast.";
export const REACTOR_ECHO_NOTE =
  "Vault earnings are not simulated: a REACTOR position keeps its value at entry in Quantum Echo.";
export const REACTOR_NOTHING_TO_WITHDRAW = "Nothing to withdraw: this Machine has no REACTOR position.";
