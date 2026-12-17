/**
 * The five disclaimer statements of the ARTIFACT whitepaper, word for word. The ONLY place for them: every page and
 * the footer import them from here, and src/config/disclaimers.test.ts checks each one against the ARTIFACT whitepaper.
 *
 * Where they show:
 * - the footer on every page shows all five;
 * - the $ARTF token page (/token) also shows TOKEN_NO_RETURNS and NO_FIXED_RETURNS next to the token facts;
 * - the Quantum Core page (/quantum-core) also shows NO_QUANTUM_ADVANTAGE next to what the optimizer does;
 * - the About page (/about) also shows RELEASES_ARE_TARGETS and ROADMAP_IS_PLANNED next to the roadmap.
 */

export type DisclaimerKey =
  | "TOKEN_NO_RETURNS"
  | "NO_QUANTUM_ADVANTAGE"
  | "NO_FIXED_RETURNS"
  | "RELEASES_ARE_TARGETS"
  | "ROADMAP_IS_PLANNED";

export type Disclaimer = {
  key: DisclaimerKey;
  /** The statement, word for word from the ARTIFACT whitepaper. Never reword. */
  text: string;
  /** The the ARTIFACT whitepaper section it comes from (text of its nearest "##" or "###" heading). */
  source: string;
};

export const DISCLAIMERS: Record<DisclaimerKey, Disclaimer> = {
  TOKEN_NO_RETURNS: {
    key: "TOKEN_NO_RETURNS",
    text: "$ARTF is designed to provide access to financial technology. Token ownership does not guarantee financial returns.",
    source: "Initial Token Utility",
  },
  NO_QUANTUM_ADVANTAGE: {
    key: "NO_QUANTUM_ADVANTAGE",
    text: "ARTIFACT does not claim quantum advantage or physical quantum computing capabilities at launch.",
    source: "Quantum Core",
  },
  NO_FIXED_RETURNS: {
    key: "NO_FIXED_RETURNS",
    text: "ARTIFACT does not depend on promising fixed returns to token holders.",
    source: "An Economy Built on Real Usage",
  },
  RELEASES_ARE_TARGETS: {
    key: "RELEASES_ARE_TARGETS",
    text: "All releases are development targets and remain subject to technical readiness, integration availability, and security testing.",
    source: "The First Evolution",
  },
  ROADMAP_IS_PLANNED: {
    key: "ROADMAP_IS_PLANNED",
    text: "All roadmap milestones represent planned development rather than guaranteed release dates.",
    source: "Beyond June 2027",
  },
};

/** Footer order = the order they appear in the ARTIFACT whitepaper. */
export const FOOTER_DISCLAIMERS: readonly DisclaimerKey[] = [
  "NO_QUANTUM_ADVANTAGE",
  "TOKEN_NO_RETURNS",
  "NO_FIXED_RETURNS",
  "RELEASES_ARE_TARGETS",
  "ROADMAP_IS_PLANNED",
];

/** The statements each page shows in its own body, on top of the footer. */
export const PAGE_DISCLAIMERS = {
  token: ["TOKEN_NO_RETURNS", "NO_FIXED_RETURNS"],
  quantumCore: ["NO_QUANTUM_ADVANTAGE"],
  about: ["RELEASES_ARE_TARGETS", "ROADMAP_IS_PLANNED"],
} as const satisfies Record<string, readonly DisclaimerKey[]>;

/** Kept from the earlier footer. */
export const CUSTODY_NOTE =
  "ARTIFACT never holds your funds or keys; every transaction is signed in your own wallet. Robinhood Chain is referenced only as the network name.";
