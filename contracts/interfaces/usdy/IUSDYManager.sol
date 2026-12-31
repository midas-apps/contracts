// SPDX-License-Identifier: BUSL-1.1
pragma solidity 0.8.34;

import {IOndoFees} from "./IOndoFees.sol";
import {IOndoIDRegistry} from "./IOndoIDRegistry.sol";
import {IOndoOracle} from "./IOndoOracle.sol";

/// @notice USDY Instant Manager methods used by the vaults.
interface IUSDYManager {
    /// @notice The reserve token issued and redeemed by this manager.
    function rwaToken() external view returns (address);

    /// @notice Buy USDY for the caller. Amounts use native token decimals.
    function subscribe(
        address depositToken,
        uint256 depositAmount,
        uint256 minimumRwaReceived
    ) external returns (uint256 rwaAmountOut);

    /// @notice Sell the caller's USDY. Amounts use native token decimals.
    function redeem(
        uint256 rwaAmount,
        address receivingToken,
        uint256 minimumTokenReceived
    ) external returns (uint256 receiveTokenAmount);

    function ondoOracle() external view returns (IOndoOracle);

    function ondoIDRegistry() external view returns (IOndoIDRegistry);

    function ondoSubscriptionFees() external view returns (IOndoFees);

    function ondoRedemptionFees() external view returns (IOndoFees);

    /// @notice Minimum gross redemption value in USD with 18 decimals.
    function minimumRedemptionUSD() external view returns (uint256);
}
