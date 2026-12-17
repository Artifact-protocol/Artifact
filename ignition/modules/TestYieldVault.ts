import { buildModule } from "@nomicfoundation/hardhat-ignition/modules";

/**
 * Deploys the ARTIFACT Test Yield Vault over Mock USDG on Robinhood Chain TESTNET only. Used to test
 * THE REACTOR's deposit and withdraw before the Morpho vault is turned on for mainnet. Never deploy it on mainnet.
 *
 *   npx hardhat ignition deploy ignition/modules/TestYieldVault.ts --network robinhoodTestnet --verify
 */
const TESTNET_MOCK_USDG = "0x8F9231B0F448bA9AD045348437458721676c23BC";

export default buildModule("TestYieldVaultModule", (m) => {
  const vault = m.contract("TestYieldVault", [TESTNET_MOCK_USDG]);
  return { vault };
});
