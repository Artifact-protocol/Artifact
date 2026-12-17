// SPDX-License-Identifier: MIT
pragma solidity ^0.8.28;

import {IERC20} from "@openzeppelin/contracts/token/ERC20/IERC20.sol";
import {ERC20} from "@openzeppelin/contracts/token/ERC20/ERC20.sol";
import {ERC4626} from "@openzeppelin/contracts/token/ERC20/extensions/ERC4626.sol";

/**
 * @title ARTIFACT Test Yield Vault (testnet only)
 * @notice A plain OpenZeppelin ERC-4626 vault, used to test THE REACTOR on Robinhood Chain testnet, where no lending
 * or yield protocol exists. It has the same deposit / redeem interface as the Morpho vault ARTIFACT uses on
 * mainnet. It earns nothing by itself: the share price only changes when someone sends the underlying token to the
 * vault directly. It has no owner, no fees and no admin functions, and it must never be deployed on mainnet.
 */
contract TestYieldVault is ERC4626 {
    constructor(IERC20 asset_) ERC20("ARTIFACT Test Yield Vault", "atvUSDG") ERC4626(asset_) {}
}
