import { isAddress } from "viem";
import { describe, expect, it } from "vitest";
import { ASSET_KEYS, getAsset, isAssetKey, SUPPORTED_ASSETS, supportedAssets } from "@/config/assets";

describe("supported capital assets (ETH + USDG)", () => {
  it("lists ETH and USDG on both networks with the decimals read on-chain", () => {
    for (const network of ["testnet", "mainnet"] as const) {
      expect(SUPPORTED_ASSETS[network].map((a) => a.key)).toEqual(["ETH", "USDG"]);
      expect(getAsset("ETH", network)).toMatchObject({ kind: "native", decimals: 18 });
      expect(getAsset("USDG", network)).toMatchObject({ kind: "erc20", decimals: 6 });
      expect(isAddress(getAsset("USDG", network).address ?? "")).toBe(true);
    }
  });

  it("uses the official mainnet USDG and marks the testnet one as an unofficial test token", () => {
    expect(getAsset("USDG", "mainnet").address).toBe("0x5fc5360D0400a0Fd4f2af552ADD042D716F1d168");
    expect(getAsset("USDG", "testnet").address).toBe("0x8F9231B0F448bA9AD045348437458721676c23BC");
    expect(getAsset("USDG", "testnet").note).toMatch(/not an official token/);
  });

  it("defaults to the active network (testnet) and checks keys", () => {
    expect(supportedAssets()).toBe(SUPPORTED_ASSETS.testnet);
    expect(ASSET_KEYS.every(isAssetKey)).toBe(true);
    expect(isAssetKey("usdg")).toBe(false);
    expect(isAssetKey("BTC")).toBe(false);
  });
});
