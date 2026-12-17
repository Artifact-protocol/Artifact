/**
 * Equipment slots: how many artifacts an Operator can equip at the same time.
 *
 * The base number is a server setting (`ARTIFACT_EQUIPMENT_SLOTS` in .env.local). $ARTF access
 * levels (src/config/access.ts) add slots on top of it ("expanded equipment slots" in the ARTIFACT whitepaper).
 */

/** Base slots for every Operator when the setting is empty. */
export const DEFAULT_EQUIPMENT_SLOTS = 3;

/** Smallest and largest base slot count the setting accepts. */
export const MIN_EQUIPMENT_SLOTS = 1;
export const MAX_EQUIPMENT_SLOTS = 12;

/**
 * Reads the base slot count. Empty → default. Anything that is not a whole number in range is a
 * configuration mistake, so it throws instead of silently picking a different number.
 */
export function equipmentSlotCount(raw: string | undefined = process.env.ARTIFACT_EQUIPMENT_SLOTS): number {
  const value = raw?.trim();
  if (!value) return DEFAULT_EQUIPMENT_SLOTS;
  if (!/^\d+$/.test(value)) {
    throw new Error(`ARTIFACT_EQUIPMENT_SLOTS must be a whole number, got "${raw}"`);
  }
  const count = Number(value);
  if (count < MIN_EQUIPMENT_SLOTS || count > MAX_EQUIPMENT_SLOTS) {
    throw new Error(
      `ARTIFACT_EQUIPMENT_SLOTS must be between ${MIN_EQUIPMENT_SLOTS} and ${MAX_EQUIPMENT_SLOTS}, got ${count}`,
    );
  }
  return count;
}
