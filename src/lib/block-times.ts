/**
 * Block times for Quantum Echo price points. The Robinhood Chain RPC does not put a block time on
 * event logs, and reading every block with a Swap event costs one request per block (on mainnet about two swaps per
 * second). So when a range has many such blocks, only "anchor" blocks are read (the multiples of `spacing` around each
 * event block, and the range end) and the time of a block between two anchors is interpolated linearly, rounded to
 * the whole second like a block timestamp. With few event blocks, their own times are read exactly.
 */

/** The blocks whose time must be read for these event blocks (sorted, distinct). */
export function timeAnchors(blocks: readonly bigint[], options: { spacing: bigint; exactMax: number; toBlock: bigint }): bigint[] {
  const distinct = [...new Set(blocks)].sort((a, b) => (a < b ? -1 : a > b ? 1 : 0));
  if (distinct.length <= options.exactMax) return distinct;
  const anchors = new Set<bigint>();
  for (const block of distinct) {
    const below = block - (block % options.spacing);
    anchors.add(below);
    if (below !== block) {
      const above = below + options.spacing;
      anchors.add(above > options.toBlock ? options.toBlock : above);
    }
  }
  return [...anchors].sort((a, b) => (a < b ? -1 : a > b ? 1 : 0));
}

/**
 * The time of `block` from the read anchor times: exact for an anchor, otherwise interpolated between the nearest
 * anchors below and above (whole seconds). Throws when the block is not between two anchors.
 */
export function blockTime(block: bigint, anchors: ReadonlyMap<bigint, Date>): Date {
  const exact = anchors.get(block);
  if (exact) return exact;
  let below: bigint | null = null;
  let above: bigint | null = null;
  for (const anchor of anchors.keys()) {
    if (anchor < block && (below === null || anchor > below)) below = anchor;
    if (anchor > block && (above === null || anchor < above)) above = anchor;
  }
  if (below === null || above === null) throw new Error(`No block time anchors around block ${block}.`);
  const from = anchors.get(below)!.getTime();
  const to = anchors.get(above)!.getTime();
  const share = Number(block - below) / Number(above - below);
  return new Date(Math.round((from + (to - from) * share) / 1000) * 1000);
}
