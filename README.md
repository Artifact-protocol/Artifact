# ARTIFACT ($ARTF)

**The Financial Superpower Protocol.** Own abilities, not just assets.

ARTIFACT turns financial capabilities into modular pieces of software called *artifacts*. A trader (an *Operator*) combines them into a personal configuration without writing code, signs the resulting transactions from their own wallet, and compares the real result against simulated alternatives.

Network: **Robinhood Chain** (EVM).

## Genesis artifacts

| # | Artifact | Role | What it does |
| --- | --- | --- | --- |
| 01 | GAUNTLET | Execution | Chains supported actions into one structured transaction workflow |
| 02 | AEGIS | Defense | Risk limits, slippage limits, exposure controls |
| 03 | CHRONOS | Automation | Scheduled and condition-based actions |
| 04 | PRISM | Allocation | Splits capital across assets by allocation rules |
| 05 | REACTOR | Yield | Connects idle assets to yield protocols, once integrations exist |
| 06 | SINGULARITY | Optimization | Searches for the best compatible configuration under user constraints |

## Main components

- **Quantum Forge**: assembles compatible artifacts into a workflow and prepares it for transactions that the user authorizes.
- **Quantum Echo**: runs alternative configurations as simulations next to the real one, then compares results. Simulated results are always labelled and kept separate from real performance.
- **Quantum Core**: quantum-inspired combinatorial optimization (for example simulated annealing) running on classical hardware.

## What this repository contains

This is the open core of ARTIFACT: the `$ARTF` token contract and the pure logic that decides what a configuration may do, how it is checked before anything is signed, and how Quantum Echo simulates its alternatives. Every module here is plain TypeScript with no database, server or wallet code, so it can be read and tested on its own. The web app, API and database stay in a private repository.

| Path | What it is |
| --- | --- |
| `contracts/ArtifactToken.sol` | `$ARTF`: plain ERC-20, fixed supply of 1,000,000,000 minted once. No owner, mint, burn, pause or upgrade |
| `src/artifacts/`, `src/config/artifacts.ts` | The six Genesis artifact modules and their status |
| `src/lib/compatibility.ts` | Which artifacts may be combined in one configuration |
| `src/lib/aegis-guard.ts`, `src/lib/risk-limits.ts` | THE AEGIS: drawdown, slippage, exposure, gas and price-guard checks on every swap before it is sent |
| `src/lib/allocation.ts` | THE PRISM: target percentage per asset, validated against the exposure limit |
| `src/lib/workflow.ts` | THE GAUNTLET: ordered swap steps, each a share of the balance held at that step |
| `src/lib/chronos.ts` | THE CHRONOS: schedules and pool-price conditions (reminders only, it never signs) |
| `src/lib/singularity.ts` | THE SINGULARITY: simulated annealing over a QUBO-style penalty energy, checked against an exhaustive search |
| `src/lib/review.ts`, `src/lib/execution.ts` | The execution plan and the Uniswap V3 swap proposal that THE AEGIS checks |
| `src/lib/echo*.ts` | Quantum Echo: the four alternative realities, a SHA-256 seal recorded before evaluation, swap simulation with Uniswap V3 math, comparison and insights |

Values that need on-chain data (quotes, gas prices, pool prices) are passed in by the caller, so every function gives the same output for the same input.

Planned:

- [ ] Mainnet `$ARTF` contract address and explorer verification, added here after the mainnet deployment

## Getting started

Requires Node.js 22 or newer.

```bash
npm install
npm test                # unit tests for the TypeScript modules (Vitest)
npm run compile         # compile the contract (also writes its TypeScript types)
npm run typecheck
npm run test:contracts  # Hardhat tests for $ARTF
```

The deployer key is never stored in this repository. To deploy to Robinhood Chain testnet, keep it in the encrypted Hardhat keystore (`npx hardhat keystore set ARTIFACT_DEPLOYER_PRIVATE_KEY`) and run `npx hardhat ignition deploy ignition/modules/ArtifactToken.ts --network robinhoodTestnet`.

## Principles

- Users keep custody. Every transaction is signed by the user's own wallet.
- No promised returns. `$ARTF` is a utility token for access to product features; holding it does not guarantee any financial return.
- No quantum hype. ARTIFACT does not claim quantum advantage or physical quantum hardware.
- Roadmap dates are targets, not guarantees.

## Security

Please do not open public issues for vulnerabilities. See [SECURITY.md](SECURITY.md).

## License

[MIT](LICENSE)
