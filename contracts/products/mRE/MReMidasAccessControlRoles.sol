// SPDX-License-Identifier: MIT
pragma solidity 0.8.9;

/**
 * @title MReMidasAccessControlRoles
 * @notice Base contract that stores all roles descriptors for mRE contracts
 * @author RedDuck Software
 */
abstract contract MReMidasAccessControlRoles {
    /**
     * @notice actor that can manage MReDepositVault
     */
    bytes32 public constant M_RE_DEPOSIT_VAULT_ADMIN_ROLE =
        keccak256("M_RE_DEPOSIT_VAULT_ADMIN_ROLE");

    /**
     * @notice actor that can manage MReRedemptionVault
     */
    bytes32 public constant M_RE_REDEMPTION_VAULT_ADMIN_ROLE =
        keccak256("M_RE_REDEMPTION_VAULT_ADMIN_ROLE");

    /**
     * @notice actor that can manage MReCustomAggregatorFeed and MReDataFeed
     */
    bytes32 public constant M_RE_CUSTOM_AGGREGATOR_FEED_ADMIN_ROLE =
        keccak256("M_RE_CUSTOM_AGGREGATOR_FEED_ADMIN_ROLE");

    /**
     * @notice greenlist role for mRE
     */
    bytes32 public constant M_RE_GREENLISTED_ROLE =
        keccak256("M_RE_GREENLISTED_ROLE");
}
