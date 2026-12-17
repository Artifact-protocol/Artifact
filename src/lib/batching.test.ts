import { decodeFunctionData, encodeAbiParameters, encodeEventTopics, erc20Abi, parseUnits, type Address, type Hex } from "viem";
import { describe, expect, it } from "vitest";
import { SUPPORTED_ASSETS } from "@/config/assets";
import {
  BATCH_CHECKING_NOTE,
  BATCH_NOTHING_TO_COMBINE_NOTE,
  BATCH_OFF_NOTE,
  BATCH_OPTION_HELP,
  BATCH_OPTION_LABEL,
  BATCH_READY_NOTE,
  BATCH_UNAVAILABLE_CONFIRM,
  BATCH_UNAVAILABLE_NOTE,
  MAX_BATCH_CALLS,
} from "@/config/batching";
import { SWAP_VENUES } from "@/config/execution";
import { APPROVAL_GAS_UNITS, SWAP_GAS_UNITS } from "@/config/review";
import { guardedSendBatch, type ProposedSwap } from "@/lib/aegis-guard";
import {
  atomicSupport,
  batchFreshBalances,
  batchSwapGasUnits,
  batchSwapOutcomes,
  buildBatchCalls,
  combinesActions,
  cumulativeSells,
  planBatchGroups,
  quoteIncrements,
} from "@/lib/batching";
import { checkSwapReceipt, poolAbi, routerAbi, venueTokens } from "@/lib/execution";
import { buildReviewPlan, type ReviewInput } from "@/lib/review";
import { DEFAULT_RISK_LIMITS } from "@/lib/risk-limits";

const venue = SWAP_VENUES.testnet!;
const tokens = venueTokens(venue, SUPPORTED_ASSETS.testnet);
const OPERATOR: Address = "0x1111111111111111111111111111111111111111";
const OTHER: Address = "0x2222222222222222222222222222222222222222";
const eth = (n: string) => parseUnits(n, 18);
const usdg = (n: string) => parseUnits(n, 6);
const TX = `0x${"cd".repeat(32)}` as Hex;

function input(overrides: Partial<ReviewInput> = {}): ReviewInput {
  return {
    capital: { asset: "ETH", units: eth("0.00005") },
    allocation: null,
    steps: [],
    limits: { ...DEFAULT_RISK_LIMITS },
    limitsSource: "default",
    ...overrides,
  };
}

/** A pool Swap event: WETH is token0, USDG token1 on the testnet venue. */
function swapLog(amount0: bigint, amount1: bigint, sender: Address = venue.router) {
  return {
    address: venue.pool,
    topics: encodeEventTopics({ abi: poolAbi, eventName: "Swap", args: { sender, recipient: OPERATOR } }) as Hex[],
    data: encodeAbiParameters(
      [{ type: "int256" }, { type: "int256" }, { type: "uint160" }, { type: "uint128" }, { type: "int24" }],
      [amount0, amount1, BigInt(1), BigInt(1), 0],
    ),
  };
}

function proposal(partial: Partial<ProposedSwap> = {}): ProposedSwap {
  return {
    sellAsset: "ETH",
    buyAsset: "USDG",
    capitalAsset: "ETH",
    sellAmount: BigInt(1_000),
    quotedBuyAmount: BigInt(4_000),
    minBuyAmount: BigInt(3_980),
    referenceBuyAmount: BigInt(4_000),
    estimatedGasFeeWei: BigInt(1),
    freshBalances: { sellAsset: BigInt(10_000), eth: BigInt(10_000) },
    valuation: { startingValue: BigInt(10_000), valueAfter: BigInt(9_990), buyAssetValueAfter: BigInt(3_980) },
    ...partial,
  };
}

describe("batching config", () => {
  it("never promises profit in its wording", () => {
    const text = [
      BATCH_OPTION_LABEL,
      BATCH_OPTION_HELP,
      BATCH_READY_NOTE,
      BATCH_UNAVAILABLE_NOTE,
      BATCH_UNAVAILABLE_CONFIRM,
      BATCH_NOTHING_TO_COMBINE_NOTE,
      BATCH_CHECKING_NOTE,
      BATCH_OFF_NOTE,
    ].join(" ");
    expect(text).not.toMatch(/profit|guarantee|returns?|yield|earn/i);
  });
});

describe("atomicSupport", () => {
  it("reads the EIP-5792 atomic status for the chain", () => {
    expect(atomicSupport({ atomic: { status: "supported" } })).toBe("supported");
    expect(atomicSupport({ atomic: { status: "ready" } })).toBe("ready");
    expect(atomicSupport({ atomic: { status: "unsupported" } })).toBe("unsupported");
  });

  it("treats a missing or odd answer as unsupported", () => {
    expect(atomicSupport(undefined)).toBe("unsupported");
    expect(atomicSupport({})).toBe("unsupported");
    expect(atomicSupport({ atomic: true })).toBe("unsupported");
    expect(atomicSupport({ atomic: { status: "maybe" } })).toBe("unsupported");
    expect(atomicSupport("supported")).toBe("unsupported");
  });
});

describe("planBatchGroups", () => {
  it("puts the opening exact-amount steps in one batch and each share step on its own", () => {
    const plan = buildReviewPlan(
      input({
        allocation: { ETH: 5_000, USDG: 5_000 },
        steps: [
          { action: "SWAP", sell: "ETH", buy: "USDG", percentBps: 5_000 },
          { action: "SWAP", sell: "USDG", buy: "ETH", percentBps: 10_000 },
        ],
      }),
      null,
    );
    // 1: PRISM ETH→USDG (exact), 2: ETH→USDG 50% of the ETH left (exact), 3: USDG→ETH (share: approval + swap).
    expect(plan.steps.map((s) => s.sellAmount.kind)).toEqual(["exact", "exact", "share"]);
    const groups = planBatchGroups(plan);
    expect(groups).toEqual([
      { steps: [1, 2], calls: 2 },
      { steps: [3], calls: 2 },
    ]);
    expect(combinesActions(groups)).toBe(true);
  });

  it("counts the approval of a token sale, so USDG capital batches approve + swap", () => {
    const plan = buildReviewPlan(input({ capital: { asset: "USDG", units: usdg("0.05") }, allocation: { ETH: 5_000, USDG: 5_000 } }), null);
    expect(planBatchGroups(plan)).toEqual([{ steps: [1], calls: 2 }]);
  });

  it("finds nothing to combine when every step is one ETH swap", () => {
    const plan = buildReviewPlan(input({ steps: [{ action: "SWAP", sell: "ETH", buy: "USDG", percentBps: 5_000 }] }), null);
    const groups = planBatchGroups(plan);
    expect(groups).toEqual([{ steps: [1], calls: 1 }]);
    expect(combinesActions(groups)).toBe(false);
    expect(combinesActions([])).toBe(false);
  });

  it("starts with a share step on its own when the plan opens with one", () => {
    const groups = planBatchGroups({
      steps: [
        { ...buildReviewPlan(input({ steps: [{ action: "SWAP", sell: "ETH", buy: "USDG", percentBps: 5_000 }] }), null).steps[0], sellAmount: { kind: "share", percentBps: 5_000, receivedInSteps: [], knownUnits: BigInt(0) } },
      ],
    });
    expect(groups).toEqual([{ steps: [1], calls: 1 }]);
  });

  it("never puts more than the call limit in one batch", () => {
    const one = buildReviewPlan(input({ capital: { asset: "USDG", units: usdg("1") }, allocation: { ETH: 5_000, USDG: 5_000 } }), null).steps[0];
    const steps = Array.from({ length: 7 }, (_, i) => ({ ...one, number: i + 1 }));
    const groups = planBatchGroups({ steps });
    expect(groups[0].calls).toBeLessThanOrEqual(MAX_BATCH_CALLS);
    expect(groups[0].steps).toEqual([1, 2, 3, 4, 5, 6]);
    expect(groups[1]).toEqual({ steps: [7], calls: 2 });
  });
});

describe("batch quotes", () => {
  const sells = [
    { sell: "ETH" as const, buy: "USDG" as const, sellAmount: BigInt(100) },
    { sell: "ETH" as const, buy: "USDG" as const, sellAmount: BigInt(50) },
    { sell: "USDG" as const, buy: "ETH" as const, sellAmount: BigInt(7) },
  ];

  it("quotes running totals per direction", () => {
    expect(cumulativeSells(sells)).toEqual([BigInt(100), BigInt(150), BigInt(7)]);
  });

  it("gives each swap the extra amount its running total buys", () => {
    // Price impact: 100 buys 400, 150 buys 590 → the second swap's own quote is 190.
    expect(quoteIncrements(sells, [BigInt(400), BigInt(590), BigInt(1)])).toEqual([BigInt(400), BigInt(190), BigInt(1)]);
  });

  it("never gives a negative quote", () => {
    expect(quoteIncrements(sells.slice(0, 2), [BigInt(400), BigInt(390)])).toEqual([BigInt(400), BigInt(0)]);
  });
});

describe("batchSwapGasUnits", () => {
  it("assumes swap gas, plus approval gas when selling a token", () => {
    expect(batchSwapGasUnits("ETH")).toBe(SWAP_GAS_UNITS);
    expect(batchSwapGasUnits("USDG")).toBe(SWAP_GAS_UNITS + APPROVAL_GAS_UNITS);
  });
});

describe("batchFreshBalances", () => {
  it("takes the earlier swaps of the batch and their fees off the wallet balances", () => {
    const wallet = { ETH: BigInt(1_000), USDG: BigInt(500) };
    expect(batchFreshBalances(wallet, [], "ETH")).toEqual({ sellAsset: BigInt(1_000), eth: BigInt(1_000) });
    const earlier = [
      { sellAsset: "ETH" as const, sellAmount: BigInt(300), estimatedGasFeeWei: BigInt(10) },
      { sellAsset: "USDG" as const, sellAmount: BigInt(200), estimatedGasFeeWei: BigInt(20) },
    ];
    expect(batchFreshBalances(wallet, earlier, "ETH")).toEqual({ sellAsset: BigInt(670), eth: BigInt(670) });
    expect(batchFreshBalances(wallet, earlier, "USDG")).toEqual({ sellAsset: BigInt(300), eth: BigInt(670) });
  });

  it("keeps an unreadable balance unreadable and never goes below 0", () => {
    expect(batchFreshBalances({ ETH: null, USDG: BigInt(5) }, [], "USDG")).toEqual({ sellAsset: BigInt(5), eth: null });
    const big = [{ sellAsset: "USDG" as const, sellAmount: BigInt(9), estimatedGasFeeWei: BigInt(0) }];
    expect(batchFreshBalances({ ETH: BigInt(1), USDG: BigInt(5) }, big, "USDG").sellAsset).toBe(BigInt(0));
  });
});

describe("buildBatchCalls", () => {
  it("adds an approval of exactly the swap amount before each token sale", () => {
    const calls = buildBatchCalls(
      venue,
      tokens,
      [
        { sellAsset: "ETH", buyAsset: "USDG", sellAmount: BigInt(25), minBuyAmount: BigInt(90) },
        { sellAsset: "USDG", buyAsset: "ETH", sellAmount: BigInt(40), minBuyAmount: BigInt(9) },
      ],
      OPERATOR,
      BigInt(1_000),
    );
    expect(calls.map((c) => c.to)).toEqual([venue.router, tokens.USDG, venue.router]);
    expect(calls[0].value).toBe(BigInt(25));
    const approve = decodeFunctionData({ abi: erc20Abi, data: calls[1].data });
    expect(approve.functionName).toBe("approve");
    expect(approve.args).toEqual([venue.router, BigInt(40)]);
    expect(calls[1].value).toBe(BigInt(0));
    expect(decodeFunctionData({ abi: routerAbi, data: calls[2].data }).functionName).toBe("multicall");
  });
});

describe("guardedSendBatch", () => {
  it("sends the batch only when every swap passes THE AEGIS", async () => {
    let sent = 0;
    const result = await guardedSendBatch(DEFAULT_RISK_LIMITS, [proposal(), proposal()], async (swaps) => {
      sent = swaps.length;
      return "id";
    });
    expect(result).toEqual({ sent: true, result: "id" });
    expect(sent).toBe(2);
  });

  it("sends nothing when one swap breaks a limit, and names it", async () => {
    let called = false;
    const result = await guardedSendBatch(
      DEFAULT_RISK_LIMITS,
      [proposal(), proposal({ freshBalances: { sellAsset: BigInt(0), eth: BigInt(0) } })],
      async () => {
        called = true;
      },
    );
    expect(called).toBe(false);
    expect(result.sent).toBe(false);
    if (!result.sent) {
      expect(result.blocked.map((b) => b.index)).toEqual([1]);
      expect(result.blocked[0].violations.map((v) => v.code)).toContain("BALANCE");
    }
  });

  it("never sends an empty batch", async () => {
    let called = false;
    const result = await guardedSendBatch(DEFAULT_RISK_LIMITS, [], async () => {
      called = true;
    });
    expect(called).toBe(false);
    expect(result.sent).toBe(false);
  });
});

describe("batch receipts", () => {
  const sellEth = swapLog(BigInt(25), BigInt(-50));
  const sellEth2 = swapLog(BigInt(10), BigInt(-19));

  it("matches the router's swaps to the batch's swaps in order", () => {
    const outcomes = batchSwapOutcomes([{ transactionHash: TX, logs: [sellEth, swapLog(BigInt(1), BigInt(-1), OTHER), sellEth2] }], venue, tokens, 2);
    expect(outcomes).toEqual([
      { txHash: TX, swapIndex: 0, result: { sold: { asset: "ETH", units: BigInt(25) }, received: { asset: "USDG", units: BigInt(50) } } },
      { txHash: TX, swapIndex: 1, result: { sold: { asset: "ETH", units: BigInt(10) }, received: { asset: "USDG", units: BigInt(19) } } },
    ]);
  });

  it("returns null when the number of swaps differs", () => {
    expect(batchSwapOutcomes([{ transactionHash: TX, logs: [sellEth] }], venue, tokens, 2)).toBeNull();
  });

  it("server check: accepts a batch sent from the Operator to itself, one swap at a time", () => {
    const receipt = { from: OPERATOR, to: OPERATOR, status: "success" as const, logs: [sellEth, sellEth2] };
    expect(checkSwapReceipt(receipt, OPERATOR, venue, tokens, 1)).toEqual({
      ok: true,
      status: "confirmed",
      result: { sold: { asset: "ETH", units: BigInt(10) }, received: { asset: "USDG", units: BigInt(19) } },
    });
    expect(checkSwapReceipt(receipt, OPERATOR, venue, tokens, 2)).toMatchObject({ ok: false });
  });

  it("server check: ignores pool swaps that the venue's router did not send", () => {
    const receipt = { from: OPERATOR, to: OPERATOR, status: "success" as const, logs: [swapLog(BigInt(25), BigInt(-50), OTHER)] };
    expect(checkSwapReceipt(receipt, OPERATOR, venue, tokens, 0)).toMatchObject({ ok: false });
  });

  it("server check: a reverted batch is recorded as failed; other targets are refused", () => {
    expect(checkSwapReceipt({ from: OPERATOR, to: OPERATOR, status: "reverted", logs: [] }, OPERATOR, venue, tokens)).toEqual({
      ok: true,
      status: "failed",
    });
    expect(checkSwapReceipt({ from: OPERATOR, to: OTHER, status: "success", logs: [sellEth] }, OPERATOR, venue, tokens)).toMatchObject({ ok: false });
    expect(checkSwapReceipt({ from: OPERATOR, to: venue.router, status: "success", logs: [sellEth] }, OPERATOR, venue, tokens, 1)).toMatchObject({
      ok: false,
    });
  });
});
