import hardhatToolboxViemPlugin from "@nomicfoundation/hardhat-toolbox-viem";
import { configVariable, defineConfig } from "hardhat/config";
import { getExplorerUrl, getRpcUrl, robinhoodTestnet } from "./src/config/networks";

/**
 * Hardhat config for the $ARTF token contract.
 *
 * Only Robinhood Chain TESTNET is configured here. Mainnet is added at the mainnet launch,
 * after the tokenomics and legal review.
 *
 * The deployer key is never stored in the repo. Set it once in the encrypted
 * Hardhat keystore (it asks for the key in a hidden prompt):
 *   npx hardhat keystore set ARTIFACT_DEPLOYER_PRIVATE_KEY
 */
const testnetExplorer = getExplorerUrl(robinhoodTestnet);

export default defineConfig({
  plugins: [hardhatToolboxViemPlugin],
  solidity: {
    version: "0.8.28",
    settings: { optimizer: { enabled: true, runs: 200 } },
  },
  networks: {
    robinhoodTestnet: {
      type: "http",
      chainType: "generic",
      chainId: robinhoodTestnet.id,
      url: getRpcUrl(robinhoodTestnet),
      accounts: [configVariable("ARTIFACT_DEPLOYER_PRIVATE_KEY")],
    },
  },
  chainDescriptors: {
    [robinhoodTestnet.id]: {
      name: robinhoodTestnet.name,
      blockExplorers: {
        blockscout: {
          name: "Robinhood Chain Testnet Explorer",
          url: testnetExplorer,
          apiUrl: `${testnetExplorer}/api`,
        },
      },
    },
  },
  verify: {
    blockscout: { enabled: true },
    etherscan: { enabled: false },
    sourcify: { enabled: false },
  },
});
