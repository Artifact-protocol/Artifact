import type { ArtifactKey } from "@/artifacts/module";

/** One artifact in the Operator's inventory, as the API returns it (dates are ISO strings). */
export type InventoryItemView = {
  key: ArtifactKey;
  acquiredAt: string;
  /** True when the Operator selected this artifact for use. */
  selected: boolean;
  selectedAt: string | null;
  /** Equipment slot the artifact is equipped in (0-based), or null when not equipped. */
  slot: number | null;
};

export type InventoryView = {
  items: InventoryItemView[];
  /** How many equipment slots this Operator can use now (base slots + $ARTF access level). */
  slotCount: number;
};

/** Body of PATCH /api/inventory: select or unselect one artifact. */
export type InventorySelectionRequest = { artifactKey: ArtifactKey; selected: boolean };

/**
 * Body of PATCH /api/inventory/equipment.
 * slot: a 0-based slot number to equip into, null to unequip, or left out for the first free slot.
 */
export type EquipmentRequest = { artifactKey: ArtifactKey; slot?: number | null };

/** Keys of the selected artifacts, in inventory order. */
export function selectedKeys(inventory: InventoryView): ArtifactKey[] {
  return inventory.items.filter((item) => item.selected).map((item) => item.key);
}

/**
 * What is in each equipment slot, slot 0 first (null = empty slot). Slots from slotCount on only appear when an
 * artifact is still kept there from a higher $ARTF access level.
 */
export function equipmentSlots(inventory: InventoryView): (ArtifactKey | null)[] {
  const highest = Math.max(-1, ...inventory.items.map((item) => item.slot ?? -1));
  const slots: (ArtifactKey | null)[] = Array.from({ length: Math.max(inventory.slotCount, highest + 1) }, () => null);
  for (const item of inventory.items) {
    if (item.slot !== null && item.slot < slots.length) slots[item.slot] = item.key;
  }
  return slots;
}

/** How many of the usable slots (below slotCount) hold an artifact. */
export function usedSlotCount(inventory: InventoryView): number {
  return equipmentSlots(inventory).slice(0, inventory.slotCount).filter((key) => key !== null).length;
}

/** "Slot 1" for slot 0: slots are numbered from 1 for people. */
export function slotLabel(slot: number): string {
  return `Slot ${slot + 1}`;
}
