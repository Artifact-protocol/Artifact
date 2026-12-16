import { afterEach, describe, expect, it } from "vitest";
import { REACTOR_INACTIVE_NOTE, REACTOR_STATUS_LABEL, REACTOR_UNAVAILABLE_NOTE, YIELD_INTEGRATIONS } from "@/config/reactor";
import { activationError, artifactStatusLabel, canActivate, inactiveArtifacts, yieldIntegration } from "./reactor";

const original = { ...YIELD_INTEGRATIONS };
afterEach(() => Object.assign(YIELD_INTEGRATIONS, original));

describe("THE REACTOR integration status", () => {
  it("has no supported yield integration on either network", () => {
    expect(yieldIntegration("testnet")).toBeNull();
    expect(yieldIntegration("mainnet")).toBeNull();
  });

  it("cannot activate THE REACTOR, but every other artifact can be activated", () => {
    expect(canActivate("REACTOR", "testnet")).toBe(false);
    expect(canActivate("REACTOR", "mainnet")).toBe(false);
    for (const key of ["GAUNTLET", "AEGIS", "CHRONOS", "PRISM", "SINGULARITY"] as const) {
      expect(canActivate(key, "testnet")).toBe(true);
    }
  });

  it("lists the artifacts that cannot be activated", () => {
    expect(inactiveArtifacts(["GAUNTLET", "AEGIS", "REACTOR"], "testnet")).toEqual(["REACTOR"]);
    expect(inactiveArtifacts(["GAUNTLET", "AEGIS"], "testnet")).toEqual([]);
  });

  it("explains why a combination with THE REACTOR cannot be saved", () => {
    expect(activationError(["GAUNTLET", "AEGIS"], "testnet")).toBeNull();
    const error = activationError(["GAUNTLET", "AEGIS", "REACTOR"], "testnet");
    expect(error).toContain("Remove THE REACTOR.");
    expect(error).toContain(REACTOR_UNAVAILABLE_NOTE);
  });

  it("lets THE REACTOR be activated only on a network that lists an integration", () => {
    YIELD_INTEGRATIONS.testnet = { name: "Example lending protocol" };
    expect(canActivate("REACTOR", "testnet")).toBe(true);
    expect(activationError(["GAUNTLET", "AEGIS", "REACTOR"], "testnet")).toBeNull();
    expect(canActivate("REACTOR", "mainnet")).toBe(false);
  });

  it("labels THE REACTOR card with the integration status", () => {
    expect(artifactStatusLabel("REACTOR", "testnet")).toBe("Integration not yet available");
    expect(artifactStatusLabel("AEGIS", "testnet")).toBe("Module available");
  });

  it("never promises yield, profit or returns in its texts", () => {
    for (const text of [REACTOR_STATUS_LABEL, REACTOR_UNAVAILABLE_NOTE, REACTOR_INACTIVE_NOTE]) {
      expect(text).not.toMatch(/profit|return|earn|guarantee|apy|apr|%/i);
    }
  });
});
