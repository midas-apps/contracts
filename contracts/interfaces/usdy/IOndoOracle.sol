// SPDX-License-Identifier: BUSL-1.1
pragma solidity 0.8.34;

/// @notice USD prices used by the USDY Instant Manager.
interface IOndoOracle {
    /// @return price USD per whole token, scaled to 18 decimals.
    function getAssetPrice(address token) external view returns (uint256 price);
}
