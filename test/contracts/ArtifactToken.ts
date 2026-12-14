import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { network } from "hardhat";
import { getAddress, parseUnits, zeroAddress } from "viem";

const SUPPLY = parseUnits("1000000000", 18);

describe("ArtifactToken ($ARTF)", async () => {
  const { viem } = await network.create();
  const [holder, alice, bob] = await viem.getWalletClients();

  async function deploy() {
    return viem.deployContract("ArtifactToken", [holder.account.address]);
  }

  it("is named ARTIFACT with ticker $ARTF and 18 decimals", async () => {
    const token = await deploy();
    assert.equal(await token.read.name(), "ARTIFACT");
    assert.equal(await token.read.symbol(), "ARTF");
    assert.equal(`$${await token.read.symbol()}`, "$ARTF");
    assert.equal(await token.read.decimals(), 18);
  });

  it("mints the fixed supply of 1,000,000,000 ARTF once, to the initial holder", async () => {
    const token = await deploy();
    assert.equal(await token.read.TOTAL_SUPPLY(), SUPPLY);
    assert.equal(await token.read.totalSupply(), SUPPLY);
    assert.equal(await token.read.balanceOf([holder.account.address]), SUPPLY);
    assert.equal(await token.read.balanceOf([alice.account.address]), BigInt(0));
  });

  it("emits a single mint Transfer from the zero address at deployment", async () => {
    const token = await deploy();
    const events = await token.getEvents.Transfer({}, { fromBlock: BigInt(0) });
    assert.equal(events.length, 1);
    assert.equal(events[0].args.from, zeroAddress);
    assert.equal(events[0].args.to, getAddress(holder.account.address));
    assert.equal(events[0].args.value, SUPPLY);
  });

  it("refuses the zero address as initial holder", async () => {
    await assert.rejects(
      viem.deployContract("ArtifactToken", [zeroAddress]),
      /ZeroInitialHolder/,
    );
  });

  it("transfers between wallets and keeps the total supply unchanged", async () => {
    const token = await deploy();
    const amount = parseUnits("1250.5", 18);
    await viem.assertions.emitWithArgs(
      token.write.transfer([alice.account.address, amount]),
      token,
      "Transfer",
      [getAddress(holder.account.address), getAddress(alice.account.address), amount],
    );
    assert.equal(await token.read.balanceOf([alice.account.address]), amount);
    assert.equal(await token.read.balanceOf([holder.account.address]), SUPPLY - amount);
    assert.equal(await token.read.totalSupply(), SUPPLY);
  });

  it("refuses a transfer above the sender's balance", async () => {
    const token = await deploy();
    await viem.assertions.revertWithCustomErrorWithArgs(
      token.write.transfer([bob.account.address, BigInt(1)], { account: alice.account }),
      token,
      "ERC20InsufficientBalance",
      [getAddress(alice.account.address), BigInt(0), BigInt(1)],
    );
  });

  it("refuses a transfer to the zero address", async () => {
    const token = await deploy();
    await viem.assertions.revertWithCustomErrorWithArgs(
      token.write.transfer([zeroAddress, BigInt(1)]),
      token,
      "ERC20InvalidReceiver",
      [zeroAddress],
    );
  });

  it("lets an approved spender move tokens only up to the allowance", async () => {
    const token = await deploy();
    const allowance = parseUnits("100", 18);
    await token.write.approve([alice.account.address, allowance]);
    assert.equal(
      await token.read.allowance([holder.account.address, alice.account.address]),
      allowance,
    );

    const spent = parseUnits("60", 18);
    await token.write.transferFrom([holder.account.address, bob.account.address, spent], {
      account: alice.account,
    });
    assert.equal(await token.read.balanceOf([bob.account.address]), spent);
    assert.equal(
      await token.read.allowance([holder.account.address, alice.account.address]),
      allowance - spent,
    );

    await viem.assertions.revertWithCustomErrorWithArgs(
      token.write.transferFrom([holder.account.address, bob.account.address, allowance], {
        account: alice.account,
      }),
      token,
      "ERC20InsufficientAllowance",
      [getAddress(alice.account.address), allowance - spent, allowance],
    );
  });

  it("has no owner, mint, burn, pause or upgrade functions", async () => {
    const token = await deploy();
    const functions = token.abi
      .filter((item) => item.type === "function")
      .map((item) => item.name)
      .sort();
    assert.deepEqual(functions, [
      "TOTAL_SUPPLY",
      "allowance",
      "approve",
      "balanceOf",
      "decimals",
      "name",
      "symbol",
      "totalSupply",
      "transfer",
      "transferFrom",
    ]);
  });
});
