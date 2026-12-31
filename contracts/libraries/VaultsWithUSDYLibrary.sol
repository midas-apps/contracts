// SPDX-License-Identifier: BUSL-1.1
pragma solidity 0.8.34;

import {IERC20Upgradeable as IERC20} from "@openzeppelin/contracts-upgradeable/token/ERC20/IERC20Upgradeable.sol";
import {SafeERC20Upgradeable as SafeERC20} from "@openzeppelin/contracts-upgradeable/token/ERC20/utils/SafeERC20Upgradeable.sol";
import {Math} from "@openzeppelin/contracts/utils/math/Math.sol";

import {MidasInitializable} from "../abstract/MidasInitializable.sol";
import {IManageableVault} from "../interfaces/IManageableVault.sol";
import {IOndoFees} from "../interfaces/usdy/IOndoFees.sol";
import {IOndoOracle} from "../interfaces/usdy/IOndoOracle.sol";
import {IUSDYManager} from "../interfaces/usdy/IUSDYManager.sol";
import {IVaultWithUSDY} from "../interfaces/usdy/IVaultWithUSDY.sol";
import {DecimalsCorrectionLibrary} from "./DecimalsCorrectionLibrary.sol";
import {RedemptionSwapperHelpersLibrary} from "./RedemptionSwapperHelpersLibrary.sol";

/// @notice USDY fee checks, purchase quotes and redemption liquidity.
library VaultsWithUSDYLibrary {
    using SafeERC20 for IERC20;
    using DecimalsCorrectionLibrary for uint256;
    using RedemptionSwapperHelpersLibrary for uint256;

    uint256 private constant _USDC_DECIMALS = 6;
    uint256 private constant _USDC_SCALE = 10**(18 - _USDC_DECIMALS);

    /// @notice The vault has no registered ID for USDY.
    error UnregisteredVault(address vault);

    /// @notice The fee module returned zero or two active tariffs.
    error InvalidFeeConfig(address vault);

    /// @notice The manager's oracle returned a zero price for this token.
    error InvalidAssetPrice(address token);

    /// @notice The input would return less than one raw output unit.
    error ZeroMinimumOutput();

    /// @notice The manager did not consume the exact USDY approval.
    error AllowanceNotConsumed();

    /// @notice Check the manager against the independently configured reserve.
    function validateConfig(
        address usdc,
        address usdy,
        address manager
    ) external view {
        require(usdc != address(0), MidasInitializable.InvalidAddress(usdc));
        require(
            usdy != address(0) && usdy != usdc,
            MidasInitializable.InvalidAddress(usdy)
        );
        require(
            manager.code.length != 0 &&
                IUSDYManager(manager).rwaToken() == usdy,
            MidasInitializable.InvalidAddress(manager)
        );
    }

    /// @notice Check the deposit vault first, then its optional redemption vault.
    /// @return False only for a confirmed fee. Unverifiable fees revert.
    function validateFees(
        IUSDYManager manager,
        IVaultWithUSDY pairedVault,
        address usdy,
        address usdc
    ) external view returns (bool) {
        return _validateFees(manager, pairedVault, usdy, usdc, true);
    }

    function _validateFees(
        IUSDYManager manager,
        IVaultWithUSDY pairedVault,
        address usdy,
        address usdc,
        bool isSubscription
    ) private view returns (bool) {
        if (!_isFeeFree(manager, address(this), usdy, usdc, isSubscription))
            return false;

        return
            address(pairedVault) == address(0) ||
            _isFeeFree(
                pairedVault.usdyManager(),
                address(pairedVault),
                usdy,
                usdc,
                !isSubscription
            );
    }

    function _isFeeFree(
        IUSDYManager manager,
        address vault,
        address usdy,
        address usdc,
        bool isSubscription
    ) private view returns (bool) {
        bytes32 id = manager.ondoIDRegistry().getRegisteredID(usdy, vault);
        require(id != bytes32(0), UnregisteredVault(vault));
        IOndoFees fees = isSubscription
            ? manager.ondoSubscriptionFees()
            : manager.ondoRedemptionFees();
        (
            IOndoFees.FeeConfig memory general,
            IOndoFees.UserFeeConfig memory user
        ) = fees.getActiveFeeConfig(usdy, usdc, id);
        require(
            general.active != user.feeConfig.active,
            InvalidFeeConfig(vault)
        );

        IOndoFees.FeeConfig memory active = general.active
            ? general
            : user.feeConfig;
        // A waiver can expire even if the configured fee stays the same.
        return active.flatFee == 0 && active.bpsFee == 0;
    }

    /// @notice Full fee-free USDY output at the manager's prices.
    /// @dev The V2 helper floors the USD value before converting to the output token.
    function minimumOutput(
        IUSDYManager manager,
        address usdy,
        address usdc,
        uint256 usdcAmount
    ) external view returns (uint256 usdyAmount) {
        (uint256 usdyPrice, uint256 usdcPrice) = _prices(manager, usdy, usdc);
        usdyAmount = usdcAmount
            .convertToBase18(_USDC_DECIMALS)
            .convertTokenAmountRoundingDown(usdcPrice, usdyPrice);
        require(usdyAmount != 0, ZeroMinimumOutput());
    }

    /// @notice Sell USDY for missing USDC and return the actual increase in base 18.
    function obtainRedemptionLiquidity(
        IUSDYManager manager,
        IVaultWithUSDY pairedVault,
        address usdy,
        address usdc,
        uint256 missingAmountBase18,
        uint256 currentUsdcBalanceBase18,
        uint256 maxExtraUsdc
    ) external returns (uint256 receivedBase18) {
        (uint256 input, uint256 minimum) = saleAmounts(
            manager,
            pairedVault,
            usdy,
            usdc,
            missingAmountBase18,
            maxExtraUsdc
        );
        if (input == 0) return 0;

        IERC20 reserve = IERC20(usdy);
        reserve.forceApprove(address(manager), input);
        uint256 reported = manager.redeem(input, usdc, minimum);
        require(
            reported >= minimum,
            IManageableVault.SlippageExceeded(minimum, reported)
        );
        require(
            reserve.allowance(address(this), address(manager)) == 0,
            AllowanceNotConsumed()
        );
        receivedBase18 =
            IERC20(usdc).balanceOf(address(this)).convertToBase18(
                _USDC_DECIMALS
            ) -
            currentUsdcBalanceBase18;
        uint256 minimumBase18 = minimum.convertToBase18(_USDC_DECIMALS);
        require(
            receivedBase18 >= minimumBase18,
            IManageableVault.SlippageExceeded(minimumBase18, receivedBase18)
        );
    }

    /// @notice Size the sale against the gap and inventory. Ondo enforces its own limits.
    /// @dev Only the smallest sale meeting the minimum may exceed the gap.
    /// @param maxExtraUsdc Allowed surplus per payout in raw USDC units.
    /// @return usdyIn Least raw USDY for this contribution.
    /// @return usdcOut Full fee-free quote in raw USDC.
    function saleAmounts(
        IUSDYManager manager,
        IVaultWithUSDY pairedVault,
        address usdy,
        address usdc,
        uint256 missingAmountBase18,
        uint256 maxExtraUsdc
    ) internal view returns (uint256 usdyIn, uint256 usdcOut) {
        if (missingAmountBase18 == 0) return (0, 0);
        uint256 inventory = IERC20(usdy).balanceOf(address(this));
        if (
            inventory == 0 ||
            !_validateFees(manager, pairedVault, usdy, usdc, false)
        ) return (0, 0);

        (uint256 usdyPrice, uint256 usdcPrice) = _prices(manager, usdy, usdc);
        return
            _boundedSale(
                inventory,
                Math.ceilDiv(missingAmountBase18, _USDC_SCALE),
                manager.minimumRedemptionUSD(),
                maxExtraUsdc,
                usdyPrice,
                usdcPrice
            );
    }

    function _boundedSale(
        uint256 inventory,
        uint256 target,
        uint256 minUsd,
        uint256 maxExtraUsdc,
        uint256 usdyPrice,
        uint256 usdcPrice
    ) private pure returns (uint256 usdyIn, uint256 usdcOut) {
        // Find the best attainable quote, then spend the least USDY for it.
        uint256 last = Math.min(
            inventory,
            _usdyForUsdc(target + 1, usdcPrice, usdyPrice) - 1
        );
        uint256 quote = _usdcForUsdy(last, usdyPrice, usdcPrice);
        uint256 minInput = Math.mulDiv(
            minUsd,
            1e18,
            usdyPrice,
            Math.Rounding.Up
        );
        usdyIn = Math.max(_usdyForUsdc(quote, usdcPrice, usdyPrice), minInput);

        if (usdyIn == 0 || usdyIn > inventory) return (0, 0);
        // Match Ondo's checked multiplication before division.
        if ((usdyIn * usdyPrice) / 1e18 < minUsd) return (0, 0);
        usdcOut = _usdcForUsdy(usdyIn, usdyPrice, usdcPrice);
        if (usdcOut == 0) return (0, 0);
        if (
            usdcOut > target &&
            (usdyIn != minInput || usdcOut - target > maxExtraUsdc)
        ) return (0, 0);
    }

    function _usdcForUsdy(
        uint256 usdyAmount,
        uint256 usdyPrice,
        uint256 usdcPrice
    ) private pure returns (uint256) {
        return
            usdyAmount
                .convertTokenAmountRoundingDown(usdyPrice, usdcPrice)
                .convertFromBase18(_USDC_DECIMALS);
    }

    function _usdyForUsdc(
        uint256 usdcAmount,
        uint256 usdcPrice,
        uint256 usdyPrice
    ) private pure returns (uint256) {
        return
            usdcAmount
                .convertToBase18(_USDC_DECIMALS)
                .convertTokenAmountRoundingUp(usdcPrice, usdyPrice);
    }

    function _prices(
        IUSDYManager manager,
        address usdy,
        address usdc
    ) private view returns (uint256 usdyPrice, uint256 usdcPrice) {
        IOndoOracle oracle = manager.ondoOracle();
        usdcPrice = _price(oracle, usdc);
        usdyPrice = _price(oracle, usdy);
    }

    function _price(IOndoOracle oracle, address token)
        private
        view
        returns (uint256 price)
    {
        price = oracle.getAssetPrice(token);
        require(price != 0, InvalidAssetPrice(token));
    }
}
