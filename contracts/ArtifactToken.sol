// SPDX-License-Identifier: MIT
pragma solidity ^0.8.28;

import {ERC20} from "@openzeppelin/contracts/token/ERC20/ERC20.sol";

/// @title ARTIFACT ($ARTF)
/// @notice Utility token of the ARTIFACT ecosystem: access levels and computational credits.
///         Holding $ARTF does not guarantee financial returns.
/// @dev Plain ERC-20 with a fixed supply. The whole supply is minted once, in the
///      constructor, to `initialHolder`. There is no owner, no further minting, no
///      burning, no pausing and no upgrade path: after deployment nobody can create,
///      freeze or change anyone's tokens.
contract ArtifactToken is ERC20 {
    /// @notice Total supply: 1,000,000,000 ARTF with 18 decimals.
    uint256 public constant TOTAL_SUPPLY = 1_000_000_000 * 10 ** 18;

    error ZeroInitialHolder();

    /// @param initialHolder Wallet that receives the whole supply at deployment.
    constructor(address initialHolder) ERC20("ARTIFACT", "ARTF") {
        if (initialHolder == address(0)) revert ZeroInitialHolder();
        _mint(initialHolder, TOTAL_SUPPLY);
    }
}
