// SPDX-License-Identifier: BUSL-1.1
pragma solidity 0.8.34;

import {IUSDYManager} from "./IUSDYManager.sol";

/// @notice Manager read by the paired vault for the opposite fee check.
interface IVaultWithUSDY {
    /// @notice Current USDY Instant Manager for this vault.
    function usdyManager() external view returns (IUSDYManager);
}
