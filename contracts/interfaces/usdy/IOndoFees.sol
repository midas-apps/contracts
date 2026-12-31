// SPDX-License-Identifier: BUSL-1.1
pragma solidity 0.8.34;

/// @notice Read-only tariff lookup on Ondo's subscription or redemption module.
interface IOndoFees {
    enum UserFeeMode {
        NO_FEE_UNTIL_LIMIT,
        NO_FEE_AFTER_LIMIT
    }

    struct FeeConfig {
        bool active;
        uint256 flatFee;
        uint256 bpsFee;
    }

    struct UserFeeConfig {
        FeeConfig feeConfig;
        UserFeeMode userFeeMode;
        uint256 limitVolume;
        uint256 currentVolume;
        uint256 lastReset;
        uint256 volumeWindow;
    }

    /// @notice The personal tariff, when active, replaces the general one.
    function getActiveFeeConfig(
        address rwaToken,
        address stablecoin,
        bytes32 userID
    )
        external
        view
        returns (
            FeeConfig memory activeFeeConfig,
            UserFeeConfig memory activeUserFeeConfig
        );
}
