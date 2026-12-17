import { describe, expect, it } from "vitest";
import { BLOCK_TIME_ANCHOR_SPACING, BLOCK_TIME_EXACT_MAX } from "@/config/echo";
import { blockTime, timeAnchors } from "@/lib/block-times";

const b = (n: number) => BigInt(n);
const options = { spacing: b(64), exactMax: 3, toBlock: b(1_000) };

describe("block time anchors (Echo price points)", () => {
  it("uses the app's spacing and exact limit", () => {
    expect(BLOCK_TIME_ANCHOR_SPACING).toBe(b(64));
    expect(BLOCK_TIME_EXACT_MAX).toBe(50);
  });

  it("reads few event blocks exactly", () => {
    expect(timeAnchors([b(70), b(5), b(70), b(300)], options)).toEqual([b(5), b(70), b(300)]);
  });

  it("reads anchor blocks around many event blocks, never past the range end", () => {
    expect(timeAnchors([b(64), b(70), b(100), b(130), b(990)], options)).toEqual([b(64), b(128), b(192), b(960), b(1_000)]);
  });

  it("returns an anchor's own time and interpolates between anchors in whole seconds", () => {
    const anchors = new Map([
      [b(64), new Date("2026-12-15T00:00:00Z")],
      [b(128), new Date("2026-12-15T00:00:07Z")],
    ]);
    expect(blockTime(b(64), anchors).toISOString()).toBe("2026-12-15T00:00:00.000Z");
    expect(blockTime(b(96), anchors).toISOString()).toBe("2026-12-15T00:00:04.000Z"); // 3.5 s → 4 s
    expect(blockTime(b(70), anchors).toISOString()).toBe("2026-12-15T00:00:01.000Z"); // 0.656 s → 1 s
    expect(() => blockTime(b(200), anchors)).toThrow(/anchors/);
  });

  it("is exact when the event blocks are the anchors (the few-blocks case)", () => {
    const blocks = [b(5), b(70)];
    const anchors = new Map(timeAnchors(blocks, options).map((block, i) => [block, new Date(1_000 * (i + 1))]));
    expect(blocks.map((block) => blockTime(block, anchors).getTime())).toEqual([1_000, 2_000]);
  });
});
