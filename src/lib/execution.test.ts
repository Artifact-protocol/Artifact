import {
  decodeFunctionData,
  encodeAbiParameters,
  encodeEventTopics,
  getContractAddress,
  keccak256,
  type Address,
  type Hex,
} from "viem";
import { describe, expect, it } from "vitest";
import { SUPPORTED_ASSETS } from "@/config/assets";
import {
  AUTHORIZE_HELP,
  CHAINLINK_REFERENCE_NOTE,
  NO_VENUE_NOTE,
  REFERENCE_PRICE_NOTE,
  referencePriceNote,
  ROUTER_ADDRESS_THIS,
  STOP_NOTE,
  SWAP_VENUES,
} from "@/config/execution";
import { checkTransaction } from "@/lib/aegis-guard";
import {
  applySwap,
  buildProposedSwap,
  checkSwapReceipt,
  encodeSwap,
  holdingsValue,
  midAmountOut,
  minBuyAmount,
  poolAbi,
  routerAbi,
  sellUnitsFor,
  startingHoldingsFor,
  swapResultFromLogs,
  venueTokens,
} from "@/lib/execution";
import type { PlannedStep } from "@/lib/review";
import { DEFAULT_RISK_LIMITS } from "@/lib/risk-limits";

const venue = SWAP_VENUES.testnet!;
const tokens = venueTokens(venue, SUPPORTED_ASSETS.testnet);
const WETH = tokens.ETH;
const USDG = tokens.USDG;
const Q96 = BigInt(2) ** BigInt(96);
/** Price 4: one wei of WETH (token0) is worth 4 USDG units. */
const SQRT_P4 = Q96 * BigInt(2);
const OPERATOR: Address = "0x1111111111111111111111111111111111111111";

function step(partial: Partial<PlannedStep>): PlannedStep {
  return {
    number: 1,
    source: "gauntlet",
    action: "SWAP",
    sell: "USDG",
    buy: "ETH",
    percentBps: 5_000,
    sellAmount: { kind: "exact", units: BigInt(0) },
    received: "quote",
    transactions: [],
    ...partial,
  };
}

describe("execution config", () => {
  it("never promises profit in its wording", () => {
    const text = [
      AUTHORIZE_HELP,
      REFERENCE_PRICE_NOTE,
      CHAINLINK_REFERENCE_NOTE,
      STOP_NOTE,
      NO_VENUE_NOTE,
      SWAP_VENUES.testnet!.note,
      SWAP_VENUES.testnet!.name,
      SWAP_VENUES.mainnet!.note,
      SWAP_VENUES.mainnet!.name,
    ].join(" ");
    expect(text).not.toMatch(/profit|guarantee|returns?|yield|earn/i);
  });
});

/** Uniswap V3 pool init code hash (PoolAddress.POOL_INIT_CODE_HASH in Uniswap v3-periphery). */
const UNISWAP_V3_POOL_INIT_CODE_HASH: Hex = "0xe34f199b19b2b4f47f68442619d555527d244f78a3297ea89325f843f87b8b54";

function uniswapV3PoolAddress(factory: Address, a: Address, b: Address, fee: number): Address {
  const [token0, token1] = a.toLowerCase() < b.toLowerCase() ? [a, b] : [b, a];
  const salt = keccak256(encodeAbiParameters([{ type: "address" }, { type: "address" }, { type: "uint24" }], [token0, token1, fee]));
  return getContractAddress({ opcode: "CREATE2", from: factory, salt, bytecodeHash: UNISWAP_V3_POOL_INIT_CODE_HASH });
}

describe("venue", () => {
  it("trades ETH as the official testnet WETH and uses the pool's own price as the testnet reference", () => {
    expect(WETH).toBe("0x7943e237c7F95DA44E0301572D358911207852Fa");
    expect(USDG).toBe("0x8F9231B0F448bA9AD045348437458721676c23BC");
    expect(venue.referencePrice).toEqual({ kind: "pool" });
    expect(referencePriceNote(venue.referencePrice)).toBe(REFERENCE_PRICE_NOTE);
  });

  it("is the official Uniswap V3 0.01% WETH / USDG pool on mainnet", () => {
    const mainnet = SWAP_VENUES.mainnet!;
    const mainnetTokens = venueTokens(mainnet, SUPPORTED_ASSETS.mainnet);
    // Official L2 WETH (docs.robinhood.com/chain/protocol-contracts) and official USDG (/chain/contracts).
    expect(mainnetTokens.ETH).toBe("0x0Bd7D308f8E1639FAb988df18A8011f41EAcAD73");
    expect(mainnetTokens.USDG).toBe("0x5fc5360D0400a0Fd4f2af552ADD042D716F1d168");
    // Uniswap sdk-core ROBINHOOD_ADDRESSES (chain 4663).
    expect(mainnet.factory).toBe("0x1f7d7550B1b028f7571E69A784071F0205FD2EfA");
    expect(mainnet.router).toBe("0xCaf681a66D020601342297493863E78C959E5cb2");
    expect(mainnet.quoter).toBe("0x33e885eD0Ec9bF04EcfB19341582aADCb4c8A9E7");
    expect(mainnet.fee).toBe(100);
    // The pool is the one the factory creates for exactly these tokens and fee.
    expect(mainnet.pool).toBe(uniswapV3PoolAddress(mainnet.factory, mainnetTokens.ETH, mainnetTokens.USDG, mainnet.fee));
  });

  it("checks the testnet pool address the same way", () => {
    expect(venue.pool).toBe(uniswapV3PoolAddress(venue.factory, WETH, USDG, venue.fee));
  });

  it("takes the mainnet reference price from Chainlink and stops after the heartbeat + 1 hour", () => {
    const source = SWAP_VENUES.mainnet!.referencePrice;
    expect(source).toEqual({
      kind: "chainlink",
      ethUsdFeed: "0x78F3556b67E17Df817D51Ef5a990cDaF09E8d3A9",
      usdgUsdFeed: "0x61B7e5650328764B076A108EFF5fa7282a1B9aD2",
      maxAgeSeconds: 90_000,
    });
    expect(referencePriceNote(source)).toBe(CHAINLINK_REFERENCE_NOTE);
  });
});

describe("midAmountOut", () => {
  it("uses the pool price in both directions", () => {
    expect(midAmountOut(WETH, USDG, BigInt(1000), SQRT_P4)).toBe(BigInt(4000));
    expect(midAmountOut(USDG, WETH, BigInt(4000), SQRT_P4)).toBe(BigInt(1000));
    expect(midAmountOut(USDG, WETH, BigInt(1000), Q96)).toBe(BigInt(1000));
  });

  it("is 0 for nothing or an unreadable price", () => {
    expect(midAmountOut(WETH, USDG, BigInt(0), SQRT_P4)).toBe(BigInt(0));
    expect(midAmountOut(WETH, USDG, BigInt(5), BigInt(0))).toBe(BigInt(0));
  });
});

describe("minBuyAmount", () => {
  it("is the quote less the slippage limit and never allows more slippage than the limit", () => {
    expect(minBuyAmount(BigInt(1_000_000), 50)).toBe(BigInt(995_000));
    for (const quoted of [BigInt(1), BigInt(199), BigInt(12_345), BigInt(987_654_321)]) {
      const min = minBuyAmount(quoted, 50);
      const swap = {
        sellAsset: "ETH" as const,
        buyAsset: "USDG" as const,
        capitalAsset: "ETH" as const,
        sellAmount: BigInt(1),
        quotedBuyAmount: quoted,
        minBuyAmount: min,
        referenceBuyAmount: quoted,
        estimatedGasFeeWei: BigInt(0),
        freshBalances: { sellAsset: BigInt(10), eth: BigInt(10) },
        valuation: { startingValue: BigInt(100), valueAfter: BigInt(100), buyAssetValueAfter: BigInt(10) },
      };
      expect(checkTransaction(DEFAULT_RISK_LIMITS, swap).violations.map((v) => v.code)).not.toContain("SLIPPAGE");
    }
  });
});

describe("holdings", () => {
  it("THE PRISM swaps sell their exact share; THE GAUNTLET steps sell a share of the actual holding", () => {
    let h = startingHoldingsFor({ asset: "USDG", units: BigInt(100) }, ["ETH", "USDG"]);
    const prism = step({ source: "prism", sell: "USDG", buy: "ETH", percentBps: 4_000, sellAmount: { kind: "exact", units: BigInt(40) } });
    expect(sellUnitsFor(prism, h)).toBe(BigInt(40));
    h = applySwap(h, "USDG", "ETH", BigInt(40), BigInt(9));
    expect(h).toEqual({ USDG: BigInt(60), ETH: BigInt(9), REACTOR: BigInt(0) });

    const share = step({ sell: "ETH", buy: "USDG", percentBps: 5_000, sellAmount: { kind: "share", percentBps: 5_000, receivedInSteps: [1], knownUnits: BigInt(0) } });
    expect(sellUnitsFor(share, h)).toBe(BigInt(4));
    expect(sellUnitsFor(step({ sell: "ETH", buy: "USDG", percentBps: 10_000 }), h)).toBe(BigInt(9));
  });

  it("values holdings in USDG units at the pool price", () => {
    expect(holdingsValue({ ETH: BigInt(10), USDG: BigInt(5), REACTOR: BigInt(0) }, tokens, SQRT_P4)).toBe(BigInt(45));
  });
});

describe("buildProposedSwap", () => {
  const base = {
    sell: "USDG" as const,
    buy: "ETH" as const,
    capitalAsset: "USDG" as const,
    sellAmount: BigInt(400),
    quotedBuyAmount: BigInt(99),
    maxSlippageBps: 50,
    sqrtPriceX96: SQRT_P4,
    estimatedGasFeeWei: BigInt(0),
    freshBalances: { sellAsset: BigInt(1_000), eth: BigInt(1_000) },
    holdings: { USDG: BigInt(1_000), ETH: BigInt(0), REACTOR: BigInt(0) },
    startingValue: BigInt(1_000),
    tokens,
  };

  it("fills the reference amount and the worst-case values", () => {
    const swap = buildProposedSwap(base);
    expect(swap.referenceBuyAmount).toBe(BigInt(100));
    expect(swap.minBuyAmount).toBe(BigInt(99));
    // 600 USDG + 99 wei × 4 = 996.
    expect(swap.valuation).toEqual({ startingValue: BigInt(1_000), valueAfter: BigInt(996), buyAssetValueAfter: BigInt(396) });
    expect(checkTransaction(DEFAULT_RISK_LIMITS, swap).allowed).toBe(true);
  });

  it("lets THE AEGIS stop a quote far from the pool price and too much exposure", () => {
    const far = buildProposedSwap({ ...base, quotedBuyAmount: BigInt(80) });
    expect(checkTransaction(DEFAULT_RISK_LIMITS, far).violations.map((v) => v.code)).toContain("PRICE_DEVIATION");
    const all = buildProposedSwap({ ...base, sellAmount: BigInt(1_000), quotedBuyAmount: BigInt(250) });
    expect(checkTransaction(DEFAULT_RISK_LIMITS, all).violations.map((v) => v.code)).toContain("EXPOSURE");
  });

  it("does not stop a step back into the capital asset for exposure; other assets still are", () => {
    // USDG capital 1000, THE PRISM 50/50 → 500 USDG + 125 wei ETH; then ETH → USDG 100%.
    const back = buildProposedSwap({
      ...base,
      sell: "ETH",
      buy: "USDG",
      sellAmount: BigInt(125),
      quotedBuyAmount: BigInt(500),
      freshBalances: { sellAsset: BigInt(125), eth: BigInt(1_000) },
      holdings: { USDG: BigInt(500), ETH: BigInt(125), REACTOR: BigInt(0) },
    });
    expect(back.capitalAsset).toBe("USDG");
    expect(checkTransaction(DEFAULT_RISK_LIMITS, back)).toEqual({ allowed: true, violations: [] });
    // The Profit Extractor: ETH capital 250 wei (= 1000), THE PRISM 50/50 → 125 wei ETH + 500 USDG; ETH → USDG 50%.
    // USDG is not its capital asset, so the exposure limit still applies (75% USDG > 60%).
    const extractor = buildProposedSwap({
      ...base,
      capitalAsset: "ETH",
      sell: "ETH",
      buy: "USDG",
      sellAmount: BigInt(62),
      quotedBuyAmount: BigInt(248),
      freshBalances: { sellAsset: BigInt(125), eth: BigInt(1_000) },
      holdings: { USDG: BigInt(500), ETH: BigInt(125), REACTOR: BigInt(0) },
    });
    expect(checkTransaction(DEFAULT_RISK_LIMITS, extractor).violations.map((v) => v.code)).toEqual(["EXPOSURE"]);
  });

  it("subtracts the network fee from the value after", () => {
    const swap = buildProposedSwap({ ...base, estimatedGasFeeWei: BigInt(10) });
    expect(swap.valuation.valueAfter).toBe(BigInt(956));
  });
});

describe("encodeSwap", () => {
  const deadline = BigInt(1_900_000_000);

  it("sells ETH by sending it with the call, straight to the Operator", () => {
    const call = encodeSwap(venue, tokens, { sellAsset: "ETH", buyAsset: "USDG", sellAmount: BigInt(7), minBuyAmount: BigInt(20) }, OPERATOR, deadline);
    expect(call.to).toBe(venue.router);
    expect(call.value).toBe(BigInt(7));
    const outer = decodeFunctionData({ abi: routerAbi, data: call.data });
    expect(outer.functionName).toBe("multicall");
    const [d, inner] = outer.args as [bigint, Hex[]];
    expect(d).toBe(deadline);
    expect(inner).toHaveLength(1);
    const swap = decodeFunctionData({ abi: routerAbi, data: inner[0] });
    expect(swap.args?.[0]).toMatchObject({ tokenIn: WETH, tokenOut: USDG, fee: 500, recipient: OPERATOR, amountIn: BigInt(7), amountOutMinimum: BigInt(20) });
  });

  it("buys ETH by unwrapping at least the minimum to the Operator, with no ETH sent", () => {
    const call = encodeSwap(venue, tokens, { sellAsset: "USDG", buyAsset: "ETH", sellAmount: BigInt(50), minBuyAmount: BigInt(3) }, OPERATOR, deadline);
    expect(call.value).toBe(BigInt(0));
    const [, inner] = decodeFunctionData({ abi: routerAbi, data: call.data }).args as [bigint, Hex[]];
    expect(inner).toHaveLength(2);
    expect(decodeFunctionData({ abi: routerAbi, data: inner[0] }).args?.[0]).toMatchObject({ recipient: ROUTER_ADDRESS_THIS });
    const unwrap = decodeFunctionData({ abi: routerAbi, data: inner[1] });
    expect(unwrap.functionName).toBe("unwrapWETH9");
    expect(unwrap.args).toEqual([BigInt(3), OPERATOR]);
  });
});

function swapLog(amount0: bigint, amount1: bigint, address: Address = venue.pool) {
  return {
    address,
    topics: encodeEventTopics({ abi: poolAbi, eventName: "Swap", args: { sender: venue.router, recipient: OPERATOR } }) as Hex[],
    data: encodeAbiParameters(
      [{ type: "int256" }, { type: "int256" }, { type: "uint160" }, { type: "uint128" }, { type: "int24" }],
      [amount0, amount1, SQRT_P4, BigInt(1), 0],
    ),
  };
}

describe("receipts", () => {
  it("reads what was sold and received from the pool's Swap event", () => {
    // WETH is token0: selling ETH pays WETH in (+) and USDG out (−).
    expect(swapResultFromLogs([swapLog(BigInt(7), BigInt(-28))], venue, tokens)).toEqual({
      sold: { asset: "ETH", units: BigInt(7) },
      received: { asset: "USDG", units: BigInt(28) },
    });
    expect(swapResultFromLogs([swapLog(BigInt(-3), BigInt(12))], venue, tokens)?.received).toEqual({ asset: "ETH", units: BigInt(3) });
    expect(swapResultFromLogs([swapLog(BigInt(7), BigInt(-28), OPERATOR)], venue, tokens)).toBeNull();
  });

  it("accepts only the Operator's own transaction to the router", () => {
    const receipt = { from: OPERATOR, to: venue.router, status: "success" as const, logs: [swapLog(BigInt(7), BigInt(-28))] };
    expect(checkSwapReceipt(receipt, OPERATOR.toUpperCase().replace("0X", "0x"), venue, tokens)).toMatchObject({ ok: true, status: "confirmed" });
    expect(checkSwapReceipt({ ...receipt, from: venue.pool }, OPERATOR, venue, tokens).ok).toBe(false);
    expect(checkSwapReceipt({ ...receipt, to: venue.pool }, OPERATOR, venue, tokens).ok).toBe(false);
    expect(checkSwapReceipt({ ...receipt, status: "reverted", logs: [] }, OPERATOR, venue, tokens)).toEqual({ ok: true, status: "failed" });
    expect(checkSwapReceipt({ ...receipt, logs: [] }, OPERATOR, venue, tokens).ok).toBe(false);
  });
});
