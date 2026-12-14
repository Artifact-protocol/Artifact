import type { Address } from "viem";
import type { NetworkKey } from "./networks";

/**
 * Authorized on-chain spot execution. The ONLY place where the swap venue's addresses and the
 * execution texts live.
 *
 * - Robinhood Chain's docs list no DEX and no price oracle for the testnet (checked 2026-12-13:
 *   https://docs.robinhood.com/chain/contracts, /protocol-contracts, /oracles-and-price-feeds). The only official
 *   testnet contract used here is WETH (`L2 Weth` on /chain/protocol-contracts).
 * - The venue below is a THIRD-PARTY Uniswap V3 deployment found on the testnet explorer. Checked on-chain
 *   2026-12-13: its SwapRouter02 and QuoterV2 report the same factory and WETH9 = the official testnet WETH, and its
 *   0.05% WETH / Mock USDG pool is the only one with liquidity (about 0.003 ETH + 6 USDG). Tiny amounts only.
 * - Quote: the venue's QuoterV2. Testnet reference price for THE AEGIS price guard: the pool's own mid price (slot0)
 *   read right before the swap. It is a pool price, not an oracle.
 *
 * Mainnet (checked 2026-12-14):
 * - Venue: the OFFICIAL Uniswap V3 deployment on Robinhood Chain. Addresses from Uniswap's own SDK
 *   (https://github.com/Uniswap/sdks, sdk-core addresses.ts, ROBINHOOD = 4663); Uniswap is the public DEX listed in
 *   the ecosystem table on https://docs.robinhood.com/chain. Checked on-chain read-only: SwapRouter02 and QuoterV2
 *   report this factory and WETH9 = the official L2 WETH (https://docs.robinhood.com/chain/protocol-contracts); QuoterV2
 *   answers eth_call; the 0.01% WETH / USDG pool is the deepest (about 5,041 WETH + 662,318 USDG), and its address is
 *   the factory's CREATE2 address (tested).
 * - Reference price: Chainlink, the price provider named on https://docs.robinhood.com/chain/oracles-and-price-feeds.
 *   ETH in USDG = ETH / USD ÷ USDG / USD, standard proxies from
 *   https://docs.chain.link/data-feeds/price-feeds/addresses?network=robinhood (0.5% deviation, 86,400 s heartbeat,
 *   8 decimals). A feed older than the heartbeat + 1 hour, empty or unreadable stops the swap: nothing is sent.
 *   Chainlink lists no L2 sequencer uptime feed for Robinhood Chain, so the age check is the only staleness guard.
 * - Quantum Echo, THE SINGULARITY, performance and THE CHRONOS conditions keep using the pool price on every network.
 */

/** Where THE AEGIS takes the reference price for its price guard (and the values it checks) during real execution. */
export type ReferencePriceSource =
  | { kind: "pool" }
  | {
      kind: "chainlink";
      /** Chainlink ETH / USD standard proxy. */
      ethUsdFeed: Address;
      /** Chainlink USDG / USD standard proxy. */
      usdgUsdFeed: Address;
      /** A feed answer older than this (chain time) is not used and the swap is not sent. */
      maxAgeSeconds: number;
    };

export type SwapVenue = {
  /** Shown to people. */
  name: string;
  /** Short caution shown next to the venue. */
  note: string;
  factory: Address;
  /** Uniswap SwapRouter02: exactInputSingle + unwrapWETH9 inside one multicall with a deadline. */
  router: Address;
  quoter: Address;
  /** The ETH (as WETH) / USDG pool. */
  pool: Address;
  /** Pool fee tier in hundredths of a basis point (500 = 0.05%, 100 = 0.01%). */
  fee: number;
  /** WETH that the router wraps ETH into and unwraps it from. */
  weth: Address;
  referencePrice: ReferencePriceSource;
};

/** Chainlink heartbeat of both Robinhood Chain mainnet feeds used here, in seconds. */
export const CHAINLINK_HEARTBEAT_SECONDS = 86_400;
/** Extra time allowed after the heartbeat before a feed counts as stale. */
export const CHAINLINK_GRACE_SECONDS = 3_600;

export const SWAP_VENUES: Record<NetworkKey, SwapVenue | null> = {
  testnet: {
    name: "Uniswap V3 (unofficial testnet deployment)",
    note: "A third-party test deployment with very little liquidity. Use tiny amounts; prices here mean nothing.",
    factory: "0xdf9e3D6ffaC4513dD7b053212bbECcbCD15ec932",
    router: "0xb79cB26e90EBBD9bC02c75267c9a86dBa1AFedB7",
    quoter: "0xDDcBe4989C8171F721c5e683C9C6339B59718213",
    pool: "0x585eE182F3d5e18f0E6C68E15a70952d7b974061",
    fee: 500,
    weth: "0x7943e237c7F95DA44E0301572D358911207852Fa",
    referencePrice: { kind: "pool" },
  },
  mainnet: {
    name: "Uniswap V3",
    note: "Official Uniswap V3 deployment on Robinhood Chain, 0.01% WETH / USDG pool. Swaps use real funds.",
    factory: "0x1f7d7550B1b028f7571E69A784071F0205FD2EfA",
    router: "0xCaf681a66D020601342297493863E78C959E5cb2",
    quoter: "0x33e885eD0Ec9bF04EcfB19341582aADCb4c8A9E7",
    pool: "0x52e65B17fB6E5BA00Ed806f37Afcd2DaA50271Ca",
    fee: 100,
    weth: "0x0Bd7D308f8E1639FAb988df18A8011f41EAcAD73",
    referencePrice: {
      kind: "chainlink",
      ethUsdFeed: "0x78F3556b67E17Df817D51Ef5a990cDaF09E8d3A9",
      usdgUsdFeed: "0x61B7e5650328764B076A108EFF5fa7282a1B9aD2",
      maxAgeSeconds: CHAINLINK_HEARTBEAT_SECONDS + CHAINLINK_GRACE_SECONDS,
    },
  },
};

/** SwapRouter02 address constant meaning "the router itself" (used to unwrap WETH into ETH for the Operator). */
export const ROUTER_ADDRESS_THIS: Address = "0x0000000000000000000000000000000000000002";

/** The swap reverts on-chain when it is mined later than this many seconds after it was built. */
export const SWAP_DEADLINE_SECONDS = 300;

/** How many times the server looks for a transaction receipt before answering "not found yet". */
export const RECEIPT_LOOKUPS = 5;
export const RECEIPT_LOOKUP_DELAY_MS = 1_500;

/** Texts. They must never promise profit or returns. */
export const AUTHORIZE_HELP =
  "Authorize sends the swaps to your wallet one at a time, or as a batch when you turn batching on below. You sign every transaction yourself; ARTIFACT never holds your funds or keys. THE AEGIS checks each swap right before it is sent.";

export const REFERENCE_PRICE_NOTE = "Reference price: the pool's own price right before the swap (not an oracle).";

export const CHAINLINK_REFERENCE_NOTE =
  "Reference price: Chainlink ETH / USD and USDG / USD price feeds, read right before the swap. If a feed is older than 25 hours or cannot be read, the swap is not sent.";

/** The reference price note shown in Review for a venue. */
export function referencePriceNote(source: ReferencePriceSource): string {
  return source.kind === "chainlink" ? CHAINLINK_REFERENCE_NOTE : REFERENCE_PRICE_NOTE;
}

export const STOP_NOTE =
  "If a step is not signed, fails or is stopped by THE AEGIS, the remaining steps are not sent. Swaps that already went through stay as they are.";

export const NO_VENUE_NOTE = "Execution is not available on this network yet.";
