# Security Policy

ARTIFACT software is designed to handle real funds, so we take vulnerability reports seriously.

## Reporting a vulnerability

Please **do not** open a public issue, discussion or pull request for a security problem.

Report it privately through GitHub instead:
1. Open the **Security** tab of this repository.
2. Click **Report a vulnerability**.
3. Describe the issue, the affected file or contract, and the steps to reproduce it.

We aim to acknowledge reports within 3 business days and will keep you updated until the issue is resolved. Please give us reasonable time to fix the problem before disclosing it publicly.

## Scope

In scope:
- smart contracts in this repository, including the `$ARTF` token contract
- the TypeScript modules in `src/`, especially THE AEGIS transaction checks and the Quantum Echo seal
- deployed contracts whose addresses are listed in the README

Out of scope:
- third-party protocols, wallets and networks that ARTIFACT integrates with
- social engineering or phishing
- denial-of-service attacks

## Supported versions

Only the latest version on the `main` branch and the contract addresses listed in the README are supported.
