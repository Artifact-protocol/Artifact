import { defineChain, type Chain } from "viem";

/**
 * Robinhood Chain network configuration — the ONLY place where chain ID,
 * RPC and explorer values live. Everything else imports from here.
 *
 * Source: official docs, checked 2026-12-12
 *   https://docs.robinhood.com/chain/connecting
 *   https://docs.robinhood.com/chain/add-network-to-wallet
 * The public RPC endpoints are rate-limited (fine for development).
 */

export type NetworkKey = "testnet" | "mainnet";

export const robinhoodTestnet = defineChain({
  id: 46630,
  name: "Robinhood Chain Testnet",
  nativeCurrency: { name: "Ether", symbol: "ETH", decimals: 18 },
  rpcUrls: {
    default: { http: ["https://rpc.testnet.chain.robinhood.com"] },
  },
  blockExplorers: {
    default: {
      name: "Robinhood Chain Testnet Explorer",
      url: "https://explorer.testnet.chain.robinhood.com",
    },
  },
  testnet: true,
});

export const robinhoodMainnet = defineChain({
  id: 4663,
  name: "Robinhood Chain",
  nativeCurrency: { name: "Ether", symbol: "ETH", decimals: 18 },
  rpcUrls: {
    default: { http: ["https://rpc.mainnet.chain.robinhood.com"] },
  },
  blockExplorers: {
    default: {
      name: "Blockscout",
      url: "https://robinhoodchain.blockscout.com",
    },
  },
});

export const NETWORKS: Record<NetworkKey, Chain> = {
  testnet: robinhoodTestnet,
  mainnet: robinhoodMainnet,
};

/** Testnet is the default. Mainnet must be chosen on purpose (mainnet only after the launch review). */
export const DEFAULT_NETWORK: NetworkKey = "testnet";

/**
 * Reads the network choice (NEXT_PUBLIC_ARTIFACT_NETWORK).
 * Empty → testnet. Unknown value → error, so a typo never silently picks a network.
 */
export function parseNetworkKey(value: string | undefined): NetworkKey {
  const v = value?.trim().toLowerCase();
  if (!v) return DEFAULT_NETWORK;
  if (v === "testnet" || v === "mainnet") return v;
  throw new Error(
    `Unknown NEXT_PUBLIC_ARTIFACT_NETWORK "${value}". Use "testnet" or "mainnet".`,
  );
}

export const activeNetworkKey: NetworkKey = parseNetworkKey(
  process.env.NEXT_PUBLIC_ARTIFACT_NETWORK,
);

export const activeNetwork: Chain = NETWORKS[activeNetworkKey];

export function getRpcUrl(chain: Chain): string {
  return chain.rpcUrls.default.http[0];
}

export function getExplorerUrl(chain: Chain): string {
  const explorer = chain.blockExplorers?.default.url;
  if (!explorer) throw new Error(`${chain.name} has no block explorer configured`);
  return explorer;
}

export function explorerTxUrl(chain: Chain, txHash: string): string {
  return `${getExplorerUrl(chain)}/tx/${txHash}`;
}

export function explorerAddressUrl(chain: Chain, address: string): string {
  return `${getExplorerUrl(chain)}/address/${address}`;
}

/** Name for a chain ID we know about, or a generic label for any other network. */
export function describeChainId(chainId: number): string {
  const known = Object.values(NETWORKS).find((c) => c.id === chainId);
  return known ? known.name : `an unsupported network (chain ID ${chainId})`;
}
