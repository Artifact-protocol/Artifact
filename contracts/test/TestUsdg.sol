// SPDX-License-Identifier: MIT
pragma solidity ^0.8.28;

import {ERC20} from "@openzeppelin/contracts/token/ERC20/ERC20.sol";

/// @notice 6-decimal token used only by the local contract tests of TestYieldVault. Never deployed.
contract TestUsdg is ERC20 {
    constructor(address holder, uint256 amount) ERC20("Test USDG", "tUSDG") {
        _mint(holder, amount);
    }

    function decimals() public pure override returns (uint8) {
        return 6;
    }
}
