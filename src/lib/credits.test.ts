import { encodeAbiParameters, encodeEventTopics, encodeFunctionData, erc20Abi, parseUnits, type Address, type Hex } from "viem";
import { describe, expect, it } from "vitest";
import { ACCESS_LEVELS, ARTF_TOKEN } from "@/config/access";
import { CREDIT_PACKAGES, CREDIT_TREASURY, CREDITS_TEXT, DEFAULT_CREDIT_PRICES } from "@/config/credits";
import { findPromises } from "./promise-check";
import {
  acceptedCredits,
  checkPurchaseReceipt,
  checkPurchaseTransaction,
  costLine,
  creditCostBlocker,
  creditSetup,
  echoEvaluationCost,
  onDemandRunCost,
  packagePriceUnits,
  parseCreditPrices,
  type CreditSetup,
} from "./credits";

const OPERATOR: Address = "0x1111111111111111111111111111111111111111";
const TREASURY: Address = "0x2222222222222222222222222222222222222222";
const OTHER: Address = "0x3333333333333333333333333333333333333333";
const TOKEN = ARTF_TOKEN.testnet!;
const setup: CreditSetup = { token: TOKEN, treasury: TREASURY };
const TEN = parseUnits("10", 18);

function transferLog(from: Address, to: Address, value: bigint, token: Address = TOKEN.address) {
  return {
    address: token,
    topics: encodeEventTopics({ abi: erc20Abi, eventName: "Transfer", args: { from, to } }) as Hex[],
    data: encodeAbiParameters([{ type: "uint256" }], [value]),
  };
}

const transferInput = (to: Address, value: bigint) => encodeFunctionData({ abi: erc20Abi, functionName: "transfer", args: [to, value] });

describe("Compute Credits prices", () => {
  it("defaults to 1 ARTF per credit, 1 credit per extra run and 10 per extra Echo", () => {
    expect(parseCreditPrices(undefined, 18)).toEqual({ artfPerCreditUnits: parseUnits("1", 18), onDemandRun: 1, echoEvaluation: 10 });
    expect(parseCreditPrices("", 18).echoEvaluation).toBe(DEFAULT_CREDIT_PRICES.echoEvaluation);
  });

  it("reads the server setting and refuses anything malformed", () => {
    expect(parseCreditPrices(" 2.5, 3 ,20", 18)).toEqual({ artfPerCreditUnits: parseUnits("2.5", 18), onDemandRun: 3, echoEvaluation: 20 });
    for (const bad of ["1,1", "0,1,1", "-1,1,1", "1,0,10", "1,1.5,10", "abc,1,1", "1,1,10,4"]) {
      expect(() => parseCreditPrices(bad, 18), bad).toThrow();
    }
  });

  it("prices a package as credits × the price of one credit", () => {
    const prices = parseCreditPrices("1.5,1,10", 18);
    expect(packagePriceUnits(10, prices)).toBe(parseUnits("15", 18));
    expect(CREDIT_PACKAGES.length).toBeGreaterThan(0);
  });
});

describe("Compute Credits availability per network", () => {
  it("is not available on mainnet today (treasury set, but no mainnet $ARTF)", () => {
    expect(ARTF_TOKEN.mainnet).toBeNull();
    expect(CREDIT_TREASURY.mainnet).toBe("0x5DB3dfAd44a70FC9f4b733133AD0d43C7c3Fb3B2");
    expect(creditSetup("mainnet")).toBeNull();
  });

  it("is available on testnet: testnet $ARTF to the deployer wallet", () => {
    expect(creditSetup("testnet")).toEqual({ token: ARTF_TOKEN.testnet, treasury: "0x42886AFd25570Eb1412c508dDfbE3f7C045D5b14" });
  });

  it("works on mainnet as soon as its token and treasury are filled in, with no other change", () => {
    const token = { address: OTHER, decimals: 18, symbol: "ARTF" };
    expect(creditSetup("mainnet", { testnet: null, mainnet: token }, { testnet: null, mainnet: TREASURY })).toEqual({ token, treasury: TREASURY });
    expect(creditSetup("mainnet", { testnet: null, mainnet: token }, { testnet: null, mainnet: null })).toBeNull();
  });
});

describe("Compute Credits purchase checks", () => {
  it("accepts a transfer of exactly the package price from the Operator to the treasury", () => {
    expect(checkPurchaseTransaction({ from: OPERATOR, to: TOKEN.address, input: transferInput(TREASURY, TEN) }, OPERATOR, setup, TEN)).toEqual({ ok: true });
    const receipt = { from: OPERATOR, to: TOKEN.address, status: "success" as const, logs: [transferLog(OPERATOR, TREASURY, TEN)] };
    expect(checkPurchaseReceipt(receipt, OPERATOR.toUpperCase().replace("0X", "0x"), setup, TEN)).toEqual({ ok: true, status: "confirmed" });
  });

  it("refuses another sender, another token, another recipient or another amount", () => {
    const tx = { from: OPERATOR, to: TOKEN.address, input: transferInput(TREASURY, TEN) };
    expect(checkPurchaseTransaction({ ...tx, from: OTHER }, OPERATOR, setup, TEN)).toMatchObject({ ok: false });
    expect(checkPurchaseTransaction({ ...tx, to: OTHER }, OPERATOR, setup, TEN)).toMatchObject({ ok: false, error: "This transaction is not a $ARTF transfer." });
    expect(checkPurchaseTransaction({ ...tx, input: transferInput(OTHER, TEN) }, OPERATOR, setup, TEN)).toMatchObject({ ok: false });
    expect(checkPurchaseTransaction({ ...tx, input: transferInput(TREASURY, TEN - BigInt(1)) }, OPERATOR, setup, TEN)).toMatchObject({ ok: false });
    expect(checkPurchaseTransaction({ ...tx, input: "0x1234" }, OPERATOR, setup, TEN)).toMatchObject({ ok: false });

    const ok = { from: OPERATOR, to: TOKEN.address, status: "success" as const };
    expect(checkPurchaseReceipt({ ...ok, logs: [transferLog(OPERATOR, OTHER, TEN)] }, OPERATOR, setup, TEN)).toMatchObject({ ok: false });
    expect(checkPurchaseReceipt({ ...ok, logs: [transferLog(OPERATOR, TREASURY, TEN * BigInt(2))] }, OPERATOR, setup, TEN)).toMatchObject({
      ok: false,
      error: "The amount sent is not the price of this credit package.",
    });
    // A Transfer event from another token contract does not count.
    expect(checkPurchaseReceipt({ ...ok, logs: [transferLog(OPERATOR, TREASURY, TEN, OTHER)] }, OPERATOR, setup, TEN)).toMatchObject({ ok: false });
    expect(checkPurchaseReceipt({ ...ok, to: OTHER, logs: [transferLog(OPERATOR, TREASURY, TEN)] }, OPERATOR, setup, TEN)).toMatchObject({ ok: false });
  });

  it("marks a reverted transfer as failed", () => {
    expect(checkPurchaseReceipt({ from: OPERATOR, to: TOKEN.address, status: "reverted", logs: [] }, OPERATOR, setup, TEN)).toEqual({
      ok: true,
      status: "failed",
    });
  });
});

describe("what compute above the free quotas costs", () => {
  const prices = parseCreditPrices(undefined, 18);
  const base = ACCESS_LEVELS[0];

  it("is free within the access level and priced above it", () => {
    expect(onDemandRunCost(base.maxOnDemandRunsPerHour - 1, base, prices)).toBe(0);
    expect(onDemandRunCost(base.maxOnDemandRunsPerHour, base, prices)).toBe(1);
    expect(echoEvaluationCost(base.maxRunningEchoes - 1, base, prices)).toBe(0);
    expect(echoEvaluationCost(base.maxRunningEchoes, base, prices)).toBe(10);
  });

  it("shows the cost before starting and refuses a low balance or a cost not accepted", () => {
    expect(costLine("This run", 1, 7)).toBe("This run costs 1 credit · balance 7");
    expect(creditCostBlocker("This run", 0, 0, 0)).toBeNull();
    expect(creditCostBlocker("This run", 1, 0, 1)).toMatch(/balance is too low/);
    expect(creditCostBlocker("This run", 1, 5, 0)).toMatch(/Confirm to spend/);
    expect(creditCostBlocker("This run", 1, 5, 1)).toBeNull();
    expect(acceptedCredits(3)).toBe(3);
    for (const bad of [-1, 1.5, "3", null, undefined]) expect(acceptedCredits(bad)).toBe(0);
  });

  it("never promises returns", () => {
    expect(findPromises(Object.values(CREDITS_TEXT).join("\n"))).toEqual([]);
  });
});
