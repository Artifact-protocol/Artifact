/**
 * Workflow review before authorization. The ONLY place for the review's fee assumptions and texts.
 *
 * - "Review" on a saved configuration opens a summary of what would be executed: THE PRISM split swaps first,
 *   then THE GAUNTLET steps in order, with THE AEGIS limits that apply.
 * - Amounts sold are shown exactly when they follow from the capital alone; otherwise as a share of what an
 *   earlier step receives. Amounts received depend on the quote at execution.
 * - The network fee is an estimate: the live fee per gas read from the network × the fixed gas amounts below.
 * - Cancel closes the review. Nothing is stored or sent; Authorize sends the swaps for signing (see config/execution.ts).
 */

/** Assumed gas for one spot swap transaction. A rough upper estimate until the DEX is chosen. */
export const SWAP_GAS_UNITS = BigInt(250_000);

/** Assumed gas for the separate approval transaction needed before a token (ERC-20) can be swapped. */
export const APPROVAL_GAS_UNITS = BigInt(60_000);

/** How often the fee per gas is read again while the review is open, in milliseconds. */
export const FEE_REFRESH_MS = 15_000;

/** Fee figures are shown with at most this many decimals of ETH (rounded up, so they never look smaller). */
export const FEE_DISPLAY_DECIMALS = 8;

/** Texts shown in the review. They must never promise profit or returns. */
export const REVIEW_HELP =
  "Check what this Machine would do before you authorize it. Nothing is stored or sent from this review.";

export const RECEIVED_NOTE = "Depends on the quote at execution";

export const FEE_NOTE =
  "Estimate from the current network fee per gas and an assumed gas amount per transaction. The actual fee is known only when you sign.";

export const NO_ACTIONS_NOTE =
  "This Machine has no swaps to execute. Add allocation rules (THE PRISM) or workflow steps (THE GAUNTLET) in Quantum Forge.";

