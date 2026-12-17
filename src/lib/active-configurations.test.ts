import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { YIELD_INTEGRATIONS } from "@/config/reactor";
import {
  ACTIVE_PANEL_EMPTY,
  ACTIVE_PANEL_HELP,
  ACTIVE_STATUS,
  AUTHORIZE_NEEDS_ACTIVE,
  RUN_NEEDS_ACTIVE,
} from "@/config/active-configurations";
import { activationBlocker, activeEntries, activeStatus, parseActivation } from "@/lib/active-configurations";
import type { ChronosInput } from "@/lib/chronos";
import type { ConfigurationView } from "@/lib/configuration";
import { DEFAULT_RISK_LIMITS_INPUT } from "@/lib/risk-limits";

// These tests describe a network without a yield integration; a test that needs
// THE REACTOR turned on sets YIELD_INTEGRATIONS.testnet itself.
const yieldIntegrationsAtStart = { ...YIELD_INTEGRATIONS };
beforeEach(() => {
  YIELD_INTEGRATIONS.testnet = null;
  YIELD_INTEGRATIONS.mainnet = null;
});
afterEach(() => Object.assign(YIELD_INTEGRATIONS, yieldIntegrationsAtStart));

const CHRONOS: ChronosInput = { schedule: { kind: "ONCE", at: "2026-12-20T09:00:00.000Z" }, conditions: [] };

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
    activatedAt: "2026-12-13T01:00:00.000Z",
    lastExecution: null,
    createdAt: "2026-12-13T00:00:00.000Z",
    updatedAt: "2026-12-13T00:00:00.000Z",
    ...overrides,
  };
}

describe("active configurations config", () => {
  it("never promises profit, yield or a result in its wording", () => {
    const text = [
      ACTIVE_PANEL_HELP,
      ACTIVE_PANEL_EMPTY,
      AUTHORIZE_NEEDS_ACTIVE,
      RUN_NEEDS_ACTIVE,
      ...Object.values(ACTIVE_STATUS).flatMap((s) => [s.label, s.description]),
    ].join(" ");
    expect(text).not.toMatch(/profit|guarantee|\breturns?\b|yield|earn|quantum advantage/i);
  });
});

describe("parseActivation", () => {
  it("accepts only { active: boolean }", () => {
    expect(parseActivation({ active: true })).toBe(true);
    expect(parseActivation({ active: false })).toBe(false);
    expect(parseActivation({ active: "true" })).toBeNull();
    expect(parseActivation({})).toBeNull();
    expect(parseActivation(null)).toBeNull();
  });
});

describe("activationBlocker", () => {
  it("allows a complete configuration", () => {
    expect(activationBlocker(view())).toBeNull();
  });

  it("names what an older configuration is missing", () => {
    expect(activationBlocker(view({ artifacts: null }))).toBe(
      "This Machine has no artifacts yet. Edit it in Quantum Forge before you activate it.",
    );
    expect(activationBlocker(view({ artifacts: [], capital: null }))).toBe(
      "This Machine has no artifacts and capital yet. Edit it in Quantum Forge before you activate it.",
    );
  });
});

describe("activeStatus", () => {
  it("is ready to review without THE CHRONOS settings", () => {
    expect(activeStatus(view(), undefined, "testnet")).toEqual({ key: "ready", nextAt: null, partlyInactive: [], lastExecution: null });
  });

  it("follows THE CHRONOS: due, waiting with the next time, permission needed or ended", () => {
    const c = view({ artifacts: ["GAUNTLET", "AEGIS", "CHRONOS"], chronos: CHRONOS });
    expect(activeStatus(c, undefined, "testnet").key).toBe("checking");
    expect(activeStatus(c, { state: "due", nextAt: null }, "testnet").key).toBe("due");
    expect(activeStatus(c, { state: "waiting", nextAt: "2026-12-20T09:00:00.000Z" }, "testnet")).toMatchObject({
      key: "waiting",
      nextAt: "2026-12-20T09:00:00.000Z",
    });
    expect(activeStatus(c, { state: "permission-needed", nextAt: null }, "testnet").key).toBe("permission-needed");
    expect(activeStatus(c, { state: "inactive", nextAt: null }, "testnet").key).toBe("permission-ended");
    expect(activeStatus(c, { state: "deactivated", nextAt: null }, "testnet").key).toBe("checking");
  });

  it("marks THE REACTOR as partly inactive and passes the last execution through", () => {
    const last = { status: "failed", at: "2026-12-13T02:00:00.000Z" };
    expect(activeStatus(view({ artifacts: ["GAUNTLET", "AEGIS", "REACTOR"], lastExecution: last }), undefined, "testnet")).toMatchObject({
      partlyInactive: ["REACTOR"],
      lastExecution: last,
    });
  });
});

describe("activeEntries", () => {
  it("lists only active configurations, most urgent first, then the latest activated", () => {
    const chronosSettings = { artifacts: ["GAUNTLET", "AEGIS", "CHRONOS"] as ConfigurationView["artifacts"], chronos: CHRONOS };
    const configs = [
      view({ id: "inactive", activatedAt: null }),
      view({ id: "ready-old", activatedAt: "2026-12-13T01:00:00.000Z" }),
      view({ id: "ready-new", activatedAt: "2026-12-13T03:00:00.000Z" }),
      view({ id: "waiting", ...chronosSettings }),
      view({ id: "due", ...chronosSettings }),
    ];
    const chronos = new Map([
      ["waiting", { state: "waiting" as const, nextAt: null }],
      ["due", { state: "due" as const, nextAt: null }],
    ]);
    expect(activeEntries(configs, chronos, "testnet").map((e) => `${e.configuration.id}:${e.status.key}`)).toEqual([
      "due:due",
      "waiting:waiting",
      "ready-new:ready",
      "ready-old:ready",
    ]);
    expect(activeEntries(configs, null, "testnet").find((e) => e.configuration.id === "due")?.status.key).toBe("checking");
    expect(activeEntries([view({ activatedAt: null })], chronos, "testnet")).toEqual([]);
  });
});
