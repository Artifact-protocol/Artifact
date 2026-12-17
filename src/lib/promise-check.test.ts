import { readdirSync, readFileSync, statSync } from "node:fs";
import { join, relative } from "node:path";
import { describe, expect, it } from "vitest";
import { DISCLAIMERS } from "@/config/disclaimers";
import { findPromises } from "./promise-check";

const SRC = join(process.cwd(), "src");
/** Folders of this repository whose source holds product texts. */
const SCANNED = ["artifacts", "config", "lib"];

function sourceFiles(dir: string): string[] {
  return readdirSync(dir).flatMap((name) => {
    const path = join(dir, name);
    if (statSync(path).isDirectory()) return sourceFiles(path);
    // The checker itself lists the phrases it looks for, so it is not scanned.
    if (name === "promise-check.ts") return [];
    return /\.(ts|tsx)$/.test(name) && !/\.test\.tsx?$/.test(name) ? [path] : [];
  });
}

describe("findPromises", () => {
  it("flags wording that promises profit, returns or quantum advantage", () => {
    for (const text of [
      "Guaranteed returns for every holder.",
      "Holders receive a fixed return of 5% APY.",
      "A risk-free way to grow your capital.",
      "Earn passive income with $ARTF.",
      "You will earn more with THE SINGULARITY.",
      "Quantum Core gives you a quantum advantage.",
      "Profits are guaranteed.",
    ]) {
      expect(findPromises(text), text).toHaveLength(1);
    }
  });

  it("lets negated statements and names from the ARTIFACT whitepaper pass", () => {
    for (const text of [
      ...Object.values(DISCLAIMERS).map((d) => d.text),
      "Quantum Echo does not guarantee profitable outcomes or predict the future.",
      "Its score is an estimate, not a guarantee.",
      "The Profit Extractor",
      "Uses different profit-taking and exit conditions.",
      "reached (take profit)",
    ]) {
      expect(findPromises(text), text).toEqual([]);
    }
  });

  it("finds no promise in any source file", () => {
    const found = SCANNED.flatMap((folder) => sourceFiles(join(SRC, folder))).flatMap((file) =>
      findPromises(readFileSync(file, "utf8")).map((f) => `${relative(SRC, file)}: [${f.id}] ${f.sentence}`),
    );
    expect(found).toEqual([]);
  });
});
