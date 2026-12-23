// SPDX-License-Identifier: MIT
pragma solidity 0.8.9;

import "../../mTokenMinBalance.sol";

/**
 * @title mRE
 * @author RedDuck Software
 */
//solhint-disable contract-name-camelcase
contract mRE is mTokenMinBalance {
    /**
     * @notice actor that can mint mRE
     */
    bytes32 public constant M_RE_MINT_OPERATOR_ROLE =
        keccak256("M_RE_MINT_OPERATOR_ROLE");

    /**
     * @notice actor that can burn mRE
     */
    bytes32 public constant M_RE_BURN_OPERATOR_ROLE =
        keccak256("M_RE_BURN_OPERATOR_ROLE");

    /**
     * @notice actor that can pause mRE
     */
    bytes32 public constant M_RE_PAUSE_OPERATOR_ROLE =
        keccak256("M_RE_PAUSE_OPERATOR_ROLE");

    /**
     * @notice actor that is exempt from mRE min balance checks
     */
    bytes32 public constant M_RE_MIN_BALANCE_EXEMPT_ROLE =
        keccak256("M_RE_MIN_BALANCE_EXEMPT_ROLE");

    /**
     * @dev leaving a storage gap for futures updates
     */
    uint256[50] private __gap;

    /**
     * @inheritdoc mToken
     */
    function _getNameSymbol()
        internal
        pure
        override
        returns (string memory, string memory)
    {
        return ("Midas Reinsurance", "mRE");
    }

    /**
     * @dev AC role, owner of which can mint mRE token
     */
    function _minterRole() internal pure override returns (bytes32) {
        return M_RE_MINT_OPERATOR_ROLE;
    }

    /**
     * @dev AC role, owner of which can burn mRE token
     */
    function _burnerRole() internal pure override returns (bytes32) {
        return M_RE_BURN_OPERATOR_ROLE;
    }

    /**
     * @dev AC role, owner of which can pause mRE token
     */
    function _pauserRole() internal pure override returns (bytes32) {
        return M_RE_PAUSE_OPERATOR_ROLE;
    }

    /**
     * @inheritdoc mTokenMinBalance
     */
    function _minBalanceExemptRole() internal pure override returns (bytes32) {
        return M_RE_MIN_BALANCE_EXEMPT_ROLE;
    }
}
