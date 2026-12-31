// SPDX-License-Identifier: BUSL-1.1
pragma solidity 0.8.34;

import {ERC20Mock} from "./ERC20Mock.sol";

/// @notice ERC20 for USDY vault tests with configurable transfer failures.
contract USDYTokenMock is ERC20Mock {
    address private _blockedRecipient;
    address private _shortRecipient;

    error TransferRejected(address from, address to, uint256 amount);

    constructor(uint8 decimals_) ERC20Mock(decimals_) {}

    function rejectTransfersTo(address recipient) external {
        _blockedRecipient = recipient;
    }

    function shortenTransfersTo(address recipient) external {
        _shortRecipient = recipient;
    }

    function _transfer(
        address from,
        address to,
        uint256 amount
    ) internal override {
        require(to != _blockedRecipient, TransferRejected(from, to, amount));
        if (to == _shortRecipient && amount > 0) {
            // Debit the full amount but credit the recipient one raw unit less.
            _burn(from, 1);
            amount -= 1;
        }
        super._transfer(from, to, amount);
    }
}
