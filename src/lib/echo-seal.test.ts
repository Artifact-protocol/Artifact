import { createHash } from "node:crypto";
import { describe, expect, it } from "vitest";
import { ECHO_SNAPSHOT_VERSION, EVALUATION_LENGTH_MS, EVALUATION_START_DELAY_MS } from "@/config/echo";
import {
  evaluationPhase,
  evaluationWindow,
  recordedBeforeEvaluation,
  sealState,
  snapshotHash,
  snapshotText,
  type SealedRecord,
} from "@/lib/echo-seal";

const RECORDED = new Date("2026-12-13T10:00:00.123Z");

function sealed(): SealedRecord {
  const window = evaluationWindow(RECORDED);
  const content = {
    operatorId: "op1",
    configurationId: "c1",
    configurationName: "Demo",
    sourceDefinition: '{"version":1}',
    ethPriceUsdg: "3000000000",
    feePerGasWei: "10000000",
    recordedAt: RECORDED,
    evaluationStartsAt: window.startsAt,
    evaluationEndsAt: window.endsAt,
    realities: [1, 2, 3, 4, 5].map((position) => ({
      position,
      kind: `K${position}`,
      status: "ready",
      definition: `{"p":${position}}`,
      details: "{}",
    })),
  };
  return { ...content, snapshotHash: snapshotHash(content), snapshotVersion: ECHO_SNAPSHOT_VERSION };
}

describe("Echo evaluation period", () => {
  it("starts one minute after the set is recorded and lasts 7 days", () => {
    const { startsAt, endsAt } = evaluationWindow(RECORDED);
    expect(EVALUATION_START_DELAY_MS).toBe(60_000);
    expect(EVALUATION_LENGTH_MS).toBe(7 * 24 * 3600 * 1000);
    expect(startsAt.toISOString()).toBe("2026-12-13T10:01:00.123Z");
    expect(endsAt.toISOString()).toBe("2026-12-20T10:01:00.123Z");
    expect(recordedBeforeEvaluation({ recordedAt: RECORDED, evaluationStartsAt: startsAt, evaluationEndsAt: endsAt })).toBe(true);
  });

  it("is not 'recorded before' when the set is recorded at or after the start", () => {
    const { startsAt, endsAt } = evaluationWindow(RECORDED);
    expect(recordedBeforeEvaluation({ recordedAt: startsAt, evaluationStartsAt: startsAt, evaluationEndsAt: endsAt })).toBe(false);
    expect(recordedBeforeEvaluation({ recordedAt: endsAt, evaluationStartsAt: startsAt, evaluationEndsAt: endsAt })).toBe(false);
    expect(recordedBeforeEvaluation({ recordedAt: RECORDED, evaluationStartsAt: null, evaluationEndsAt: null })).toBe(false);
  });

  it("tells whether the period has started or ended", () => {
    const window = evaluationWindow(RECORDED);
    expect(evaluationPhase(window, RECORDED)).toBe("upcoming");
    expect(evaluationPhase(window, window.startsAt)).toBe("running");
    expect(evaluationPhase(window, window.endsAt)).toBe("ended");
  });
});

describe("Echo snapshot seal", () => {
  it("is the SHA-256 of a canonical text that does not depend on the order realities are stored in", () => {
    const record = sealed();
    const text = snapshotText({ ...record, evaluationStartsAt: record.evaluationStartsAt!, evaluationEndsAt: record.evaluationEndsAt! });
    expect(record.snapshotHash).toBe(createHash("sha256").update(text, "utf8").digest("hex"));
    expect(record.snapshotHash).toMatch(/^[0-9a-f]{64}$/);
    const reversed = { ...record, realities: record.realities.slice().reverse() };
    expect(sealState(reversed)).toBe("verified");
    expect(sealState(record)).toBe("verified");
  });

  it("detects any change to the recorded content", () => {
    const base = sealed();
    const changes: Partial<SealedRecord>[] = [
      { operatorId: "op2" },
      { configurationId: "c2" },
      { configurationName: "Demo!" },
      { sourceDefinition: '{"version":2}' },
      { ethPriceUsdg: "3000000001" },
      { ethPriceUsdg: null },
      { feePerGasWei: "1" },
      { recordedAt: new Date(RECORDED.getTime() - 1) },
      { evaluationStartsAt: new Date(base.evaluationStartsAt!.getTime() + 1) },
      { evaluationEndsAt: new Date(base.evaluationEndsAt!.getTime() + 1) },
      { snapshotHash: "0".repeat(64) },
      { snapshotVersion: 2 },
      { realities: base.realities.slice(0, 4) },
      { realities: base.realities.map((r, i) => (i === 2 ? { ...r, status: "same" } : r)) },
      { realities: base.realities.map((r, i) => (i === 4 ? { ...r, definition: '{"p":6}' } : r)) },
      { realities: base.realities.map((r, i) => (i === 1 ? { ...r, details: '{"x":1}' } : r)) },
      { realities: base.realities.map((r, i) => (i === 0 ? { ...r, kind: "OPTIMIZED" } : r)) },
    ];
    for (const change of changes) expect(sealState({ ...base, ...change }), JSON.stringify(Object.keys(change))).toBe("mismatch");
  });

  it("refuses a seal whose evaluation period begins before the set was recorded, even with a matching hash", () => {
    const base = sealed();
    const recordedAt = new Date(base.evaluationStartsAt!.getTime() + 1);
    const content = { ...base, recordedAt, evaluationStartsAt: base.evaluationStartsAt!, evaluationEndsAt: base.evaluationEndsAt! };
    expect(sealState({ ...content, snapshotHash: snapshotHash(content) })).toBe("mismatch");
  });

  it("marks sets recorded before sealing as unsealed, and a partly missing seal as a mismatch", () => {
    const base = sealed();
    const unsealed = { ...base, evaluationStartsAt: null, evaluationEndsAt: null, snapshotHash: null, snapshotVersion: null };
    expect(sealState(unsealed)).toBe("unsealed");
    expect(sealState({ ...base, snapshotHash: null })).toBe("mismatch");
    expect(sealState({ ...base, evaluationEndsAt: null })).toBe("mismatch");
  });
});
