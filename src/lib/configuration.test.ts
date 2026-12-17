import { describe, expect, it } from "vitest";
import { parseAmount, parseDefinition, readArtifacts, readCapitalAndObjective } from "@/lib/configuration";

describe("parseAmount", () => {
  it("reads whole and decimal amounts into the asset's smallest units", () => {
    expect(parseAmount("250", 6, "USDG")).toEqual({ ok: true, units: BigInt(250_000_000), amount: "250" });
    expect(parseAmount(" 0.5 ", 18, "ETH")).toEqual({ ok: true, units: BigInt(5) * BigInt(10) ** BigInt(17), amount: "0.5" });
    expect(parseAmount("1.000000", 6, "USDG")).toMatchObject({ ok: true, amount: "1" });
    expect(parseAmount("0.000001", 6, "USDG")).toMatchObject({ ok: true, units: BigInt(1) });
  });

  it("refuses empty, zero, negative, badly written and too precise amounts", () => {
    expect(parseAmount("", 6, "USDG")).toEqual({ ok: false, error: "Enter an amount." });
    expect(parseAmount(undefined, 6, "USDG")).toMatchObject({ ok: false });
    expect(parseAmount(5, 6, "USDG")).toMatchObject({ ok: false });
    expect(parseAmount("0", 6, "USDG")).toEqual({ ok: false, error: "The amount must be greater than 0." });
    expect(parseAmount("0.000", 6, "USDG")).toMatchObject({ ok: false });
    for (const bad of ["-1", "1,000", "1e3", ".5", "5.", "abc", "1 000", "0x10"]) {
      expect(parseAmount(bad, 6, "USDG")).toMatchObject({ ok: false });
    }
    expect(parseAmount("1.0000001", 6, "USDG")).toEqual({
      ok: false,
      error: "USDG allows at most 6 digits after the decimal point.",
    });
    expect(parseAmount("1".repeat(41), 18, "ETH")).toMatchObject({ ok: false });
  });
});

describe("stored definition", () => {
  it("reads capital and objective, and tolerates broken or old data", () => {
    const def = parseDefinition(
      JSON.stringify({ capital: { asset: "USDG", amount: "10", chainId: 46630 }, objective: "MIN_TRANSACTION_COST", artifacts: ["AEGIS"] }),
    );
    expect(readCapitalAndObjective(def)).toEqual({ capital: { asset: "USDG", amount: "10" }, objective: "MIN_TRANSACTION_COST" });
    expect(def.artifacts).toEqual(["AEGIS"]);
    expect(readCapitalAndObjective(parseDefinition("{}"))).toEqual({ capital: null, objective: null });
    expect(readCapitalAndObjective(parseDefinition("not json"))).toEqual({ capital: null, objective: null });
    expect(readCapitalAndObjective(parseDefinition("[1]"))).toEqual({ capital: null, objective: null });
    expect(
      readCapitalAndObjective(parseDefinition(JSON.stringify({ capital: { asset: "BTC", amount: "1" }, objective: "X" }))),
    ).toEqual({ capital: null, objective: null });
  });
});

describe("readArtifacts", () => {
  it("returns the stored combination in Genesis order", () => {
    const def = parseDefinition(JSON.stringify({ artifacts: ["PRISM", "GAUNTLET"] }));
    expect(readArtifacts(def)).toEqual(["GAUNTLET", "PRISM"]);
  });

  it("returns null when artifacts are missing or unreadable", () => {
    expect(readArtifacts(parseDefinition("{}"))).toBeNull();
    expect(readArtifacts(parseDefinition(JSON.stringify({ artifacts: "GAUNTLET" })))).toBeNull();
    expect(readArtifacts(parseDefinition(JSON.stringify({ artifacts: ["GAUNTLET", "NOPE"] })))).toBeNull();
    expect(readArtifacts(parseDefinition(JSON.stringify({ artifacts: [] })))).toBeNull();
  });
});
