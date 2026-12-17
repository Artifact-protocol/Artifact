/**
 * Finds wording that promises profit, returns, yield or quantum advantage. Pure: works on text.
 *
 * A sentence is flagged when it matches one of PROMISE_PATTERNS and has no negation word ("not", "no", "never",
 * "without", "n't"). So "Token ownership does not guarantee financial returns." passes, while "Guaranteed returns
 * for holders." is flagged. Names from the ARTIFACT whitepaper such as "The Profit Extractor" or "take profit" are not
 * promises and are not matched.
 */

export type PromisePattern = { id: string; pattern: RegExp };

export const PROMISE_PATTERNS: readonly PromisePattern[] = [
  { id: "guaranteed-gain", pattern: /\bguarantee[sd]?\b[^.]*?\b(profit\w*|returns?|yields?|income|gains?|earnings?)\b/i },
  { id: "gain-guaranteed", pattern: /\b(profit\w*|returns?|yields?|income|gains?|earnings?)\s+(?:is|are)?\s*guaranteed\b/i },
  { id: "fixed-return", pattern: /\b(fixed|assured|promised|certain)\s+(returns?|yields?|income|profits?|apy|apr)\b/i },
  { id: "risk-free", pattern: /\b(risk[- ]free|no[- ]risk|zero[- ]risk)\b/i },
  { id: "passive-income", pattern: /\bpassive\s+income\b/i },
  { id: "earn-promise", pattern: /\b(you\s+will|will\s+always)\s+(earn|profit|make\s+money)\b/i },
  { id: "quantum-advantage", pattern: /\bquantum\s+(advantage|supremacy|speed-?up)\b/i },
];

const NEGATION = /\b(not|no|never|without|nothing|cannot)\b|n't\b/i;

export type PromiseFinding = { id: string; sentence: string };

/** Splits text into sentences (also on line breaks, so code lines are checked one by one). */
export function sentences(text: string): string[] {
  return text
    .split(/(?<=[.!?])\s+|\r?\n/)
    .map((s) => s.trim())
    .filter((s) => s.length > 0);
}

/** Every sentence of the text that promises profit, returns, yield or quantum advantage. */
export function findPromises(text: string, patterns: readonly PromisePattern[] = PROMISE_PATTERNS): PromiseFinding[] {
  const findings: PromiseFinding[] = [];
  for (const sentence of sentences(text)) {
    if (NEGATION.test(sentence)) continue;
    for (const { id, pattern } of patterns) {
      if (pattern.test(sentence)) {
        findings.push({ id, sentence });
        break;
      }
    }
  }
  return findings;
}
