import { encodeAbiParameters, encodeEventTopics, type Address, type Hex } from "viem";
import { afterEach, describe, expect, it } from "vitest";
import { SUPPORTED_ASSETS } from "@/config/assets";
import { SWAP_VENUES } from "@/config/execution";
import { STEAKHOUSE_USDG_VAULT, TESTNET_TEST_VAULT, testnetTestVault, YIELD_INTEGRATIONS } from "@/config/reactor";
import { DEFAULT_RISK_LIMITS } from "@/lib/risk-limits";
import { checkTransaction } from "@/lib/aegis-guard";
import { planBatchGroups, combinesActions } from "@/lib/batching";
import { fitWorkflow, vaultAssetOf } from "@/lib/echo";
import { buildProposedSwap, holdingsValue, sellUnitsFor, startingHoldingsFor, venueTokens } from "@/lib/execution";
import { checkApprovalReceipt, checkSentTransaction } from "@/lib/monitoring";
import { configurationPerformance, toPerformanceView, type PerformanceRecord } from "@/lib/performance";
import { canActivate } from "@/lib/reactor";
import { checkVaultReceipt, encodeDeposit, encodeRedeem, vaultAbi, vaultProblem, vaultRate } from "@/lib/reactor-vault";
import { buildReviewPlan, reviewInputFromView } from "@/lib/review";
import { getTemplate, templateDraft, templateStatus } from "@/lib/templates";
import { parseWorkflow, readStoredWorkflow, toStoredWorkflow } from "@/lib/workflow";
import type { ConfigurationView } from "@/lib/configuration";

const VAULT = "0x00000000000000000000000000000000000000aa" as Address;
const OPERATOR = "0x00000000000000000000000000000000000000a1" as Address;
const integration = testnetTestVault(VAULT);
const venue = SWAP_VENUES.testnet!;
const tokens = venueTokens(venue, SUPPORTED_ASSETS.testnet);
const original = { ...YIELD_INTEGRATIONS };

afterEach(() => {
  YIELD_INTEGRATIONS.testnet = original.testnet;
  YIELD_INTEGRATIONS.mainnet = original.mainnet;
});

describe("THE REACTOR integration config", () => {
  it("is on with the testnet test vault and, since the testnet test passed, Morpho Steakhouse USDG on mainnet", () => {
    expect(YIELD_INTEGRATIONS.testnet).toEqual(testnetTestVault(TESTNET_TEST_VAULT));
    expect(TESTNET_TEST_VAULT).toBe("0x49185B5520a5EcF86d6FB481E77a83eaB808D4Ab");
    expect(YIELD_INTEGRATIONS.mainnet).toBe(STEAKHOUSE_USDG_VAULT);
    expect(canActivate("REACTOR", "testnet")).toBe(true);
    expect(canActivate("REACTOR", "mainnet")).toBe(true);
  });

  it("values and shows 18-decimal Morpho shares over 6-decimal USDG", () => {
    // Read on mainnet 2026-12-15: convertToAssets(1e18 shares) = 1,016,478 USDG units.
    const rate = vaultRate(STEAKHOUSE_USDG_VAULT, BigInt(1_016_478));
    const shares = BigInt("983788268171035022"); // previewDeposit(1 USDG) that day
    const h = { USDG: BigInt(0), ETH: BigInt(0), REACTOR: shares };
    const value = holdingsValue(h, tokens, BigInt(2) ** BigInt(96), rate);
    expect(value).toBeGreaterThanOrEqual(BigInt(999_999));
    expect(value).toBeLessThanOrEqual(BigInt(1_000_000));
    const records: PerformanceRecord[] = [
      {
        id: "m1",
        configurationId: "cfg-m",
        configurationName: "Yield",
        runId: "m1",
        kind: "deposit",
        status: "confirmed",
        sold: { asset: "USDG", units: BigInt(1_000_000) },
        received: { asset: "REACTOR", units: shares },
        feeWei: BigInt(0),
        capital: { asset: "USDG", units: BigInt(1_000_000) },
        currentCapital: null,
        createdAt: new Date(Date.UTC(2026, 11, 15)),
      },
    ];
    const shown = toPerformanceView(configurationPerformance(records, tokens, BigInt(2) ** BigInt(96), rate), { asset: "USDG", shareDecimals: 18 });
    expect(shown.reactor).toMatchObject({ shares: shares.toString(), sharesAmount: "0.983788268171035022", deposited: "1" });
  });

  it("names the researched mainnet vault: Morpho Steakhouse USDG, USDG only, gates checked", () => {
    expect(STEAKHOUSE_USDG_VAULT.vault).toBe("0xBeEff033F34C046626B8D0A041844C5d1A5409dd");
    expect(STEAKHOUSE_USDG_VAULT.asset).toBe("USDG");
    expect(STEAKHOUSE_USDG_VAULT.shareDecimals).toBe(18);
    expect(STEAKHOUSE_USDG_VAULT.gates).toBe(true);
    expect(integration).toMatchObject({ asset: "USDG", shareDecimals: 6, gates: false });
  });
});

describe("THE GAUNTLET with THE REACTOR steps", () => {
  const deposit = { action: "DEPOSIT", sell: "USDG", buy: "REACTOR", percent: "50" };
  const withdraw = { action: "WITHDRAW", sell: "REACTOR", buy: "USDG", percent: "100" };

  it("refuses deposit and withdraw without THE REACTOR and an integration", () => {
    const check = parseWorkflow([deposit], ["USDG"]);
    expect(check.ok).toBe(false);
    if (!check.ok) expect(check.errors[0]).toMatchObject({ step: 0, field: "action" });
  });

  it("stores vault steps in their fixed form, whatever the request sends for the assets", () => {
    const check = parseWorkflow([{ action: "DEPOSIT", sell: "ETH", buy: "ETH", percent: "50" }, withdraw], ["USDG"], { reactorAsset: "USDG" });
    expect(check).toEqual({
      ok: true,
      steps: [
        { action: "DEPOSIT", sell: "USDG", buy: "REACTOR", percentBps: 5_000 },
        { action: "WITHDRAW", sell: "REACTOR", buy: "USDG", percentBps: 10_000 },
      ],
    });
    if (check.ok) expect(readStoredWorkflow(toStoredWorkflow(check.steps))).toEqual(check.steps);
  });

  it("needs USDG held to deposit, and refuses a withdrawal after one of 100%", () => {
    const noUsdg = parseWorkflow([deposit], ["ETH"], { reactorAsset: "USDG" });
    expect(noUsdg.ok).toBe(false);
    const twice = parseWorkflow([withdraw, withdraw], ["ETH"], { reactorAsset: "USDG" });
    expect(twice.ok).toBe(false);
    if (!twice.ok) expect(twice.errors.map((e) => e.step)).toEqual([1]);
    // After a withdrawal the Machine holds USDG, so it can deposit or swap it.
    expect(parseWorkflow([withdraw, deposit], ["ETH"], { reactorAsset: "USDG" }).ok).toBe(true);
  });

  it("never lets a swap step use REACTOR shares, and stored swaps of REACTOR are unreadable", () => {
    const swap = parseWorkflow([{ action: "SWAP", sell: "REACTOR", buy: "USDG", percent: "50" }], ["USDG"], { reactorAsset: "USDG" });
    expect(swap.ok).toBe(false);
    expect(readStoredWorkflow({ steps: [{ action: "SWAP", sell: "REACTOR", buy: "USDG", percentBps: 5_000 }] })).toBeNull();
    expect(readStoredWorkflow({ steps: [{ action: "DEPOSIT", sell: "USDG", buy: "ETH", percentBps: 5_000 }] })).toBeNull();
  });
});

function view(workflow: ConfigurationView["workflow"], artifacts: ConfigurationView["artifacts"]): ConfigurationView {
  return {
    id: "cfg-1",
    name: "Yield",
    artifacts,
    capital: { asset: "USDG", amount: "10" },
    objective: "MAX_OUTCOME_WITHIN_DRAWDOWN",
    riskLimits: { source: "default", values: { maxDrawdown: "10", maxSlippage: "0.5", maxAssetExposure: "60", maxGasFee: "0.001", maxPriceDeviation: "2" } },
    allocation: null,
    workflow,
  } as unknown as ConfigurationView;
}

describe("review and execution of THE REACTOR steps", () => {
  const steps = [
    { action: "DEPOSIT" as const, sell: "USDG" as const, buy: "REACTOR" as const, percent: "50" },
    { action: "WITHDRAW" as const, sell: "REACTOR" as const, buy: "USDG" as const, percent: "100" },
  ];

  it("cannot be reviewed while the network has no integration", () => {
    YIELD_INTEGRATIONS.testnet = null;
    expect(reviewInputFromView(view(steps, ["GAUNTLET", "AEGIS", "REACTOR"])).ok).toBe(false);
  });

  it("plans an exact deposit with an approval, then a withdrawal of the position, never batched", () => {
    YIELD_INTEGRATIONS.testnet = integration;
    const input = reviewInputFromView(view(steps, ["GAUNTLET", "AEGIS", "REACTOR"]));
    expect(input.ok).toBe(true);
    if (!input.ok) return;
    const plan = buildReviewPlan(input.input, BigInt(1_000));
    expect(plan.reactor).toEqual(integration);
    expect(plan.steps[0]).toMatchObject({ action: "DEPOSIT", sellAmount: { kind: "exact", units: BigInt(5_000_000) }, received: "preview" });
    expect(plan.steps[0].transactions.map((t) => t.kind)).toEqual(["approval", "deposit"]);
    expect(plan.steps[1]).toMatchObject({ action: "WITHDRAW", sellAmount: { kind: "position", percentBps: 10_000, receivedInSteps: [1] } });
    expect(plan.steps[1].transactions.map((t) => t.kind)).toEqual(["withdraw"]);
    const groups = planBatchGroups(plan);
    expect(groups.every((g) => g.vault)).toBe(true);
    expect(combinesActions(groups)).toBe(false);
  });

  it("withdraws a share of the Machine's position from earlier runs", () => {
    YIELD_INTEGRATIONS.testnet = integration;
    const input = reviewInputFromView(view([steps[1]], ["GAUNTLET", "AEGIS", "REACTOR"]));
    if (!input.ok) throw new Error(input.error);
    const plan = buildReviewPlan(input.input, null);
    const holdings = startingHoldingsFor(plan.capital, ["ETH", "USDG"], BigInt(7_000_000));
    expect(sellUnitsFor(plan.steps[0], holdings)).toBe(BigInt(7_000_000));
  });
});

describe("THE AEGIS on a vault action", () => {
  const SQRT_P4 = BigInt(2) * BigInt(2) ** BigInt(96); // not used for USDG-only values
  const rate = vaultRate(integration, BigInt(1_000_000)); // 1 share = 1 USDG
  const base = {
    sell: "USDG" as const,
    buy: "REACTOR" as const,
    capitalAsset: "USDG" as const,
    sellAmount: BigInt(400),
    quotedBuyAmount: BigInt(400),
    maxSlippageBps: 50,
    sqrtPriceX96: SQRT_P4,
    estimatedGasFeeWei: BigInt(0),
    freshBalances: { sellAsset: BigInt(1_000), eth: BigInt(1_000) },
    holdings: { USDG: BigInt(1_000), ETH: BigInt(0), REACTOR: BigInt(0) },
    startingValue: BigInt(1_000),
    tokens,
    vault: rate,
  };

  it("allows a deposit within the limits and counts the position as its own exposure", () => {
    const ok = buildProposedSwap({ ...base, vaultAction: { referenceBuyAmount: BigInt(400), problem: null } });
    expect(ok.kind).toBe("vault");
    expect(ok.minBuyAmount).toBe(BigInt(400));
    expect(ok.valuation).toEqual({ startingValue: BigInt(1_000), valueAfter: BigInt(1_000), buyAssetValueAfter: BigInt(400) });
    expect(checkTransaction(DEFAULT_RISK_LIMITS, ok)).toEqual({ allowed: true, violations: [] });
    const all = buildProposedSwap({ ...base, sellAmount: BigInt(1_000), quotedBuyAmount: BigInt(1_000), vaultAction: { referenceBuyAmount: BigInt(1_000), problem: null } });
    const codes = checkTransaction(DEFAULT_RISK_LIMITS, all).violations;
    expect(codes.map((v) => v.code)).toEqual(["EXPOSURE"]);
    expect(codes[0].message).toContain("THE REACTOR position");
  });

  it("stops a preview below the share price, a vault problem, and a missing balance", () => {
    const low = buildProposedSwap({ ...base, quotedBuyAmount: BigInt(395), vaultAction: { referenceBuyAmount: BigInt(400), problem: null } });
    expect(checkTransaction(DEFAULT_RISK_LIMITS, low).violations.map((v) => v.code)).toEqual(["VAULT"]);
    const gated = buildProposedSwap({ ...base, vaultAction: { referenceBuyAmount: BigInt(400), problem: "gated" } });
    expect(checkTransaction(DEFAULT_RISK_LIMITS, gated).violations).toEqual([{ code: "VAULT", message: "gated" }]);
    const poor = buildProposedSwap({ ...base, freshBalances: { sellAsset: BigInt(10), eth: BigInt(1_000) }, vaultAction: { referenceBuyAmount: BigInt(400), problem: null } });
    expect(checkTransaction(DEFAULT_RISK_LIMITS, poor).violations.map((v) => v.code)).toEqual(["BALANCE"]);
  });

  it("does not hold a withdrawal back into the capital asset to the exposure limit", () => {
    const back = buildProposedSwap({
      ...base,
      sell: "REACTOR",
      buy: "USDG",
      sellAmount: BigInt(1_000),
      quotedBuyAmount: BigInt(1_000),
      freshBalances: { sellAsset: BigInt(1_000), eth: BigInt(1_000) },
      holdings: { USDG: BigInt(0), ETH: BigInt(0), REACTOR: BigInt(1_000) },
      vaultAction: { referenceBuyAmount: BigInt(1_000), problem: null },
    });
    expect(checkTransaction(DEFAULT_RISK_LIMITS, back)).toEqual({ allowed: true, violations: [] });
  });

  it("values REACTOR shares at the vault's share price, and at 0 without it", () => {
    const h = { USDG: BigInt(0), ETH: BigInt(0), REACTOR: BigInt(2_000_000) };
    expect(holdingsValue(h, tokens, SQRT_P4, vaultRate(integration, BigInt(1_100_000)))).toBe(BigInt(2_200_000));
    expect(holdingsValue(h, tokens, SQRT_P4, null)).toBe(BigInt(0));
  });
});

describe("vault checks and receipts", () => {
  const usdg = SUPPORTED_ASSETS.testnet[1].address!;

  it("finds vault problems: unreadable, wrong asset, gates", () => {
    expect(vaultProblem({ asset: usdg, expectedAsset: usdg, gates: null })).toBeNull();
    expect(vaultProblem({ asset: null, expectedAsset: usdg, gates: null })).toContain("could not be read");
    expect(vaultProblem({ asset: VAULT, expectedAsset: usdg, gates: null })).toContain("expected asset");
    const zero = "0x0000000000000000000000000000000000000000" as Address;
    expect(vaultProblem({ asset: usdg, expectedAsset: usdg, gates: [zero, zero, zero, zero] })).toBeNull();
    expect(vaultProblem({ asset: usdg, expectedAsset: usdg, gates: [zero, VAULT, zero, zero] })).toContain("restricts");
    expect(vaultProblem({ asset: usdg, expectedAsset: usdg, gates: [zero, null, zero, zero] })).toContain("could not be read");
  });

  it("encodes deposit and redeem to the vault, for the Operator", () => {
    expect(encodeDeposit(integration, BigInt(5), OPERATOR).to).toBe(VAULT);
    expect(encodeRedeem(integration, BigInt(5), OPERATOR).value).toBe(BigInt(0));
  });

  function depositLog(owner: Address): { address: Address; data: Hex; topics: Hex[] } {
    return {
      address: VAULT,
      topics: encodeEventTopics({ abi: vaultAbi, eventName: "Deposit", args: { sender: owner, owner } }) as Hex[],
      data: encodeAbiParameters([{ type: "uint256" }, { type: "uint256" }], [BigInt(5_000_000), BigInt(4_900_000)]),
    };
  }

  it("reads a confirmed deposit only from the Operator's own Deposit event", () => {
    const receipt = { from: OPERATOR, to: VAULT, status: "success" as const, logs: [depositLog(OPERATOR)] };
    expect(checkVaultReceipt(receipt, OPERATOR, integration, "deposit")).toEqual({
      ok: true,
      status: "confirmed",
      result: { sold: { asset: "USDG", units: BigInt(5_000_000) }, received: { asset: "REACTOR", units: BigInt(4_900_000) } },
    });
    const other = { ...receipt, logs: [depositLog("0x00000000000000000000000000000000000000b2")] };
    expect(checkVaultReceipt(other, OPERATOR, integration, "deposit").ok).toBe(false);
    expect(checkVaultReceipt({ ...receipt, to: venue.router }, OPERATOR, integration, "deposit").ok).toBe(false);
    expect(checkVaultReceipt({ ...receipt, status: "reverted", logs: [] }, OPERATOR, integration, "deposit")).toEqual({ ok: true, status: "failed" });
  });

  it("accepts vault transactions and approvals for the vault only with an integration", () => {
    expect(checkSentTransaction({ from: OPERATOR, to: VAULT }, OPERATOR, "deposit", venue, tokens).ok).toBe(false);
    expect(checkSentTransaction({ from: OPERATOR, to: VAULT }, OPERATOR, "withdraw", venue, tokens, integration).ok).toBe(true);
    const approval = {
      from: OPERATOR,
      to: usdg,
      status: "success" as const,
      logs: [
        {
          address: usdg,
          topics: encodeEventTopics({
            abi: [{ type: "event", name: "Approval", inputs: [{ name: "owner", type: "address", indexed: true }, { name: "spender", type: "address", indexed: true }, { name: "value", type: "uint256", indexed: false }] }],
            eventName: "Approval",
            args: { owner: OPERATOR, spender: VAULT },
          }) as Hex[],
          data: encodeAbiParameters([{ type: "uint256" }], [BigInt(7)]),
        },
      ],
    };
    expect(checkApprovalReceipt(approval, OPERATOR, venue, tokens).ok).toBe(false);
    expect(checkApprovalReceipt(approval, OPERATOR, venue, tokens, integration)).toEqual({
      ok: true,
      status: "confirmed",
      approved: { asset: "USDG", units: BigInt(7) },
    });
  });
});

describe("THE REACTOR position in performance", () => {
  const at = (m: number) => new Date(Date.UTC(2026, 11, 15, 10, m));
  const record = (id: string, kind: PerformanceRecord["kind"], sold: PerformanceRecord["sold"], received: PerformanceRecord["received"], m: number): PerformanceRecord => ({
    id,
    configurationId: "cfg-1",
    configurationName: "Yield",
    runId: id,
    kind,
    status: "confirmed",
    sold,
    received,
    feeWei: BigInt(0),
    capital: { asset: "USDG", units: BigInt(10_000_000) },
    currentCapital: null,
    createdAt: at(m),
  });

  it("adds deposits and withdrawals up and values the shares at the vault's share price", () => {
    const records = [
      record("r1", "deposit", { asset: "USDG", units: BigInt(4_000_000) }, { asset: "REACTOR", units: BigInt(4_000_000) }, 1),
      record("r2", "withdraw", { asset: "REACTOR", units: BigInt(1_000_000) }, { asset: "USDG", units: BigInt(1_050_000) }, 2),
    ];
    const SQRT = BigInt(2) ** BigInt(96);
    const p = configurationPerformance(records, tokens, SQRT, vaultRate(integration, BigInt(1_100_000)));
    // 3 shares at 1.1 USDG = 3.3 USDG; change = 3.3 + 1.05 − 4 = 0.35 USDG.
    expect(p.reactor).toEqual({ shares: BigInt(3_000_000), deposited: BigInt(4_000_000), withdrawn: BigInt(1_050_000), valueNow: BigInt(3_300_000), change: BigInt(350_000) });
    const shown = toPerformanceView(p, { asset: "USDG", shareDecimals: 6 });
    expect(shown.reactor).toMatchObject({ shares: "3000000", sharesAmount: "3", value: "3.3", change: "0.35" });
    expect(shown.holdings.map((h) => h.asset)).not.toContain("REACTOR");
    // Without the share price, neither the position's value nor the Machine's value is shown.
    const unknown = configurationPerformance(records, tokens, SQRT, null);
    expect(unknown.reactor?.valueNow).toBeNull();
    expect(unknown.value).toBeNull();
  });
});

describe("Quantum Echo and THE SINGULARITY with THE REACTOR", () => {
  it("keeps REACTOR steps in alternatives only while THE REACTOR stays", () => {
    const steps = [{ action: "DEPOSIT" as const, sell: "USDG" as const, buy: "REACTOR" as const, percentBps: 5_000 }];
    expect(vaultAssetOf(steps)).toBe("USDG");
    expect(fitWorkflow(steps, "USDG", null).steps).toEqual(steps);
    expect(fitWorkflow(steps, "USDG", null, null).dropped).toEqual([1]);
  });
});

describe("The Yield Machine template", () => {
  it("unlocks with an integration and starts with a deposit of half the USDG", () => {
    YIELD_INTEGRATIONS.testnet = null;
    expect(templateStatus(getTemplate("YIELD_MACHINE"), ["REACTOR", "CHRONOS", "AEGIS", "GAUNTLET"], "testnet")).toMatchObject({ loadable: false });
    YIELD_INTEGRATIONS.testnet = integration;
    expect(templateStatus(getTemplate("YIELD_MACHINE"), ["REACTOR", "CHRONOS", "AEGIS", "GAUNTLET"], "testnet")).toEqual({ loadable: true });
    const draft = templateDraft(getTemplate("YIELD_MACHINE"), Date.UTC(2026, 11, 15));
    expect(draft.workflow).toEqual([{ action: "DEPOSIT", sell: "USDG", buy: "REACTOR", percent: "50" }]);
    expect(parseWorkflow(draft.workflow, ["USDG"], { reactorAsset: "USDG" }).ok).toBe(true);
  });
});
