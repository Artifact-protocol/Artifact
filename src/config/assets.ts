import type { Address } from "viem";
import { activeNetworkKey, type NetworkKey } from "./networks";

/**
 * Supported capital assets (native ETH + one stablecoin, USDG).
 * The ONLY place where token addresses live. Add an asset here to support it everywhere.
 *
 * Checked on-chain 2026-12-12 (name/symbol/decimals read from each contract):
 * - Mainnet USDG 0x5fc5…d168 "Global Dollar" (6 decimals): official address from
 *   https://docs.robinhood.com/chain/contracts
 * - Testnet USDG 0x8F92…23BC "Mock USDG" (6 decimals): the docs list no official testnet tokens, so this
 *   is a third-party test token found on the testnet explorer. Test use only; it has no value.
 */

export type AssetKey = "ETH" | "USDG";

export const ASSET_KEYS: readonly AssetKey[] = ["ETH", "USDG"];

/**
 * What a Machine can hold while it executes: a supported asset, or "REACTOR" = shares of THE REACTOR's yield vault
 *. REACTOR shares are not an asset: they cannot be capital or PRISM targets and are never swapped; only
 * THE REACTOR's Deposit and Withdraw workflow steps create and redeem them (src/config/reactor.ts).
 */
export type HoldingKey = AssetKey | "REACTOR";

export const REACTOR_HOLDING = "REACTOR" as const;

export const HOLDING_KEYS: readonly HoldingKey[] = [...ASSET_KEYS, REACTOR_HOLDING];

export function isHoldingKey(value: unknown): value is HoldingKey {
  return typeof value === "string" && (HOLDING_KEYS as readonly string[]).includes(value);
}

export type SupportedAsset = {
  key: AssetKey;
  symbol: string;
  /** Name shown to people. */
  name: string;
  decimals: number;
  /** "native" = the chain's gas coin (no contract); "erc20" = a token contract. */
  kind: "native" | "erc20";
  /** Token contract (erc20 only). */
  address?: Address;
  /** Short caution shown next to the asset, if any. */
  note?: string;
};

const ETH: SupportedAsset = { key: "ETH", symbol: "ETH", name: "Ether", decimals: 18, kind: "native" };

export const SUPPORTED_ASSETS: Record<NetworkKey, readonly SupportedAsset[]> = {
  testnet: [
    ETH,
    {
      key: "USDG",
      symbol: "USDG",
      name: "Mock USDG",
      decimals: 6,
      kind: "erc20",
      address: "0x8F9231B0F448bA9AD045348437458721676c23BC",
      note: "Testnet stand-in for USDG, not an official token. It has no value.",
    },
  ],
  mainnet: [
    ETH,
    {
      key: "USDG",
      symbol: "USDG",
      name: "Global Dollar",
      decimals: 6,
      kind: "erc20",
      address: "0x5fc5360D0400a0Fd4f2af552ADD042D716F1d168",
    },
  ],
};

export function isAssetKey(value: unknown): value is AssetKey {
  return typeof value === "string" && (ASSET_KEYS as readonly string[]).includes(value);
}

/** Supported assets on the active network (or the one given). */
export function supportedAssets(network: NetworkKey = activeNetworkKey): readonly SupportedAsset[] {
  return SUPPORTED_ASSETS[network];
}

export function getAsset(key: AssetKey, network: NetworkKey = activeNetworkKey): SupportedAsset {
  const asset = SUPPORTED_ASSETS[network].find((a) => a.key === key);
  if (!asset) throw new Error(`Asset ${key} is not supported on ${network}`);
  return asset;
}
