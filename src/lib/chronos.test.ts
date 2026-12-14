import { describe, expect, it } from "vitest";
import {
  chronosToInput,
  conditionMet,
  dueOccurrence,
  evaluateChronos,
  nextOccurrence,
  parseChronos,
  parseGrant,
  permissionExpiry,
  permissionStatus,
  readStoredChronos,
  settingsKey,
  timeReady,
  toStoredChronos,
  type ChronosPermission,
  type ChronosSettings,
} from "@/lib/chronos";

const H = 3_600_000;
const T0 = Date.parse("2026-12-14T09:00:00.000Z");
const usdg = (n: number) => BigInt(Math.round(n * 1_000_000));

const daily: ChronosSettings = { schedule: { kind: "RECURRING", startMs: T0, intervalHours: 24 }, conditions: [] };

function permission(settings: ChronosSettings, patch: Partial<ChronosPermission> = {}): ChronosPermission {
  return {
    settingsKey: settingsKey(settings),
    grantedAt: new Date(T0 - 10 * H),
    expiresAt: new Date(T0 + 30 * 24 * H),
    maxRuns: 10,
    runsUsed: 0,
    revokedAt: null,
    lastHandledAt: null,
    ...patch,
  };
}

describe("parseChronos", () => {
  it("reads a one-time schedule, a recurring one, and price conditions", () => {
    expect(parseChronos({ schedule: { kind: "ONCE", at: "2026-12-14T09:00:00.000Z" }, conditions: [] })).toEqual({
      ok: true,
      settings: { schedule: { kind: "ONCE", atMs: T0 }, conditions: [] },
    });
    expect(
      parseChronos({
        schedule: { kind: "RECURRING", start: "2026-12-14T09:00:00.000Z", every: "2", unit: "DAYS" },
        conditions: [{ metric: "ETH_PRICE_USDG", operator: "BELOW", price: "1950.5" }],
      }),
    ).toEqual({
      ok: true,
      settings: {
        schedule: { kind: "RECURRING", startMs: T0, intervalHours: 48 },
        conditions: [{ metric: "ETH_PRICE_USDG", operator: "BELOW", thresholdUnits: usdg(1950.5) }],
      },
    });
    expect(parseChronos({ schedule: null, conditions: [{ metric: "ETH_PRICE_USDG", operator: "ABOVE", price: "2000" }] })).toMatchObject({
      ok: true,
    });
  });

  it("needs a schedule or a condition", () => {
    expect(parseChronos({ schedule: null, conditions: [] })).toEqual({
      ok: false,
      errors: [{ condition: null, field: "schedule", error: "Add a schedule or a condition." }],
    });
    expect(parseChronos(null)).toMatchObject({ ok: false });
  });

  it("reports every problem", () => {
    const r = parseChronos({
      schedule: { kind: "RECURRING", start: "soon", every: "0", unit: "HOURS" },
      conditions: [
        { metric: "ETH_PRICE_USDG", operator: "SIDEWAYS", price: "-1" },
        { metric: "BTC", operator: "ABOVE", price: "1.1234567" },
      ],
    });
    expect(r.ok).toBe(false);
    if (r.ok) return;
    expect(r.errors.map((e) => `${e.condition}:${e.field}`)).toEqual([
      "null:start",
      "null:every",
      "0:operator",
      "0:price",
      "1:conditions",
      "1:price",
    ]);
  });

  it("limits the interval and the number of conditions", () => {
    const start = "2026-12-14T09:00:00.000Z";
    expect(parseChronos({ schedule: { kind: "RECURRING", start, every: "90", unit: "DAYS" } })).toMatchObject({ ok: true });
    expect(parseChronos({ schedule: { kind: "RECURRING", start, every: "91", unit: "DAYS" } })).toMatchObject({ ok: false });
    expect(parseChronos({ schedule: { kind: "RECURRING", start, every: "1.5", unit: "HOURS" } })).toMatchObject({ ok: false });
    expect(parseChronos({ schedule: { kind: "WEEKLY" } })).toMatchObject({ ok: false });
    const c = { metric: "ETH_PRICE_USDG", operator: "ABOVE", price: "1" };
    expect(parseChronos({ schedule: null, conditions: [c, c, c] })).toMatchObject({
      ok: false,
      errors: [{ field: "conditions", error: "Use at most 2 conditions." }],
    });
  });
});

describe("stored settings", () => {
  it("round-trips through storage and the Forge input", () => {
    const parsed = parseChronos({
      schedule: { kind: "RECURRING", start: "2026-12-14T09:00:00.000Z", every: "6", unit: "HOURS" },
      conditions: [{ metric: "ETH_PRICE_USDG", operator: "ABOVE", price: "2100.25" }],
    });
    if (!parsed.ok) throw new Error("parse");
    const stored = JSON.parse(JSON.stringify(toStoredChronos(parsed.settings)));
    expect(readStoredChronos(stored)).toEqual(parsed.settings);
    expect(chronosToInput(parsed.settings)).toEqual({
      schedule: { kind: "RECURRING", start: "2026-12-14T09:00:00.000Z", every: "6", unit: "HOURS" },
      conditions: [{ metric: "ETH_PRICE_USDG", operator: "ABOVE", price: "2100.25" }],
    });
    expect(chronosToInput(daily).schedule).toMatchObject({ every: "1", unit: "DAYS" });
  });

  it("treats broken data as no settings", () => {
    expect(readStoredChronos(undefined)).toBeNull();
    expect(readStoredChronos({ schedule: null, conditions: [] })).toBeNull();
    expect(readStoredChronos({ schedule: { kind: "RECURRING", start: "2026-12-14T09:00:00Z", intervalHours: 0 }, conditions: [] })).toBeNull();
    expect(readStoredChronos({ schedule: null, conditions: [{ metric: "ETH_PRICE_USDG", operator: "ABOVE", thresholdUnits: "0" }] })).toBeNull();
  });
});

describe("schedule timing", () => {
  it("a one-time schedule is due once, from its time until handled", () => {
    const once = { kind: "ONCE", atMs: T0 } as const;
    expect(dueOccurrence(once, T0 - 1, null)).toBeNull();
    expect(dueOccurrence(once, T0 + 5 * H, null)).toBe(T0);
    expect(dueOccurrence(once, T0 + 5 * H, T0 + H)).toBeNull();
    expect(nextOccurrence(once, T0 - H)).toBe(T0);
    expect(nextOccurrence(once, T0)).toBeNull();
  });

  it("a recurring schedule collapses missed occurrences into the latest one", () => {
    const s = daily.schedule!;
    expect(dueOccurrence(s, T0 - 1, null)).toBeNull();
    expect(dueOccurrence(s, T0 + 3 * 24 * H + H, null)).toBe(T0 + 3 * 24 * H);
    expect(dueOccurrence(s, T0 + 3 * 24 * H + H, T0 + 3 * 24 * H + 1)).toBeNull();
    expect(dueOccurrence(s, T0 + 4 * 24 * H, T0 + 3 * 24 * H + 1)).toBe(T0 + 4 * 24 * H);
    expect(nextOccurrence(s, T0 - H)).toBe(T0);
    expect(nextOccurrence(s, T0)).toBe(T0 + 24 * H);
  });

  it("conditions without a schedule are due again only after the cooldown", () => {
    const s: ChronosSettings = { schedule: null, conditions: [{ metric: "ETH_PRICE_USDG", operator: "ABOVE", thresholdUnits: usdg(1) }] };
    expect(timeReady(s, T0, null)).toBe(true);
    expect(timeReady(s, T0 + 23 * H, T0)).toBe(false);
    expect(timeReady(s, T0 + 24 * H, T0)).toBe(true);
  });

  it("checks price conditions inclusively, and never meets them without a price", () => {
    const above = { metric: "ETH_PRICE_USDG", operator: "ABOVE", thresholdUnits: usdg(2000) } as const;
    const below = { ...above, operator: "BELOW" } as const;
    expect(conditionMet(above, usdg(2000))).toBe(true);
    expect(conditionMet(above, usdg(1999.99))).toBe(false);
    expect(conditionMet(below, usdg(2000))).toBe(true);
    expect(conditionMet(below, usdg(2000.01))).toBe(false);
    expect(conditionMet(below, null)).toBeNull();
  });
});

describe("permission", () => {
  it("reads a grant and needs explicit approval", () => {
    expect(parseGrant({ expiresInDays: "30", maxRuns: "10", understood: true })).toEqual({ ok: true, days: 30, maxRuns: 10 });
    expect(parseGrant({ expiresInDays: "91", maxRuns: "0", understood: false })).toMatchObject({
      ok: false,
      errors: [{ field: "expiresInDays" }, { field: "maxRuns" }, { field: "understood" }],
    });
    expect(permissionExpiry(new Date(T0), 2).getTime()).toBe(T0 + 48 * H);
  });

  it("is active only while not revoked, not expired, not used up and for the same settings", () => {
    const key = settingsKey(daily);
    const now = new Date(T0);
    expect(permissionStatus(null, key, now)).toBe("none");
    expect(permissionStatus(permission(daily), key, now)).toBe("active");
    expect(permissionStatus(permission(daily, { revokedAt: now }), key, now)).toBe("revoked");
    expect(permissionStatus(permission(daily, { expiresAt: now }), key, now)).toBe("expired");
    expect(permissionStatus(permission(daily, { runsUsed: 10 }), key, now)).toBe("used-up");
    const changed: ChronosSettings = { ...daily, schedule: { kind: "RECURRING", startMs: T0, intervalHours: 12 } };
    expect(permissionStatus(permission(daily), settingsKey(changed), now)).toBe("outdated");
  });
});

describe("evaluateChronos", () => {
  const withCondition: ChronosSettings = {
    ...daily,
    conditions: [{ metric: "ETH_PRICE_USDG", operator: "BELOW", thresholdUnits: usdg(2000) }],
  };

  it("is due only with an active permission, the time met and every condition met", () => {
    const now = new Date(T0 + H);
    expect(evaluateChronos(withCondition, permission(withCondition), usdg(1900), now, true)).toEqual({
      state: "due",
      permission: "active",
      timeReady: true,
      nextAtMs: T0 + 24 * H,
      conditions: [true],
    });
    expect(evaluateChronos(withCondition, permission(withCondition), usdg(2100), now, true).state).toBe("waiting");
    expect(evaluateChronos(withCondition, permission(withCondition), null, now, true).state).toBe("waiting");
    expect(evaluateChronos(withCondition, permission(withCondition), usdg(1900), new Date(T0 - H), true).state).toBe("waiting");
    expect(evaluateChronos(withCondition, null, usdg(1900), now, true).state).toBe("permission-needed");
    expect(evaluateChronos(withCondition, permission(daily), usdg(1900), now, true)).toMatchObject({ state: "inactive", permission: "outdated" });
    expect(
      evaluateChronos(withCondition, permission(withCondition, { lastHandledAt: new Date(T0 + 1) }), usdg(1900), now, true).state,
    ).toBe("waiting");
  });

  it("is never due while the configuration is not active", () => {
    const now = new Date(T0 + H);
    expect(evaluateChronos(withCondition, permission(withCondition), usdg(1900), now, false)).toMatchObject({
      state: "deactivated",
      permission: "active",
      timeReady: true,
    });
    expect(evaluateChronos(withCondition, null, usdg(1900), now, false).state).toBe("permission-needed");
    expect(evaluateChronos(withCondition, permission(daily), usdg(1900), now, false).state).toBe("inactive");
  });
});
