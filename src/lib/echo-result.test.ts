import { describe, expect, it } from "vitest";
import { SIMULATION_RESULT_VERSION } from "@/config/echo";
import { readStoredResult, resultHash, resultIsFinal, resultText, storedResultRecord } from "@/lib/echo-result";
import type { EchoSimulationView, RealitySimulationView } from "@/lib/echo-simulation";

const END = new Date("2026-12-21T10:01:00Z");
const AFTER = new Date("2026-12-21T11:00:00Z");

function view(states: RealitySimulationView[]): EchoSimulationView {
  return {
    setId: "set1",
    configurationId: "c1",
    lastPriceAt: "2026-12-21T09:59:00.000Z",
    realities: states.map((simulation, i) => ({ position: i + 1, kind: `K${i + 1}`, simulation })),
    stored: null,
  };
}

const ended = { state: "ended", entryAt: "2026-12-14T10:01:00.000Z" } as unknown as RealitySimulationView;
const running = { state: "running", entryAt: "2026-12-14T10:01:00.000Z" } as unknown as RealitySimulationView;

describe("final simulation results are stored apart from real performance", () => {
  it("is final only after the period ended, with prices read through its end, and nothing still running", () => {
    const final = view([ended, { state: "not-simulated" }, { state: "no-data" }]);
    expect(resultIsFinal({ view: final, evaluationEndsAt: END, now: AFTER, scannedToAt: END })).toBe(true);
    // Before the end.
    expect(resultIsFinal({ view: final, evaluationEndsAt: END, now: new Date(END.getTime() - 1), scannedToAt: END })).toBe(false);
    // Prices not read up to the end yet (a Swap event before the end could still come in).
    expect(resultIsFinal({ view: final, evaluationEndsAt: END, now: AFTER, scannedToAt: new Date(END.getTime() - 1) })).toBe(false);
    expect(resultIsFinal({ view: final, evaluationEndsAt: END, now: AFTER, scannedToAt: null })).toBe(false);
    // A reality still running, waiting, or without a venue is never stored.
    for (const open of [running, { state: "waiting", startsAt: "x" }, { state: "no-venue" }, { state: "not-evaluated" }] as RealitySimulationView[]) {
      expect(resultIsFinal({ view: view([ended, open]), evaluationEndsAt: END, now: AFTER, scannedToAt: AFTER })).toBe(false);
    }
  });

  it("seals the stored result with SHA-256 of a canonical text that includes the realities exactly as stored", () => {
    const record = storedResultRecord({ view: view([ended]), network: "testnet", evaluationEndsAt: END, recordedAt: AFTER });
    expect(record.resultVersion).toBe(SIMULATION_RESULT_VERSION);
    expect(record.resultHash).toMatch(/^[0-9a-f]{64}$/);
    expect(record.realitiesJson).toBe(JSON.stringify(view([ended]).realities));
    const text = JSON.parse(resultText(record));
    expect(text.slice(0, 4)).toEqual(["artifact-echo-simulation-result", SIMULATION_RESULT_VERSION, "set1", "c1"]);
    expect(text.at(-1)).toBe(record.realitiesJson);
    // Same input = same hash; any field changes it.
    expect(resultHash(record)).toBe(record.resultHash);
    expect(resultHash({ ...record, network: "mainnet" })).not.toBe(record.resultHash);
    expect(resultHash({ ...record, recordedAt: new Date(AFTER.getTime() + 1) })).not.toBe(record.resultHash);
  });

  it("reads a stored result back only when its hash, format and set match", () => {
    const record = storedResultRecord({ view: view([ended]), network: "testnet", evaluationEndsAt: END, recordedAt: AFTER });
    const expected = { echoSetId: "set1", configurationId: "c1" };
    const ok = readStoredResult(record, expected);
    expect(ok.info).toEqual({ state: "verified", recordedAt: AFTER.toISOString(), hash: record.resultHash });
    expect(ok.view?.realities).toEqual(view([ended]).realities);
    expect(ok.view?.stored?.state).toBe("verified");

    const changed = { ...record, realitiesJson: record.realitiesJson.replace("ended", "running") };
    expect(readStoredResult(changed, expected)).toEqual({ info: { ...ok.info, state: "mismatch" }, view: null });
    expect(readStoredResult({ ...record, resultVersion: 99 }, expected).info.state).toBe("mismatch");
    expect(readStoredResult(record, { echoSetId: "other", configurationId: "c1" }).info.state).toBe("mismatch");
    expect(readStoredResult({ ...record, realitiesJson: "not json" }, expected).info.state).toBe("mismatch");
  });
});
