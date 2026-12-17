/**
 * Quantum Echo price data volume: the mainnet venue pool has about two
 * Swap events per second (±1.2 million per week). Every event is still read from the chain, so nothing is skipped
 * while reading, but only the pool's state after the LAST Swap event of each time bucket (one minute,
 * PRICE_POINT_BUCKET_MS) is kept. Live reads are always kept. Pure: no network, no database.
 */

/** Keeps the newest Swap point of each `bucketMs` bucket (by its time) and every live read; order is kept. */
export function onePerBucket<T extends { at: Date; source: "swap" | "live" }>(points: readonly T[], bucketMs: number): T[] {
  const lastIndex = new Map<number, number>();
  points.forEach((p, i) => {
    if (p.source !== "swap") return;
    const bucket = Math.floor(p.at.getTime() / bucketMs);
    const kept = lastIndex.get(bucket);
    // The newest by time; for equal times the later one in the list (a later log of the same block).
    if (kept === undefined || points[kept].at.getTime() <= p.at.getTime()) lastIndex.set(bucket, i);
  });
  const keep = new Set(lastIndex.values());
  return points.filter((p, i) => p.source !== "swap" || keep.has(i));
}
