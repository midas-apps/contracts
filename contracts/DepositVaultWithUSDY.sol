// SPDX-License-Identifier: BUSL-1.1
pragma solidity 0.8.34;

import {IERC20Upgradeable as IERC20} from "@openzeppelin/contracts-upgradeable/token/ERC20/IERC20Upgradeable.sol";
import {SafeERC20Upgradeable as SafeERC20} from "@openzeppelin/contracts-upgradeable/token/ERC20/utils/SafeERC20Upgradeable.sol";

import {DepositVault} from "./DepositVault.sol";
import {DepositVaultInitParams} from "./interfaces/IDepositVault.sol";
import {CommonVaultInitParams} from "./interfaces/IManageableVault.sol";
import {IUSDYManager} from "./interfaces/usdy/IUSDYManager.sol";
import {IVaultWithUSDY} from "./interfaces/usdy/IVaultWithUSDY.sol";
import {VaultsWithUSDYLibrary} from "./libraries/VaultsWithUSDYLibrary.sol";

/// @notice V2 deposit vault configured for USDY.
contract DepositVaultWithUSDY is DepositVault, IVaultWithUSDY {
    using SafeERC20 for IERC20;

    /// @notice Settlement token, fixed at initialization.
    address public usdc;

    /// @notice Reserve token, fixed at initialization.
    address public usdy;

    /// @inheritdoc IVaultWithUSDY
    IUSDYManager public usdyManager;

    /// @notice Optional peer for the redemption fee check.
    IVaultWithUSDY public redemptionVaultPaired;

    /// @notice Whether to invest incoming USDC in USDY.
    bool public usdyDepositsEnabled;

    /// @notice Whether eligible investment failures can fall back to USDC.
    bool public autoInvestFallbackEnabled;

    uint256[50] private __gap;

    /// @notice Only USDC can be invested in USDY.
    error UnsupportedToken(address token);

    /// @notice Ondo charges a fee on the purchase or on the paired redemption.
    error FeesNotMatched();

    /// @notice The vault cannot complete the purchase.
    error AutoInvestFailed(bytes err);

    /// @notice The manager did not consume the exact USDC approval.
    error AllowanceNotConsumed();

    /// @notice Emitted when the vault changes its USDY Instant Manager.
    event SetUsdyManager(address indexed newManager);

    /// @notice Optional redemption vault for the exit fee check.
    event SetRedemptionVaultPaired(address indexed newVault);

    /// @notice Whether USDY purchases are enabled.
    event SetUsdyDepositsEnabled(bool indexed enabled);

    /// @notice Whether eligible purchase failures can fall back to USDC.
    event SetAutoInvestFallbackEnabled(bool indexed enabled);

    /// @custom:oz-upgrades-unsafe-allow constructor
    constructor(bytes32 _contractAdminRole, bytes32 _greenlistedRole)
        DepositVault(_contractAdminRole, _greenlistedRole)
    {}

    /// @notice Initialize the V2 vault and its USDY settings in one proxy call.
    function initialize(
        CommonVaultInitParams calldata _commonVaultInitParams,
        DepositVaultInitParams calldata _depositInitParams,
        address _usdc,
        address _usdy,
        address _usdyManager,
        address _redemptionVaultPaired
    ) external {
        initialize(_commonVaultInitParams, _depositInitParams);

        usdc = _usdc;
        usdy = _usdy;
        _setUsdyManager(_usdyManager);
        redemptionVaultPaired = IVaultWithUSDY(_redemptionVaultPaired);
    }

    /// @notice Replace the manager while keeping both configured assets fixed.
    function setUsdyManager(address _usdyManager) external onlyContractAdmin {
        _setUsdyManager(_usdyManager);
        emit SetUsdyManager(_usdyManager);
    }

    /// @notice Use zero to skip the exit fee check. Custody stays with tokensReceiver.
    function setRedemptionVaultPaired(address _redemptionVaultPaired)
        external
        onlyContractAdmin
    {
        redemptionVaultPaired = IVaultWithUSDY(_redemptionVaultPaired);
        emit SetRedemptionVaultPaired(_redemptionVaultPaired);
    }

    /// @notice Enable or disable USDY purchases.
    function setUsdyDepositsEnabled(bool enabled) external onlyContractAdmin {
        usdyDepositsEnabled = enabled;
        emit SetUsdyDepositsEnabled(enabled);
    }

    /// @notice Allow or disallow forwarding USDC on eligible investment failures.
    function setAutoInvestFallbackEnabled(bool enabled)
        external
        onlyContractAdmin
    {
        autoInvestFallbackEnabled = enabled;
        emit SetAutoInvestFallbackEnabled(enabled);
    }

    /// @dev Keep V2 accounting and minting in the base vault.
    function _instantTransferTokensToTokensReceiver(
        address tokenIn,
        uint256 amountToken,
        uint256 tokensDecimals
    ) internal virtual override {
        if (!usdyDepositsEnabled) {
            return
                super._instantTransferTokensToTokensReceiver(
                    tokenIn,
                    amountToken,
                    tokensDecimals
                );
        }

        _autoInvest(tokenIn, amountToken, tokensDecimals);
    }

    /// @dev Invest the pending portion when the request is submitted.
    function _requestTransferTokensToTokensReceiver(
        address tokenIn,
        uint256 amountToken,
        uint256 tokensDecimals
    ) internal virtual override {
        if (!usdyDepositsEnabled) {
            return
                super._requestTransferTokensToTokensReceiver(
                    tokenIn,
                    amountToken,
                    tokensDecimals
                );
        }

        _autoInvest(tokenIn, amountToken, tokensDecimals);
    }

    function _autoInvest(
        address tokenIn,
        uint256 amountToken,
        uint256 tokensDecimals
    ) private {
        require(tokenIn == usdc, UnsupportedToken(tokenIn));
        uint256 amount = _tokenTransferFromUser(
            tokenIn,
            address(this),
            amountToken,
            tokensDecimals
        );
        _investUsdc(amount);
    }

    /// @dev Only a confirmed fee mismatch or a reverted subscription can use fallback.
    function _investUsdc(uint256 amount) private {
        IUSDYManager manager = usdyManager;
        if (
            !VaultsWithUSDYLibrary.validateFees(
                manager,
                redemptionVaultPaired,
                usdy,
                usdc
            )
        ) {
            return
                _fallbackDeposit(
                    abi.encodeWithSelector(FeesNotMatched.selector),
                    manager,
                    amount
                );
        }

        uint256 minimum = VaultsWithUSDYLibrary.minimumOutput(
            manager,
            usdy,
            usdc,
            amount
        );
        IERC20 reserve = IERC20(usdy);
        IERC20 cash = IERC20(usdc);
        uint256 beforeBalance = reserve.balanceOf(address(this));
        cash.forceApprove(address(manager), amount);
        try manager.subscribe(usdc, amount, minimum) returns (
            uint256 reported
        ) {
            _requireSlippageNotExceeded(reported, minimum);
        } catch (bytes memory err) {
            return _fallbackDeposit(err, manager, amount);
        }
        require(
            cash.allowance(address(this), address(manager)) == 0,
            AllowanceNotConsumed()
        );

        uint256 received = reserve.balanceOf(address(this)) - beforeBalance;
        _requireSlippageNotExceeded(received, minimum);

        address receiver = tokensReceiver;
        uint256 beforeReceiver = reserve.balanceOf(receiver);
        reserve.safeTransfer(receiver, received);
        _requireSlippageNotExceeded(
            reserve.balanceOf(receiver) - beforeReceiver,
            received
        );
    }

    /// @dev Clear any approval that survived a reverted call and forward only this portion.
    function _fallbackDeposit(
        bytes memory err,
        IUSDYManager manager,
        uint256 amount
    ) private {
        require(autoInvestFallbackEnabled, AutoInvestFailed(err));

        IERC20 cash = IERC20(usdc);
        cash.forceApprove(address(manager), 0);
        cash.safeTransfer(tokensReceiver, amount);
    }

    function _setUsdyManager(address manager) private {
        VaultsWithUSDYLibrary.validateConfig(usdc, usdy, manager);
        usdyManager = IUSDYManager(manager);
    }
}
