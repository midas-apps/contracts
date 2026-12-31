// SPDX-License-Identifier: BUSL-1.1
pragma solidity 0.8.34;

/// @notice Ondo registration for the address interacting with the manager.
interface IOndoIDRegistry {
    function getRegisteredID(address rwaToken, address user)
        external
        view
        returns (bytes32 userID);
}
