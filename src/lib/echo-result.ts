import { sha256, stringToBytes } from "viem";
import { SIMULATION_RESULT_VERSION } from "@/config/echo";
import type { EchoSimulationView, RealitySimulationView } from "@/lib/echo-simulation";

/**
 * Quantum Echo: "Simulated results are clearly separated from actual financial performance."
 * Pure logic: when an Echo set's final simulation result may be stored, its canonical text and SHA-256 seal, and the
 * check made every time a stored result is read. Stored results live in their own table, never in Execution history.
 */

/** What a stored final result is made of; each field is part of the hash. */
export type StoredResultContent = {
  echoSetId: string;
  configurationId: string;
  network: string;
  evaluationEndsAt: Date;
  recordedAt: Date;
  lastPriceAt: string | null;
  /** The realities of the simulation view, as JSON text exactly as stored. */
  realitiesJson: string;
};

/** As stored in the database. */
export type StoredResultRecord = StoredResultContent & { resultHash: string; resultVersion: number };

/** The canonical text: a JSON array with a fixed field order; the realities are included exactly as stored. */
export function resultText(content: StoredResultContent, version: number = SIMULATION_RESULT_VERSION): string {
  return JSON.stringify([
    "artifact-echo-simulation-result",
    version,
    content.echoSetId,
    content.configurationId,
    content.network,
    content.evaluationEndsAt.toISOString(),
    content.recordedAt.toISOString(),
    content.lastPriceAt,
    content.realitiesJson,
  ]);
}

/** SHA-256 of the canonical text, as 64 lowercase hex characters. */
export function resultHash(content: StoredResultContent, version: number = SIMULATION_RESULT_VERSION): string {
  return sha256(stringToBytes(resultText(content, version))).slice(2);
}

/** States that can still change while more price data comes in; a result with one of them is never final. */
const OPEN_STATES: ReadonlySet<RealitySimulationView["state"]> = new Set(["waiting", "running", "not-evaluated", "no-venue"]);

/**
 * true when the simulation of a set can no longer change, so it may be stored: the evaluation period has ended, the
 * pool's Swap events are read up to (at least) its end, and no reality is still waiting or running.
 */
export function resultIsFinal(input: {
  view: EchoSimulationView;
  evaluationEndsAt: Date;
  now: Date;
  scannedToAt: Date | null;
}): boolean {
  const end = input.evaluationEndsAt.getTime();
  if (input.now.getTime() < end) return false;
  if (!input.scannedToAt || input.scannedToAt.getTime() < end) return false;
  return input.view.realities.every((r) => !OPEN_STATES.has(r.simulation.state));
}

/** The record to store for a final simulation view. */
export function storedResultRecord(input: {
  view: EchoSimulationView;
  network: string;
  evaluationEndsAt: Date;
  recordedAt: Date;
}): StoredResultRecord {
  const content: StoredResultContent = {
    echoSetId: input.view.setId,
    configurationId: input.view.configurationId,
    network: input.network,
    evaluationEndsAt: input.evaluationEndsAt,
    recordedAt: input.recordedAt,
    lastPriceAt: input.view.lastPriceAt,
    realitiesJson: JSON.stringify(input.view.realities),
  };
  return { ...content, resultHash: resultHash(content), resultVersion: SIMULATION_RESULT_VERSION };
}

export type StoredResultInfo = { state: "verified" | "mismatch"; recordedAt: string; hash: string };

const HEX64 = /^[0-9a-f]{64}$/;

function parseRealities(text: string): EchoSimulationView["realities"] | null {
  try {
    const value: unknown = JSON.parse(text);
    if (!Array.isArray(value)) return null;
    const ok = value.every(
      (r) =>
        typeof r === "object" &&
        r !== null &&
        typeof (r as { position?: unknown }).position === "number" &&
        typeof (r as { kind?: unknown }).kind === "string" &&
        typeof (r as { simulation?: { state?: unknown } }).simulation?.state === "string",
    );
    return ok ? (value as EchoSimulationView["realities"]) : null;
  } catch {
    return null;
  }
}

/**
 * Reads a stored result back, checking its hash. "verified" returns the stored view; "mismatch" (hash, format or
 * content does not check out) returns no view, so the caller computes the simulation again and says so.
 */
export function readStoredResult(
  record: StoredResultRecord,
  expected: { echoSetId: string; configurationId: string },
): { info: StoredResultInfo; view: EchoSimulationView | null } {
  const info = (state: StoredResultInfo["state"]): StoredResultInfo => ({
    state,
    recordedAt: record.recordedAt.toISOString(),
    hash: record.resultHash,
  });
  const realities = parseRealities(record.realitiesJson);
  const valid =
    record.resultVersion === SIMULATION_RESULT_VERSION &&
    HEX64.test(record.resultHash) &&
    record.echoSetId === expected.echoSetId &&
    record.configurationId === expected.configurationId &&
    realities !== null &&
    resultHash(record, record.resultVersion) === record.resultHash;
  if (!valid) return { info: info("mismatch"), view: null };
  return {
    info: info("verified"),
    view: { setId: record.echoSetId, configurationId: record.configurationId, lastPriceAt: record.lastPriceAt, realities: realities!, stored: info("verified") },
  };
}
