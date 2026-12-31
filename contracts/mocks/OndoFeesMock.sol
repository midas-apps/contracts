// SPDX-License-Identifier: BUSL-1.1
pragma solidity 0.8.34;

import {IOndoFees} from "../interfaces/usdy/IOndoFees.sol";

contract OndoFeesMock is IOndoFees {
    struct Tariff {
        FeeConfig general;
        UserFeeConfig user;
        bool configured;
    }

    mapping(bytes32 => Tariff) private _tariffs;

    function setFee(
        bytes32 id,
        FeeConfig calldata general,
        UserFeeConfig calldata user
    ) external {
        _tariffs[id] = Tariff(general, user, true);
    }

    function getActiveFeeConfig(
        address,
        address,
        bytes32 id
    )
        external
        view
        returns (FeeConfig memory general, UserFeeConfig memory user)
    {
        Tariff storage tariff = _tariffs[id];
        if (!tariff.configured) return (FeeConfig(true, 0, 0), user);
        return (tariff.general, tariff.user);
    }
}
