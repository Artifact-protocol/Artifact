import { sha256, stringToBytes } from "viem";
import {
  ECHO_SNAPSHOT_VERSION,
  EVALUATION_LENGTH_MS,
  EVALUATION_START_DELAY_MS,
  type EchoSealState,
} from "@/config/echo";

/**
 * Quantum Echo: "The alternatives are recorded before the evaluation period begins."
 * Pure logic: the evaluation period of a set, its canonical snapshot and SHA-256 seal, and the check made on read.
 */

export type EvaluationWindow = { startsAt: Date; endsAt: Date };

/** The evaluation period of a set recorded at `recordedAt`: it always begins after the set was recorded. */
export function evaluationWindow(recordedAt: Date): EvaluationWindow {
  const startsAt = new Date(recordedAt.getTime() + EVALUATION_START_DELAY_MS);
  return { startsAt, endsAt: new Date(startsAt.getTime() + EVALUATION_LENGTH_MS) };
}

/** Everything a sealed set is made of; each field is part of the hash. */
export type EchoSealContent = {
  operatorId: string;
  configurationId: string;
  configurationName: string;
  sourceDefinition: string;
  ethPriceUsdg: string | null;
  feePerGasWei: string | null;
  recordedAt: Date;
  evaluationStartsAt: Date;
  evaluationEndsAt: Date;
  realities: readonly { position: number; kind: string; status: string; definition: string; details: string }[];
};

/**
 * The canonical snapshot text: a JSON array with a fixed field order (no object keys, so nothing depends on key
 * order), times as ISO 8601 UTC and realities sorted by position. Stored texts (definitions, details) are included
 * exactly as stored.
 */
export function snapshotText(content: EchoSealContent, version: number = ECHO_SNAPSHOT_VERSION): string {
  return JSON.stringify([
    "artifact-echo-snapshot",
    version,
    content.operatorId,
    content.configurationId,
    content.configurationName,
    content.sourceDefinition,
    content.ethPriceUsdg,
    content.feePerGasWei,
    content.recordedAt.toISOString(),
    content.evaluationStartsAt.toISOString(),
    content.evaluationEndsAt.toISOString(),
    content.realities
      .slice()
      .sort((a, b) => a.position - b.position)
      .map((r) => [r.position, r.kind, r.status, r.definition, r.details]),
  ]);
}

/** SHA-256 of the canonical snapshot, as 64 lowercase hex characters. */
export function snapshotHash(content: EchoSealContent, version: number = ECHO_SNAPSHOT_VERSION): string {
  return sha256(stringToBytes(snapshotText(content, version))).slice(2);
}

/** A set as stored, with its seal; the seal fields are null for sets recorded before sealing existed. */
export type SealedRecord = Omit<EchoSealContent, "evaluationStartsAt" | "evaluationEndsAt"> & {
  evaluationStartsAt: Date | null;
  evaluationEndsAt: Date | null;
  snapshotHash: string | null;
  snapshotVersion: number | null;
};

/** true when the set was recorded strictly before its evaluation period begins, and the period is not empty. */
export function recordedBeforeEvaluation(record: Pick<SealedRecord, "recordedAt" | "evaluationStartsAt" | "evaluationEndsAt">): boolean {
  const { recordedAt, evaluationStartsAt: start, evaluationEndsAt: end } = record;
  return start !== null && end !== null && recordedAt.getTime() < start.getTime() && start.getTime() < end.getTime();
}

/**
 * The check made every time a set is read: "verified" only when it has a seal of a known format, was recorded
 * before its evaluation period, and its content still has exactly the recorded hash.
 */
export function sealState(record: SealedRecord): EchoSealState {
  const { evaluationStartsAt, evaluationEndsAt, snapshotHash: stored, snapshotVersion } = record;
  if (stored === null && snapshotVersion === null && evaluationStartsAt === null && evaluationEndsAt === null) return "unsealed";
  if (stored === null || snapshotVersion !== ECHO_SNAPSHOT_VERSION || evaluationStartsAt === null || evaluationEndsAt === null) {
    return "mismatch";
  }
  if (!recordedBeforeEvaluation(record)) return "mismatch";
  const actual = snapshotHash({ ...record, evaluationStartsAt, evaluationEndsAt }, snapshotVersion);
  return actual === stored ? "verified" : "mismatch";
}

export type EvaluationPhase = "upcoming" | "running" | "ended";

export function evaluationPhase(window: { startsAt: Date; endsAt: Date }, now: Date): EvaluationPhase {
  if (now.getTime() < window.startsAt.getTime()) return "upcoming";
  return now.getTime() < window.endsAt.getTime() ? "running" : "ended";
}
