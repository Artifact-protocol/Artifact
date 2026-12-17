import { describe, expect, it } from "vitest";
import { parseUnits } from "viem";
import {
  APPROVAL_GAS_UNITS,
  FEE_NOTE,
  NO_ACTIONS_NOTE,
  RECEIVED_NOTE,
  REVIEW_HELP,
  SWAP_GAS_UNITS,
} from "@/config/review";
import type { ConfigurationView } from "@/lib/configuration";
import { buildReviewPlan, formatFeeEth, reviewInputFromView, stepFeeWei, stepList, type ReviewInput } from "@/lib/review";
import { DEFAULT_RISK_LIMITS, DEFAULT_RISK_LIMITS_INPUT } from "@/lib/risk-limits";

const usdg = (n: string) => parseUnits(n, 6);
const eth = (n: string) => parseUnits(n, 18);
const GWEI = BigInt(1_000_000_000);

function input(overrides: Partial<ReviewInput> = {}): ReviewInput {
  return {
    capital: { asset: "USDG", units: usdg("100") },
    allocation: null,
    steps: [],
    limits: { ...DEFAULT_RISK_LIMITS },
    limitsSource: "default",
    ...overrides,
  };
}

function view(overrides: Partial<ConfigurationView> = {}): ConfigurationView {
  return {
    id: "c1",
    name: "Test",
    capital: { asset: "USDG", amount: "100" },
    objective: "MIN_TRANSACTION_COST",
    artifacts: ["GAUNTLET"],
    riskLimits: { source: "default", values: DEFAULT_RISK_LIMITS_INPUT },
    allocation: null,
    workflow: null,
    chronos: null,
    activatedAt: null,
    lastExecution: null,
    createdAt: "2026-12-13T00:00:00.000Z",
    updatedAt: "2026-12-13T00:00:00.000Z",
    ...overrides,
  };
}

describe("review config", () => {
  it("never promises profit in its wording", () => {
    const text = [REVIEW_HELP, RECEIVED_NOTE, FEE_NOTE, NO_ACTIONS_NOTE].join(" ");
    expect(text).not.toMatch(/profit|guarantee|\breturns?\b|yield|earn/i);
  });
});

describe("buildReviewPlan", () => {
  it("has no steps without allocation rules or workflow", () => {
    const plan = buildReviewPlan(input(), GWEI);
    expect(plan.steps).toEqual([]);
    expect(plan.fees).toEqual({ feePerGasWei: GWEI, transactionCount: 0, totalWei: BigInt(0), overLimitCount: 0 });
  });

  it("puts THE PRISM split swap first with an exact amount, then the workflow steps", () => {
    const plan = buildReviewPlan(
      input({
        allocation: { ETH: 4_000, USDG: 6_000 },
        steps: [
          { action: "SWAP", sell: "USDG", buy: "ETH", percentBps: 5_000 },
          { action: "SWAP", sell: "ETH", buy: "USDG", percentBps: 2_500 },
        ],
      }),
      GWEI,
    );
    expect(plan.steps.map((s) => [s.number, s.source, s.sell, s.buy])).toEqual([
      [1, "prism", "USDG", "ETH"],
      [2, "gauntlet", "USDG", "ETH"],
      [3, "gauntlet", "ETH", "USDG"],
    ]);
    expect(plan.steps[0].sellAmount).toEqual({ kind: "exact", units: usdg("40") });
    expect(plan.steps[0].percentBps).toBe(4_000);
    // 50% of the 60 USDG kept by the split.
    expect(plan.steps[1].sellAmount).toEqual({ kind: "exact", units: usdg("30") });
    // ETH only comes from swaps, so its amount depends on their quotes.
    expect(plan.steps[2].sellAmount).toEqual({
      kind: "share",
      percentBps: 2_500,
      receivedInSteps: [1, 2],
      knownUnits: BigInt(0),
    });
    expect(plan.steps.every((s) => s.received === "quote")).toBe(true);
  });

  it("keeps exact amounts while the sold asset only came from the capital", () => {
    const plan = buildReviewPlan(
      input({
        steps: [
          { action: "SWAP", sell: "USDG", buy: "ETH", percentBps: 2_500 },
          { action: "SWAP", sell: "USDG", buy: "ETH", percentBps: 10_000 },
        ],
      }),
      GWEI,
    );
    expect(plan.steps[0].sellAmount).toEqual({ kind: "exact", units: usdg("25") });
    expect(plan.steps[1].sellAmount).toEqual({ kind: "exact", units: usdg("75") });
  });

  it("shows a share including the known part once the sold asset was also bought", () => {
    const plan = buildReviewPlan(
      input({
        steps: [
          { action: "SWAP", sell: "USDG", buy: "ETH", percentBps: 5_000 },
          { action: "SWAP", sell: "ETH", buy: "USDG", percentBps: 10_000 },
          { action: "SWAP", sell: "USDG", buy: "ETH", percentBps: 5_000 },
        ],
      }),
      GWEI,
    );
    expect(plan.steps[2].sellAmount).toEqual({
      kind: "share",
      percentBps: 5_000,
      receivedInSteps: [2],
      knownUnits: usdg("50"),
    });
  });

  it("forgets what an asset received once 100% of it is sold", () => {
    const plan = buildReviewPlan(
      input({
        steps: [
          { action: "SWAP", sell: "USDG", buy: "ETH", percentBps: 10_000 },
          { action: "SWAP", sell: "ETH", buy: "USDG", percentBps: 10_000 },
          { action: "SWAP", sell: "USDG", buy: "ETH", percentBps: 10_000 },
          { action: "SWAP", sell: "ETH", buy: "USDG", percentBps: 5_000 },
        ],
      }),
      GWEI,
    );
    expect(plan.steps[3].sellAmount).toMatchObject({ kind: "share", receivedInSteps: [3] });
  });

  it("adds an approval transaction when a token is sold and estimates fees from the fee per gas", () => {
    const plan = buildReviewPlan(
      input({
        capital: { asset: "ETH", units: eth("1") },
        steps: [
          { action: "SWAP", sell: "ETH", buy: "USDG", percentBps: 5_000 },
          { action: "SWAP", sell: "USDG", buy: "ETH", percentBps: 5_000 },
        ],
      }),
      GWEI,
    );
    expect(plan.steps[0].transactions.map((t) => t.kind)).toEqual(["swap"]);
    expect(plan.steps[1].transactions.map((t) => t.kind)).toEqual(["approval", "swap"]);
    expect(stepFeeWei(plan.steps[0])).toBe(SWAP_GAS_UNITS * GWEI);
    expect(stepFeeWei(plan.steps[1])).toBe((APPROVAL_GAS_UNITS + SWAP_GAS_UNITS) * GWEI);
    expect(plan.fees.transactionCount).toBe(3);
    expect(plan.fees.totalWei).toBe((APPROVAL_GAS_UNITS + SWAP_GAS_UNITS * BigInt(2)) * GWEI);
    expect(plan.fees.overLimitCount).toBe(0);
  });

  it("flags transactions whose estimate is above THE AEGIS fee limit", () => {
    // 0.001 ETH default limit; 250,000 gas × 10 gwei = 0.0025 ETH (over), 60,000 × 10 gwei = 0.0006 ETH (under).
    const plan = buildReviewPlan(
      input({ steps: [{ action: "SWAP", sell: "USDG", buy: "ETH", percentBps: 5_000 }] }),
      GWEI * BigInt(10),
    );
    expect(plan.steps[0].transactions.map((t) => t.overFeeLimit)).toEqual([false, true]);
    expect(plan.fees.overLimitCount).toBe(1);
  });

  it("leaves fees unknown when the fee per gas could not be read", () => {
    const plan = buildReviewPlan(input({ steps: [{ action: "SWAP", sell: "USDG", buy: "ETH", percentBps: 5_000 }] }), null);
    expect(plan.fees.totalWei).toBeNull();
    expect(plan.fees.overLimitCount).toBe(0);
    expect(stepFeeWei(plan.steps[0])).toBeNull();
  });

  it("carries the limits that apply", () => {
    const limits = { ...DEFAULT_RISK_LIMITS, maxDrawdownBps: 500 };
    const plan = buildReviewPlan(input({ limits, limitsSource: "aegis" }), GWEI);
    expect(plan.limits).toEqual(limits);
    expect(plan.limitsSource).toBe("aegis");
  });
});

describe("reviewInputFromView", () => {
  it("reads a saved configuration with allocation rules and workflow", () => {
    const check = reviewInputFromView(
      view({
        riskLimits: { source: "aegis", values: { ...DEFAULT_RISK_LIMITS_INPUT, maxDrawdown: "5" } },
        allocation: { ETH: "40", USDG: "60" },
        workflow: [{ action: "SWAP", sell: "ETH", buy: "USDG", percent: "50" }],
      }),
    );
    expect(check).toEqual({
      ok: true,
      input: {
        capital: { asset: "USDG", units: usdg("100") },
        allocation: { ETH: 4_000, USDG: 6_000 },
        steps: [{ action: "SWAP", sell: "ETH", buy: "USDG", percentBps: 5_000 }],
        limits: { ...DEFAULT_RISK_LIMITS, maxDrawdownBps: 500 },
        limitsSource: "aegis",
        reactor: null,
      },
    });
  });

  it("refuses configurations without capital or with unreadable parts", () => {
    expect(reviewInputFromView(view({ capital: null })).ok).toBe(false);
    expect(reviewInputFromView(view({ capital: { asset: "USDG", amount: "abc" } })).ok).toBe(false);
    expect(reviewInputFromView(view({ allocation: { ETH: "10", USDG: "10" } })).ok).toBe(false);
    expect(reviewInputFromView(view({ workflow: [{ action: "SWAP", sell: "ETH", buy: "USDG", percent: "50" }] })).ok).toBe(false);
  });
});

describe("formatting", () => {
  it("rounds fees up to 8 decimals", () => {
    expect(formatFeeEth(BigInt(0))).toBe("0");
    expect(formatFeeEth(BigInt(1))).toBe("0.00000001");
    expect(formatFeeEth(BigInt(1_234_567_890_123))).toBe("0.00000124");
    expect(formatFeeEth(eth("0.00025"))).toBe("0.00025");
    expect(formatFeeEth(eth("1.5"))).toBe("1.5");
  });

  it("lists step numbers", () => {
    expect(stepList([2])).toBe("step 2");
    expect(stepList([1, 3])).toBe("steps 1 and 3");
    expect(stepList([1, 2, 4])).toBe("steps 1, 2 and 4");
  });
});
