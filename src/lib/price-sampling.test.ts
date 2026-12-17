import { describe, expect, it } from "vitest";
import { PRICE_POINT_BUCKET_MS } from "@/config/echo";
import { onePerBucket } from "./price-sampling";

const at = (seconds: number) => new Date(Date.UTC(2026, 11, 15, 12, 0, 0) + seconds * 1000);
const swap = (seconds: number, id: string) => ({ at: at(seconds), source: "swap" as const, id });
const live = (seconds: number, id: string) => ({ at: at(seconds), source: "live" as const, id });

describe("one stored price point per minute", () => {
  it("keeps the last Swap point of each minute and every live read, in order", () => {
    const points = [swap(0, "a"), swap(10, "b"), swap(59, "c"), live(59, "L1"), swap(60, "d"), swap(61, "e"), swap(200, "f"), live(300, "L2")];
    expect(onePerBucket(points, PRICE_POINT_BUCKET_MS).map((p) => p.id)).toEqual(["c", "L1", "e", "f", "L2"]);
  });

  it("keeps the later of two points at the same moment (a later log of the same block)", () => {
    expect(onePerBucket([swap(5, "a"), swap(5, "b")], 60_000).map((p) => p.id)).toEqual(["b"]);
  });

  it("turns about two swaps per second into one point per minute", () => {
    const points = Array.from({ length: 2 * 3600 }, (_, i) => swap(i / 2, String(i)));
    expect(onePerBucket(points, PRICE_POINT_BUCKET_MS)).toHaveLength(60);
    expect(PRICE_POINT_BUCKET_MS).toBe(60_000);
  });
});
