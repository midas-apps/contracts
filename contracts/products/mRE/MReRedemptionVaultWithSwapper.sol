// SPDX-License-Identifier: MIT
pragma solidity 0.8.9;

import "../../RedemptionVaultWithSwapper.sol";
import "./MReMidasAccessControlRoles.sol";

/**
 * @title MReRedemptionVaultWithSwapper
 * @notice Smart contract that handles mRE redemptions
 * @author RedDuck Software
 */
contract MReRedemptionVaultWithSwapper is
    RedemptionVaultWithSwapper,
    MReMidasAccessControlRoles
{
    /**
     * @dev leaving a storage gap for futures updates
     */
    uint256[50] private __gap;

    /**
     * @inheritdoc ManageableVault
     */
    function vaultRole() public pure override returns (bytes32) {
        return M_RE_REDEMPTION_VAULT_ADMIN_ROLE;
    }

    /**
     * @inheritdoc Greenlistable
     */
    function greenlistedRole() public pure override returns (bytes32) {
        return M_RE_GREENLISTED_ROLE;
    }
}
