import { buildModule } from "@nomicfoundation/hardhat-ignition/modules";

/**
 * Deploys the $ARTF token. The whole fixed supply goes to the deploying wallet
 * (account 0 of the chosen network). Testnet only until the mainnet launch.
 *
 *   npx hardhat ignition deploy ignition/modules/ArtifactToken.ts --network robinhoodTestnet
 */
export default buildModule("ArtifactTokenModule", (m) => {
  const initialHolder = m.getAccount(0);
  const token = m.contract("ArtifactToken", [initialHolder]);
  return { token };
});
