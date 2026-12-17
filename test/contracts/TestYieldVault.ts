import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { network } from "hardhat";
import { getAddress, parseUnits } from "viem";

const USDG = (amount: string) => parseUnits(amount, 6);

describe("TestYieldVault (testnet ERC-4626 stand-in for THE REACTOR)", async () => {
  const { viem } = await network.create();
  const [holder, alice] = await viem.getWalletClients();

  async function deploy() {
    const usdg = await viem.deployContract("TestUsdg", [holder.account.address, USDG("1000000")]);
    const vault = await viem.deployContract("TestYieldVault", [usdg.address]);
    return { usdg, vault };
  }

  // Reads are typed explicitly: the generated contract types only exist after `hardhat compile` (see ArtifactToken.ts).
  it("is a 6-decimal ERC-4626 vault over the given token", async () => {
    const { usdg, vault } = await deploy();
    assert.equal(await vault.read.name(), "ARTIFACT Test Yield Vault");
    assert.equal(await vault.read.symbol(), "atvUSDG");
    assert.equal(await vault.read.decimals(), 6);
    assert.equal(getAddress((await vault.read.asset()) as string), getAddress(usdg.address));
  });

  it("takes a deposit after an exact approval and gives shares as previewed", async () => {
    const { usdg, vault } = await deploy();
    const amount = USDG("100");
    const preview = await vault.read.previewDeposit([amount]);
    await usdg.write.approve([vault.address, amount]);
    await vault.write.deposit([amount, holder.account.address]);
    assert.equal(await vault.read.balanceOf([holder.account.address]), preview);
    assert.equal(await vault.read.totalAssets(), amount);
    assert.equal(await usdg.read.allowance([holder.account.address, vault.address]), BigInt(0));
  });

  it("redeems shares back to the owner, as previewed", async () => {
    const { usdg, vault } = await deploy();
    const amount = USDG("100");
    await usdg.write.approve([vault.address, amount]);
    await vault.write.deposit([amount, holder.account.address]);
    const before = (await usdg.read.balanceOf([holder.account.address])) as bigint;
    const shares = ((await vault.read.balanceOf([holder.account.address])) as bigint) / BigInt(2);
    const preview = await vault.read.previewRedeem([shares]);
    await vault.write.redeem([shares, holder.account.address, holder.account.address]);
    assert.equal(((await usdg.read.balanceOf([holder.account.address])) as bigint) - before, preview);
  });

  it("changes the share price only when the token is sent to the vault directly", async () => {
    const { usdg, vault } = await deploy();
    await usdg.write.approve([vault.address, USDG("100")]);
    await vault.write.deposit([USDG("100"), holder.account.address]);
    const shares = await vault.read.balanceOf([holder.account.address]);
    const valueBefore = (await vault.read.convertToAssets([shares])) as bigint;
    await usdg.write.transfer([vault.address, USDG("10")]);
    const valueAfter = (await vault.read.convertToAssets([shares])) as bigint;
    assert.ok(valueAfter > valueBefore);
  });

  it("refuses to redeem another wallet's shares without an allowance", async () => {
    const { usdg, vault } = await deploy();
    await usdg.write.approve([vault.address, USDG("50")]);
    await vault.write.deposit([USDG("50"), holder.account.address]);
    await assert.rejects(
      vault.write.redeem([BigInt(1), alice.account.address, holder.account.address], { account: alice.account }),
      /ERC20InsufficientAllowance/,
    );
  });
});
