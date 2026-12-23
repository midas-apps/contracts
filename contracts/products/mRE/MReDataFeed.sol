// SPDX-License-Identifier: MIT
pragma solidity 0.8.9;

import "../../feeds/DataFeed.sol";
import "./MReMidasAccessControlRoles.sol";

/**
 * @title MReDataFeed
 * @notice DataFeed for mRE product
 * @author RedDuck Software
 */
contract MReDataFeed is DataFeed, MReMidasAccessControlRoles {
    /**
     * @dev leaving a storage gap for futures updates
     */
    uint256[50] private __gap;

    /**
     * @inheritdoc DataFeed
     */
    function feedAdminRole() public pure override returns (bytes32) {
        return M_RE_CUSTOM_AGGREGATOR_FEED_ADMIN_ROLE;
    }
}
