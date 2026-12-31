// SPDX-License-Identifier: BUSL-1.1
pragma solidity 0.8.34;

import {RedemptionVault} from "./RedemptionVault.sol";
import {RedemptionVaultInitParams} from "./interfaces/IRedemptionVault.sol";
import {CommonVaultInitParams} from "./interfaces/IManageableVault.sol";
import {IUSDYManager} from "./interfaces/usdy/IUSDYManager.sol";
import {IVaultWithUSDY} from "./interfaces/usdy/IVaultWithUSDY.sol";
import {VaultsWithUSDYLibrary} from "./libraries/VaultsWithUSDYLibrary.sol";

/// @notice V2 redemption vault configured for USDY.
contract RedemptionVaultWithUSDY is RedemptionVault, IVaultWithUSDY {
    /// @notice Settlement token, fixed at initialization.
    address public usdc;

    /// @notice Reserve token, fixed at initialization.
    address public usdy;

    /// @inheritdoc IVaultWithUSDY
    IUSDYManager public usdyManager;

    /// @notice Optional peer for the subscription fee check.
    IVaultWithUSDY public depositVaultPaired;

    /// @notice Maximum extra raw USDC quoted to meet a minimum sale per payout.
    uint256 public maxExtraUsdc;

    uint256[50] private __gap;

    /// @notice Emitted when the vault changes its USDY Instant Manager.
    event SetUsdyManager(address indexed newManager);

    /// @notice Optional deposit vault for the entry fee check.
    event SetDepositVaultPaired(address indexed newVault);

    /// @notice Maximum extra USDC per payout in raw token units.
    event SetMaxExtraUsdc(uint256 maxExtraUsdc);

    /// @custom:oz-upgrades-unsafe-allow constructor
    constructor(bytes32 _contractAdminRole, bytes32 _greenlistedRole)
        RedemptionVault(_contractAdminRole, _greenlistedRole)
    {}

    /// @notice Initialize the V2 vault and its USDY settings in one proxy call.
    function initialize(
        CommonVaultInitParams calldata _commonVaultInitParams,
        RedemptionVaultInitParams calldata _redemptionInitParams,
        address _usdc,
        address _usdy,
        address _usdyManager,
        address _depositVaultPaired,
        uint256 _maxExtraUsdc
    ) external {
        initialize(_commonVaultInitParams, _redemptionInitParams);

        usdc = _usdc;
        usdy = _usdy;
        _setUsdyManager(_usdyManager);
        depositVaultPaired = IVaultWithUSDY(_depositVaultPaired);
        maxExtraUsdc = _maxExtraUsdc;
    }

    /// @notice Replace the manager while keeping both configured assets fixed.
    function setUsdyManager(address _usdyManager) external onlyContractAdmin {
        _setUsdyManager(_usdyManager);
        emit SetUsdyManager(_usdyManager);
    }

    /// @notice Use zero to skip the entry fee check.
    function setDepositVaultPaired(address _depositVaultPaired)
        external
        onlyContractAdmin
    {
        depositVaultPaired = IVaultWithUSDY(_depositVaultPaired);
        emit SetDepositVaultPaired(_depositVaultPaired);
    }

    /// @notice Set the extra sale cap in raw USDC units. Zero disables excess sales.
    function setMaxExtraUsdc(uint256 _maxExtraUsdc) external onlyContractAdmin {
        maxExtraUsdc = _maxExtraUsdc;
        emit SetMaxExtraUsdc(_maxExtraUsdc);
    }

    /// @dev The linked library uses the manager's prices for both assets.
    function _obtainVaultLiquidity(
        address tokenOut,
        uint256 missingAmountBase18,
        uint256, /* tokenOutRate */
        uint256 currentTokenOutBalanceBase18,
        uint256 /* tokenOutDecimals */
    ) internal virtual override returns (uint256) {
        if (tokenOut != usdc) return 0;

        return
            VaultsWithUSDYLibrary.obtainRedemptionLiquidity(
                usdyManager,
                depositVaultPaired,
                usdy,
                tokenOut,
                missingAmountBase18,
                currentTokenOutBalanceBase18,
                maxExtraUsdc
            );
    }

    function _setUsdyManager(address manager) private {
        VaultsWithUSDYLibrary.validateConfig(usdc, usdy, manager);
        usdyManager = IUSDYManager(manager);
    }
}
