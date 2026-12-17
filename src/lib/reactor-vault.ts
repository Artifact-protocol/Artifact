import { decodeEventLog, encodeFunctionData, erc20Abi, parseAbi, type Address, type Hex } from "viem";
import { REACTOR_HOLDING, type HoldingKey } from "@/config/assets";
import type { YieldIntegration } from "@/config/reactor";
import type { VaultRate } from "@/lib/execution";

/**
 * THE REACTOR vault actions. Pure: no network, no wallet, no clock.
 *
 * THE REACTOR deposits the Machine's USDG into an ERC-4626 vault (Morpho Vault V2 on mainnet, ARTIFACT's test vault on
 * the testnet; src/config/reactor.ts) and redeems the Machine's shares back. The browser reads the vault, builds a
 * ProposedSwap of kind "vault" and sends it ONLY through `guardedSend` (THE AEGIS); the Operator signs every
 * transaction. The server reads each receipt itself to record what was deposited or withdrawn.
 */

export const vaultAbi = parseAbi([
  "function asset() view returns (address)",
  "function convertToAssets(uint256 shares) view returns (uint256)",
  "function convertToShares(uint256 assets) view returns (uint256)",
  "function previewDeposit(uint256 assets) view returns (uint256)",
  "function previewRedeem(uint256 shares) view returns (uint256)",
  "function balanceOf(address owner) view returns (uint256)",
  "function deposit(uint256 assets, address receiver) returns (uint256 shares)",
  "function redeem(uint256 shares, address receiver, address owner) returns (uint256 assets)",
  "event Deposit(address indexed sender, address indexed owner, uint256 assets, uint256 shares)",
  "event Withdraw(address indexed sender, address indexed receiver, address indexed owner, uint256 assets, uint256 shares)",
]);

/** Morpho Vault V2 access gates (zero address = no gate). Other ERC-4626 vaults do not have them. */
export const morphoGatesAbi = parseAbi([
  "function receiveSharesGate() view returns (address)",
  "function sendSharesGate() view returns (address)",
  "function receiveAssetsGate() view returns (address)",
  "function sendAssetsGate() view returns (address)",
]);

export const MORPHO_GATES = ["receiveSharesGate", "sendSharesGate", "receiveAssetsGate", "sendAssetsGate"] as const;

const ZERO = BigInt(0);
const ZERO_ADDRESS = "0x0000000000000000000000000000000000000000";

/** One share in the vault's smallest units (10^shareDecimals). */
export function oneShare(integration: Pick<YieldIntegration, "shareDecimals">): bigint {
  return BigInt(10) ** BigInt(integration.shareDecimals);
}

/** The vault's share price from convertToAssets(one share). */
export function vaultRate(integration: YieldIntegration, assetsPerShare: bigint): VaultRate {
  return { asset: integration.asset, assets: assetsPerShare, shares: oneShare(integration) };
}

/** What the browser read from the vault right before an action. null = could not be read. */
export type VaultReading = {
  /** asset() of the vault. */
  asset: Address | null;
  /** The integration's expected asset token. */
  expectedAsset: Address;
  /** Morpho gates (only when the integration has them): null when unreadable. */
  gates: (Address | null)[] | null;
};

/**
 * Why the vault cannot be used right now, or null. The vault must still hold the expected asset and, for a Morpho
 * Vault V2, have no access gate (a gate could refuse the Operator's deposit or withdrawal).
 */
export function vaultProblem(reading: VaultReading): string | null {
  if (!reading.asset) return "THE REACTOR's vault could not be read, so nothing is sent.";
  if (reading.asset.toLowerCase() !== reading.expectedAsset.toLowerCase()) {
    return "THE REACTOR's vault no longer holds the expected asset, so nothing is sent.";
  }
  if (reading.gates) {
    if (reading.gates.some((g) => g === null)) return "THE REACTOR's vault access rules could not be read, so nothing is sent.";
    if (reading.gates.some((g) => g && g.toLowerCase() !== ZERO_ADDRESS)) {
      return "THE REACTOR's vault now restricts who may deposit or withdraw, so nothing is sent.";
    }
  }
  return null;
}

export type VaultCall = { to: Address; data: Hex; value: bigint };

/** deposit(assets, receiver = the Operator). */
export function encodeDeposit(integration: YieldIntegration, assets: bigint, owner: Address): VaultCall {
  return { to: integration.vault, data: encodeFunctionData({ abi: vaultAbi, functionName: "deposit", args: [assets, owner] }), value: ZERO };
}

/** redeem(shares, receiver = owner = the Operator). */
export function encodeRedeem(integration: YieldIntegration, shares: bigint, owner: Address): VaultCall {
  return {
    to: integration.vault,
    data: encodeFunctionData({ abi: vaultAbi, functionName: "redeem", args: [shares, owner, owner] }),
    value: ZERO,
  };
}

/** approve(vault, exactly the deposit's amount) on the asset's token. */
export function encodeVaultApproval(integration: YieldIntegration, token: Address, assets: bigint): VaultCall {
  return { to: token, data: encodeFunctionData({ abi: erc20Abi, functionName: "approve", args: [integration.vault, assets] }), value: ZERO };
}

type ReceiptLog = { address: Address; data: Hex; topics: readonly Hex[] };

export type VaultResult = { sold: { asset: HoldingKey; units: bigint }; received: { asset: HoldingKey; units: bigint } };

/**
 * What a vault action actually moved, from the vault's Deposit or Withdraw event whose owner is the Operator.
 * Deposit: sold the asset, received REACTOR shares. Withdraw: sold REACTOR shares, received the asset.
 */
export function vaultResultFromLogs(
  logs: readonly ReceiptLog[],
  integration: YieldIntegration,
  operatorAddress: string,
  action: "deposit" | "withdraw",
): VaultResult | null {
  const operator = operatorAddress.toLowerCase();
  for (const log of logs) {
    if (log.address.toLowerCase() !== integration.vault.toLowerCase()) continue;
    try {
      const event = decodeEventLog({ abi: vaultAbi, data: log.data, topics: log.topics as [Hex, ...Hex[]] });
      if (action === "deposit" && event.eventName === "Deposit" && event.args.owner.toLowerCase() === operator) {
        return {
          sold: { asset: integration.asset, units: event.args.assets },
          received: { asset: REACTOR_HOLDING, units: event.args.shares },
        };
      }
      if (action === "withdraw" && event.eventName === "Withdraw" && event.args.owner.toLowerCase() === operator) {
        return {
          sold: { asset: REACTOR_HOLDING, units: event.args.shares },
          received: { asset: integration.asset, units: event.args.assets },
        };
      }
    } catch {
      // Another event of the vault (e.g. Transfer); ignore.
    }
  }
  return null;
}

export type VaultReceiptCheck =
  | { ok: true; status: "confirmed"; result: VaultResult }
  | { ok: true; status: "failed" }
  | { ok: false; error: string };

/**
 * Server-side check of a vault action's receipt: sent from the Operator's wallet straight to THE REACTOR's vault; a
 * confirmed one must hold the vault's Deposit / Withdraw event for the Operator.
 */
export function checkVaultReceipt(
  receipt: { from: Address; to: Address | null; status: "success" | "reverted"; logs: readonly ReceiptLog[] },
  operatorAddress: string,
  integration: YieldIntegration,
  action: "deposit" | "withdraw",
): VaultReceiptCheck {
  const sent = checkVaultTransaction(receipt, operatorAddress, integration);
  if (!sent.ok) return sent;
  if (receipt.status === "reverted") return { ok: true, status: "failed" };
  const result = vaultResultFromLogs(receipt.logs, integration, operatorAddress, action);
  if (!result) {
    return { ok: false, error: action === "deposit" ? "No deposit into THE REACTOR's vault was found in this transaction." : "No withdrawal from THE REACTOR's vault was found in this transaction." };
  }
  return { ok: true, status: "confirmed", result };
}

/** A sent vault action (before its receipt): from the Operator's wallet to THE REACTOR's vault. */
export function checkVaultTransaction(
  tx: { from: Address; to: Address | null },
  operatorAddress: string,
  integration: YieldIntegration,
): { ok: true } | { ok: false; error: string } {
  if (tx.from.toLowerCase() !== operatorAddress.toLowerCase()) return { ok: false, error: "This transaction was not sent from your wallet." };
  if (tx.to?.toLowerCase() !== integration.vault.toLowerCase()) {
    return { ok: false, error: "This transaction is not a deposit or withdrawal with THE REACTOR's vault." };
  }
  return { ok: true };
}

