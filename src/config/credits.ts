import type { Address } from "viem";
import type { NetworkKey } from "./networks";

/**
 * Compute Credits (the initial computational credit system). The ONLY place for
 * the treasury addresses, the credit packages, the default prices and the texts.
 *
 * the ARTIFACT whitepaper: "$ARTF can be used to acquire computational credits for additional parallel simulations, extended
 * evaluation periods, and advanced optimization requests." How it works here:
 * - A purchase is a plain ERC-20 transfer of $ARTF (ARTF_TOKEN of the network) from the Operator's wallet to the
 *   network's treasury wallet, signed by the user. No new contract; ARTIFACT never holds funds or keys. The server
 *   reads the transfer from the chain itself before crediting it, once per transaction.
 * - Credits only pay for compute above the free quotas of the access level: an on-demand Quantum Echo run above
 *   `maxOnDemandRunsPerHour`, and recording a Quantum Echo above `maxRunningEchoes`. A failed job spends nothing.
 * - Credits are kept per network, cannot be transferred, cannot be turned back into $ARTF, do not expire, and are not
 *   refunded.
 * - A network without the $ARTF token or without a treasury has no credit purchases ("Not available yet"). When both
 *   are filled in for mainnet, purchases work there with no other code change.
 */

/** The wallet that receives $ARTF paid for credits, per network; null = credits not available there yet. */
export const CREDIT_TREASURY: Record<NetworkKey, Address | null> = {
  /** The testnet $ARTF deployer wallet (it holds the testnet supply). */
  testnet: "0x42886AFd25570Eb1412c508dDfbE3f7C045D5b14",
  /** The mainnet treasury wallet (an ordinary wallet, no contract). */
  mainnet: "0x5DB3dfAd44a70FC9f4b733133AD0d43C7c3Fb3B2",
};

/** The credit packages offered (whole credits). Their $ARTF price = credits × the price of one credit. */
export const CREDIT_PACKAGES = [10, 50, 200] as const;

/**
 * Server setting with the provisional prices: "<ARTF per credit>,<credits per extra on-demand run>,<credits per extra
 * Quantum Echo evaluation>". Changeable without a redeploy of code (only a restart with the new setting).
 */
export const CREDIT_PRICES_ENV = "ARTIFACT_CREDIT_PRICES";

/** Used when ARTIFACT_CREDIT_PRICES is empty. Provisional testing values. */
export const DEFAULT_CREDIT_PRICES = { artfPerCredit: "1", onDemandRun: 1, echoEvaluation: 10 } as const;

/** How long a submitted purchase may wait for its receipt before it is shown as "not found". */
export const PURCHASE_PENDING_TIMEOUT_MINUTES = 30;

/** How often the credits card asks again while a purchase is waiting for the network. */
export const PURCHASE_POLL_INTERVAL_MS = 10_000;

/** Most ledger entries returned in the history list. */
export const CREDIT_HISTORY_LIMIT = 20;

/** Texts. They describe compute access only and must never promise returns. */
export const CREDITS_TEXT = {
  title: "Compute Credits",
  help: "Compute Credits pay for Quantum Echo compute above the free limits of your access level: an on-demand run above the hourly limit, or a Quantum Echo evaluation above your Echo capacity. Credits are bought with $ARTF.",
  unavailable: "Compute Credits: Not available yet on this network. Compute jobs within your access level are not charged.",
  provisional: "Provisional prices for testing. Credit pricing will be finalized according to infrastructure costs and product requirements.",
  rules:
    "Credits are compute access, not an investment. They are kept per network, cannot be transferred, cannot be turned back into $ARTF, do not expire and are not refunded. A failed compute job spends no credits.",
  purchaseHow:
    "Buying sends the package's $ARTF from your wallet to the ARTIFACT treasury wallet in one token transfer that you sign in your wallet. Credits are added once the server reads the confirmed transfer on the network.",
  testnetNote: "Testnet $ARTF and testnet credits have no value.",
  balanceLabel: "Balance",
  historyTitle: "Credit history",
  noHistory: "No credit activity yet.",
  pendingNote: "Waiting for the network. Checked again every few seconds while this page is open.",
  notFoundNote: `No confirmed transfer was found within ${PURCHASE_PENDING_TIMEOUT_MINUTES} minutes. The transaction may have been dropped or replaced in your wallet; check the explorer, or check again.`,
  rejected: "The transfer was not signed in your wallet. Nothing was sent.",
  deleteNote: "Deleting your Operator data also deletes your credit balance and history.",
} as const;

/** Labels of ledger entry kinds. */
export const CREDIT_ENTRY_LABELS = {
  purchase: "Purchase",
  spend: "Spent",
  grant: "Granted",
} as const;

export type CreditEntryKind = keyof typeof CREDIT_ENTRY_LABELS;
