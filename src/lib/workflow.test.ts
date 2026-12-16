import { describe, expect, it } from "vitest";
import { MAX_WORKFLOW_STEPS, NO_WORKFLOW_NOTE, PRISM_STEP_LABEL, WORKFLOW_HELP } from "@/config/gauntlet";
import {
  describeStep,
  moveStep,
  nextStepInput,
  parseStepPercent,
  parseWorkflow,
  readStoredWorkflow,
  startingHoldings,
  toStoredWorkflow,
  workflowFirstStepNumber,
  workflowToInput,
  type WorkflowStepInput,
} from "@/lib/workflow";

const swap = (sell: "ETH" | "USDG", buy: "ETH" | "USDG", percent: string): WorkflowStepInput => ({
  action: "SWAP",
  sell,
  buy,
  percent,
});

describe("GAUNTLET workflow config", () => {
  it("never promises profit in its wording", () => {
    expect(`${WORKFLOW_HELP} ${NO_WORKFLOW_NOTE} ${PRISM_STEP_LABEL}`).not.toMatch(/profit|guarantee|\breturns?\b|yield/i);
  });
});

describe("parseStepPercent", () => {
  it("reads 1% to 100% with up to 2 decimals", () => {
    expect(parseStepPercent("1")).toEqual({ ok: true, bps: 100 });
    expect(parseStepPercent(" 12.5 ")).toEqual({ ok: true, bps: 1_250 });
    expect(parseStepPercent("100")).toEqual({ ok: true, bps: 10_000 });
  });

  it("refuses 0, under 1%, over 100%, too many decimals and non-numbers", () => {
    for (const raw of ["0", "0.99", "100.01", "1.234", "", "abc", "-5", 50, undefined]) {
      expect(parseStepPercent(raw).ok).toBe(false);
    }
  });
});

describe("startingHoldings", () => {
  it("is the capital asset without allocation rules", () => {
    expect(startingHoldings("USDG", null)).toEqual(["USDG"]);
  });

  it("is every asset with a share after THE PRISM split", () => {
    expect(startingHoldings("USDG", { ETH: 4_000, USDG: 6_000 })).toEqual(["ETH", "USDG"]);
    expect(startingHoldings("USDG", { ETH: 10_000, USDG: 0 })).toEqual(["ETH"]);
  });
});

describe("parseWorkflow", () => {
  it("accepts an ordered list of swaps and keeps the order", () => {
    const result = parseWorkflow([swap("USDG", "ETH", "50"), swap("ETH", "USDG", "25.5"), swap("USDG", "ETH", "100")], ["USDG"]);
    expect(result).toEqual({
      ok: true,
      steps: [
        { action: "SWAP", sell: "USDG", buy: "ETH", percentBps: 5_000 },
        { action: "SWAP", sell: "ETH", buy: "USDG", percentBps: 2_550 },
        { action: "SWAP", sell: "USDG", buy: "ETH", percentBps: 10_000 },
      ],
    });
  });

  it("accepts an empty list (no workflow)", () => {
    expect(parseWorkflow([], ["USDG"])).toEqual({ ok: true, steps: [] });
  });

  it("refuses something that is not a list", () => {
    for (const raw of [null, {}, "SWAP", 3]) {
      const result = parseWorkflow(raw, ["USDG"]);
      expect(result.ok).toBe(false);
      if (!result.ok) expect(result.errors[0]).toMatchObject({ step: null, field: "steps" });
    }
  });

  it(`refuses more than ${MAX_WORKFLOW_STEPS} steps`, () => {
    const steps = Array.from({ length: MAX_WORKFLOW_STEPS + 1 }, (_, i) =>
      i % 2 === 0 ? swap("USDG", "ETH", "50") : swap("ETH", "USDG", "50"),
    );
    const result = parseWorkflow(steps, ["USDG"]);
    expect(result.ok).toBe(false);
    if (!result.ok) expect(result.errors).toEqual([{ step: null, field: "steps", error: expect.stringContaining("at most 5") }]);
    expect(parseWorkflow(steps.slice(0, MAX_WORKFLOW_STEPS), ["USDG"]).ok).toBe(true);
  });

  it("reports every problem with the step and field it belongs to", () => {
    const result = parseWorkflow(
      [
        { action: "TRANSFER", sell: "USDG", buy: "ETH", percent: "50" },
        { action: "SWAP", sell: "ETH", buy: "ETH", percent: "0" },
        { action: "SWAP", sell: "DOGE", buy: "ETH", percent: "10" },
        "not a step",
      ],
      ["USDG"],
    );
    expect(result.ok).toBe(false);
    if (result.ok) return;
    expect(result.errors.map((e) => [e.step, e.field])).toEqual([
      [0, "action"],
      [1, "buy"],
      [1, "percent"],
      [2, "sell"],
      [3, "steps"],
    ]);
  });

  it("refuses selling an asset the configuration does not hold at that point", () => {
    const result = parseWorkflow([swap("ETH", "USDG", "50")], ["USDG"]);
    expect(result.ok).toBe(false);
    if (!result.ok) {
      expect(result.errors).toEqual([{ step: 0, field: "sell", error: expect.stringContaining("holds no ETH") }]);
    }
  });

  it("lets a later step sell what an earlier step bought, and forgets what was sold at 100%", () => {
    expect(parseWorkflow([swap("USDG", "ETH", "100"), swap("ETH", "USDG", "40")], ["USDG"]).ok).toBe(true);
    const emptied = parseWorkflow([swap("USDG", "ETH", "100"), swap("USDG", "ETH", "10")], ["USDG"]);
    expect(emptied.ok).toBe(false);
    if (!emptied.ok) expect(emptied.errors).toEqual([{ step: 1, field: "sell", error: expect.stringContaining("holds no USDG") }]);
  });

  it("lets the first step sell an asset THE PRISM split gave a share", () => {
    expect(parseWorkflow([swap("ETH", "USDG", "50")], startingHoldings("USDG", { ETH: 5_000, USDG: 5_000 })).ok).toBe(true);
  });

  it("numbers steps in messages as the Forge shows them, after the locked PRISM step", () => {
    const start = startingHoldings("USDG", { ETH: 5_000, USDG: 5_000 });
    const steps = [swap("ETH", "USDG", "100"), swap("ETH", "USDG", "100")];
    const shown = parseWorkflow(steps, start, { firstStepNumber: workflowFirstStepNumber(true) });
    expect(shown.ok).toBe(false);
    if (!shown.ok) {
      expect(shown.errors).toEqual([{ step: 1, field: "sell", error: expect.stringMatching(/^Step 3 swaps ETH, but/) }]);
    }
    const plain = parseWorkflow(steps, start);
    if (!plain.ok) expect(plain.errors[0].error).toMatch(/^Step 2 swaps ETH/);
    expect(workflowFirstStepNumber(false)).toBe(1);
  });

  it("keeps following holdings past a step with another mistake", () => {
    const result = parseWorkflow([swap("USDG", "ETH", "abc"), swap("ETH", "USDG", "50")], ["USDG"]);
    expect(result.ok).toBe(false);
    if (!result.ok) expect(result.errors.map((e) => [e.step, e.field])).toEqual([[0, "percent"]]);
  });
});

describe("stored workflow", () => {
  it("round-trips through storage and the Forge input", () => {
    const parsed = parseWorkflow([swap("USDG", "ETH", "33.33"), swap("ETH", "USDG", "100")], ["USDG"]);
    expect(parsed.ok).toBe(true);
    if (!parsed.ok) return;
    const stored = JSON.parse(JSON.stringify(toStoredWorkflow(parsed.steps)));
    const read = readStoredWorkflow(stored);
    expect(read).toEqual(parsed.steps);
    expect(workflowToInput(read!)).toEqual([swap("USDG", "ETH", "33.33"), swap("ETH", "USDG", "100")]);
  });

  it("reads damaged or empty data as no workflow", () => {
    for (const stored of [
      undefined,
      null,
      [],
      { steps: [] },
      { steps: "x" },
      { steps: [{ action: "SWAP", sell: "ETH", buy: "ETH", percentBps: 5_000 }] },
      { steps: [{ action: "SWAP", sell: "ETH", buy: "USDG", percentBps: 50 }] },
      { steps: [{ action: "SWAP", sell: "ETH", buy: "USDG", percentBps: 12.5 }] },
      { steps: [{ action: "MINT", sell: "ETH", buy: "USDG", percentBps: 5_000 }] },
      { steps: Array.from({ length: MAX_WORKFLOW_STEPS + 1 }, () => ({ action: "SWAP", sell: "ETH", buy: "USDG", percentBps: 5_000 })) },
    ]) {
      expect(readStoredWorkflow(stored)).toBeNull();
    }
  });
});

describe("Forge helpers", () => {
  it("suggests a new step that sells the asset held last", () => {
    expect(nextStepInput(["USDG"], [])).toEqual(swap("USDG", "ETH", "50"));
    expect(nextStepInput(["USDG"], [swap("USDG", "ETH", "50")])).toEqual(swap("ETH", "USDG", "50"));
  });

  it("moves steps and ignores moves out of range", () => {
    expect(moveStep(["a", "b", "c"], 2, 0)).toEqual(["c", "a", "b"]);
    expect(moveStep(["a", "b", "c"], 0, 1)).toEqual(["b", "a", "c"]);
    expect(moveStep(["a", "b"], 0, -1)).toEqual(["a", "b"]);
    expect(moveStep(["a", "b"], 1, 2)).toEqual(["a", "b"]);
  });

  it("describes a step in plain words", () => {
    expect(describeStep(swap("USDG", "ETH", "50"))).toBe("Swap 50% of the Machine's USDG into ETH");
  });
});
