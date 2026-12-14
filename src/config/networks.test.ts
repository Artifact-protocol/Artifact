import { describe, expect, it } from "vitest";
import {
  NETWORKS,
  describeChainId,
  explorerTxUrl,
  getExplorerUrl,
  getRpcUrl,
  parseNetworkKey,
} from "./networks";

describe("network configuration", () => {
  it("has the official Robinhood Chain values", () => {
    expect(NETWORKS.testnet.id).toBe(46630);
    expect(getRpcUrl(NETWORKS.testnet)).toBe("https://rpc.testnet.chain.robinhood.com");
    expect(getExplorerUrl(NETWORKS.testnet)).toBe("https://explorer.testnet.chain.robinhood.com");

    expect(NETWORKS.mainnet.id).toBe(4663);
    expect(getRpcUrl(NETWORKS.mainnet)).toBe("https://rpc.mainnet.chain.robinhood.com");
    expect(getExplorerUrl(NETWORKS.mainnet)).toBe("https://robinhoodchain.blockscout.com");
  });

  it("builds explorer links", () => {
    expect(explorerTxUrl(NETWORKS.testnet, "0xabc")).toBe("https://explorer.testnet.chain.robinhood.com/tx/0xabc");
  });

  it("names known and unknown chain IDs", () => {
    expect(describeChainId(46630)).toBe("Robinhood Chain Testnet");
    expect(describeChainId(1)).toContain("chain ID 1");
  });
});

describe("parseNetworkKey", () => {
  it("defaults to testnet", () => {
    expect(parseNetworkKey(undefined)).toBe("testnet");
    expect(parseNetworkKey("")).toBe("testnet");
  });

  it("accepts testnet and mainnet", () => {
    expect(parseNetworkKey("mainnet")).toBe("mainnet");
    expect(parseNetworkKey(" Testnet ")).toBe("testnet");
  });

  it("rejects unknown values", () => {
    expect(() => parseNetworkKey("mainet")).toThrow(/Unknown/);
  });
});
