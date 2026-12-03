// SPDX-License-Identifier: BUSL-1.1
pragma solidity 0.8.34;

import {IERC20Upgradeable as IERC20} from "@openzeppelin/contracts-upgradeable/token/ERC20/IERC20Upgradeable.sol";
import {IERC20MetadataUpgradeable as IERC20Metadata} from "@openzeppelin/contracts-upgradeable/token/ERC20/extensions/IERC20MetadataUpgradeable.sol";
import {SafeERC20Upgradeable as SafeERC20} from "@openzeppelin/contracts-upgradeable/token/ERC20/utils/SafeERC20Upgradeable.sol";

import {IFullRedemptionVault, Bounds, FullRedemptionRequest, FullRedemptionStatus, FullRedemptionVaultInitParams} from "./interfaces/IFullRedemptionVault.sol";
import {IManageableVault} from "./interfaces/IManageableVault.sol";
import {IMidasPauseManager} from "./interfaces/IMidasPauseManager.sol";
import {IMToken} from "./interfaces/IMToken.sol";
import {IDataFeed} from "./interfaces/IDataFeed.sol";

import {ManageableVault} from "./abstract/ManageableVault.sol";
import {MidasInitializable} from "./abstract/MidasInitializable.sol";
import {WithSanctionsList} from "./abstract/WithSanctionsList.sol";
import {Blacklistable} from "./access/Blacklistable.sol";
import {Greenlistable} from "./access/Greenlistable.sol";
import {WithMidasAccessControl} from "./access/WithMidasAccessControl.sol";

import {DecimalsCorrectionLibrary} from "./libraries/DecimalsCorrectionLibrary.sol";
import {PauseGuardsLibrary} from "./libraries/PauseGuardsLibrary.sol";

/**
 * @title FullRedemptionVault
 * @notice Smart contract that handles full redemptions of mToken.
 * A wallet creates a request and pays a deposit, an admin reserves
 * liquidity for this request only, and the wallet claims in steps
 * @dev it is linked to one redemption vault and reads the payment tokens,
 * the mToken data feed, the fee waivers and the tokens receiver from it.
 * All stored amounts have 18 decimals and are multiples of one unit
 * of their token, so a transfer never needs rounding
 * @author RedDuck Software
 */
contract FullRedemptionVault is
    IFullRedemptionVault,
    Blacklistable,
    Greenlistable,
    WithSanctionsList
{
    using DecimalsCorrectionLibrary for uint256;
    using SafeERC20 for IERC20;

    /**
     * @notice 100 percent with base 100
     * @dev for example, 10% will be (10 * 100)%
     */
    uint256 public constant ONE_HUNDRED_PERCENT = 100 * 100;

    /**
     * @notice timelock delay of the functions that always go through the timelock
     */
    uint32 public constant TIMELOCK_DELAY = 2 days;

    /**
     * @dev role that grants admin rights to the contract
     * @custom:oz-upgrades-unsafe-allow state-variable-immutable
     */
    // solhint-disable-next-line var-name-mixedcase
    bytes32 private immutable _CONTRACT_ADMIN_ROLE;

    /**
     * @dev role that grants greenlisted status to the contract
     * @custom:oz-upgrades-unsafe-allow state-variable-immutable
     */
    // solhint-disable-next-line var-name-mixedcase
    bytes32 private immutable _GREENLISTED_ROLE;

    /**
     * @notice linked redemption vault
     * @dev typed as the vault base contract, so that the compiler checks
     * every getter that is read from it
     */
    ManageableVault public redemptionVault;

    /**
     * @notice mToken token. Read from the linked vault at initialization
     */
    IMToken public mToken;

    /**
     * @notice next request id
     */
    uint256 public currentRequestId;

    /**
     * @notice deposit as a share of the request value, 1% = 100
     */
    uint256 public depositPercentageBps;

    /**
     * @notice service fee in USD (decimals 18)
     */
    uint256 public serviceFeeAmount;

    /**
     * @notice address that receives service fees
     */
    address public serviceFeeReceiver;

    /**
     * @notice time in seconds from processing to the deadline of a request
     */
    uint256 public claimPeriod;

    /**
     * @notice largest difference between a safe processing rate
     * and the rate at request creation time, 1% = 100
     */
    uint256 public rateToleranceBps;

    /**
     * @notice largest difference between a rate of `safeAdjustRate`
     * and `processedRate` of the request, 1% = 100
     */
    uint256 public maxRateAdjustmentBps;

    /**
     * @notice smallest value of a request in USD (decimals 18)
     */
    uint256 public minRequestAmount;

    /**
     * @notice if true, a wallet can have only one request that is not final
     */
    bool public enforceRequestUnicity;

    /**
     * @notice bounds of `depositPercentageBps`
     */
    Bounds public depositPercentageBpsBounds;

    /**
     * @notice bounds of `serviceFeeAmount`
     */
    Bounds public serviceFeeAmountBounds;

    /**
     * @notice bounds of `minRequestAmount`
     */
    Bounds public minRequestAmountBounds;

    /**
     * @notice bounds of `claimPeriod`
     */
    Bounds public claimPeriodBounds;

    /**
     * @notice bounds of `rateToleranceBps`
     */
    Bounds public rateToleranceBpsBounds;

    /**
     * @notice bounds of `maxRateAdjustmentBps`
     */
    Bounds public maxRateAdjustmentBpsBounds;

    /**
     * @notice mapping, token address to the amount that belongs to requests,
     * the sum of reserved liquidity, deposits and service fees (decimals 18)
     */
    mapping(address => uint256) public held;

    /**
     * @notice mapping, payment token address to the amount of it that
     * the vault can still reserve for requests (decimals 18).
     * `type(uint256).max` means no limit
     */
    mapping(address => uint256) public tokenAllowance;

    /**
     * @notice mapping, user address => is free from the minimum request size
     */
    mapping(address => bool) public isFreeFromMinAmount;

    /**
     * @notice mapping, account address => is the service fee waived
     */
    mapping(address => bool) public serviceFeeWaived;

    /**
     * @notice mapping, wallet address to the number of its requests
     * that are not final
     */
    mapping(address => uint256) public activeRequests;

    /**
     * @dev mapping, requestId to request data
     */
    mapping(uint256 => FullRedemptionRequest) private _requests;

    /**
     * @dev leaving a storage gap for futures updates
     */
    uint256[50] private __gap;

    /**
     * @notice constructor
     * @param _contractAdminRole contract admin role
     * @param _greenlistedRole greenlisted role
     * @custom:oz-upgrades-unsafe-allow constructor
     */
    constructor(bytes32 _contractAdminRole, bytes32 _greenlistedRole)
        MidasInitializable()
    {
        _CONTRACT_ADMIN_ROLE = _contractAdminRole;
        _GREENLISTED_ROLE = _greenlistedRole;
    }

    /**
     * @notice upgradeable pattern contract`s initializer
     * @param _initParams init params
     */
    function initialize(FullRedemptionVaultInitParams calldata _initParams)
        external
        initializer
    {
        __WithMidasAccessControl_init(_initParams.ac);
        __WithSanctionsList_init_unchained(_initParams.sanctionsList);

        require(
            _initParams.redemptionVault != address(0),
            InvalidAddress(_initParams.redemptionVault)
        );
        _validateServiceFeeReceiver(_initParams.serviceFeeReceiver);
        _validateBps(_initParams.depositPercentageBps);
        _validateBps(_initParams.rateToleranceBps);
        _validateBps(_initParams.maxRateAdjustmentBps);

        redemptionVault = ManageableVault(_initParams.redemptionVault);
        mToken = redemptionVault.mToken();

        serviceFeeReceiver = _initParams.serviceFeeReceiver;
        depositPercentageBps = _initParams.depositPercentageBps;
        serviceFeeAmount = _initParams.serviceFeeAmount;
        minRequestAmount = _initParams.minRequestAmount;
        claimPeriod = _initParams.claimPeriod;
        rateToleranceBps = _initParams.rateToleranceBps;
        maxRateAdjustmentBps = _initParams.maxRateAdjustmentBps;
        enforceRequestUnicity = _initParams.enforceRequestUnicity;

        // as in the setters, a value is not compared with its bounds here
        _setBounds(
            depositPercentageBpsBounds,
            _initParams.depositPercentageBpsBounds,
            true
        );
        _setBounds(
            serviceFeeAmountBounds,
            _initParams.serviceFeeAmountBounds,
            false
        );
        _setBounds(
            minRequestAmountBounds,
            _initParams.minRequestAmountBounds,
            false
        );
        _setBounds(claimPeriodBounds, _initParams.claimPeriodBounds, false);
        _setBounds(
            rateToleranceBpsBounds,
            _initParams.rateToleranceBpsBounds,
            true
        );
        _setBounds(
            maxRateAdjustmentBpsBounds,
            _initParams.maxRateAdjustmentBpsBounds,
            true
        );
    }

    /**
     * @inheritdoc IFullRedemptionVault
     */
    function createRequest(
        address paymentToken,
        address depositAsset,
        uint256 amountMToken,
        uint256 maxPayAmount
    ) external returns (uint256 requestId) {
        _validateUserAccess(msg.sender, true);
        require(amountMToken > 0, IManageableVault.InvalidAmount());
        require(
            !enforceRequestUnicity || activeRequests[msg.sender] == 0,
            ActiveRequestExists(msg.sender)
        );

        uint256 tokenFee = _requireStableToken(paymentToken);

        FullRedemptionRequest memory request;

        request.wallet = msg.sender;
        request.paymentToken = paymentToken;
        request.depositAsset = depositAsset;
        request.status = FullRedemptionStatus.Submitted;
        request.requested = amountMToken;
        request.remaining = amountMToken;
        request.savedRate = _getMTokenRate();
        request.feePercent = redemptionVault.waivedFeeRestriction(msg.sender)
            ? 0
            : tokenFee;

        // a fee of 100% leaves nothing to reserve,
        // so the request could never be processed
        require(
            request.feePercent < ONE_HUNDRED_PERCENT,
            IManageableVault.InvalidFee(request.feePercent)
        );

        (uint256 depositBps, uint256 serviceFeeUsd) = _getCreationSettings(
            msg.sender,
            (amountMToken * request.savedRate) / 10**18
        );

        uint256 depositDecimals;

        if (depositAsset == address(mToken)) {
            depositDecimals = _tokenDecimals(depositAsset);

            // a deposit in mToken is a share of the requested mToken,
            // it needs no rate. The service fee is in USD
            request.depositLeft =
                (amountMToken * depositBps) /
                ONE_HUNDRED_PERCENT;
            request.serviceFee = (serviceFeeUsd * 10**18) / request.savedRate;
        } else {
            // the deposit asset counts as 1 USD only while its data feed is healthy
            _requireStableToken(depositAsset);

            depositDecimals = _tokenDecimals(depositAsset);

            request.depositLeft = _truncate(
                (amountMToken * request.savedRate * depositBps) /
                    (10**18 * ONE_HUNDRED_PERCENT),
                depositDecimals
            );
            request.serviceFee = _truncate(serviceFeeUsd, depositDecimals);
        }

        uint256 payAmount = request.depositLeft + request.serviceFee;

        require(
            payAmount <= maxPayAmount,
            MaxPayAmountExceeded(maxPayAmount, payAmount)
        );

        requestId = currentRequestId++;

        _requests[requestId] = request;
        held[depositAsset] += payAmount;
        ++activeRequests[msg.sender];

        // only a check, processing decreases the allowance
        _requireAllowance(
            paymentToken,
            _calcReserved(_requests[requestId], request.savedRate),
            false
        );

        _tokenTransferFromTo(
            depositAsset,
            msg.sender,
            address(this),
            payAmount,
            depositDecimals
        );

        emit RequestCreated(
            requestId,
            msg.sender,
            paymentToken,
            depositAsset,
            amountMToken,
            request.depositLeft,
            request.serviceFee,
            request.feePercent,
            request.savedRate
        );
    }

    /**
     * @inheritdoc IFullRedemptionVault
     */
    function safeProcessAtSavedRateBulk(uint256[] calldata requestIds)
        external
        onlyContractAdmin
    {
        for (uint256 i = 0; i < requestIds.length; ++i) {
            _process(requestIds[i], _requests[requestIds[i]].savedRate, true);
        }
    }

    /**
     * @inheritdoc IFullRedemptionVault
     */
    function safeProcessAtCurrentRateBulk(uint256[] calldata requestIds)
        external
        onlyContractAdmin
    {
        uint256 rate = _getMTokenRate();

        for (uint256 i = 0; i < requestIds.length; ++i) {
            _process(requestIds[i], rate, true);
        }
    }

    /**
     * @inheritdoc IFullRedemptionVault
     */
    function safeProcessAtCustomRateBulk(
        uint256[] calldata requestIds,
        uint256 rate
    ) external onlyContractAdmin {
        for (uint256 i = 0; i < requestIds.length; ++i) {
            _process(requestIds[i], rate, true);
        }
    }

    /**
     * @inheritdoc IFullRedemptionVault
     */
    function processAtCustomRate(uint256 requestId, uint256 rate)
        external
        onlyContractAdmin
    {
        _process(requestId, rate, false);
    }

    /**
     * @inheritdoc IFullRedemptionVault
     */
    function safeAdjustRate(uint256 requestId, uint256 newRate)
        external
        onlyContractAdmin
    {
        _adjustRate(requestId, newRate, true);
    }

    /**
     * @inheritdoc IFullRedemptionVault
     */
    function adjustRate(uint256 requestId, uint256 newRate)
        external
        onlyRoleDelayOverride(contractAdminRole(), TIMELOCK_DELAY, true)
    {
        _adjustRate(requestId, newRate, false);
    }

    /**
     * @inheritdoc IFullRedemptionVault
     */
    function claim(
        uint256 requestId,
        uint256 amountMToken,
        uint256 minReceiveAmount
    ) external returns (uint256) {
        return _claim(requestId, amountMToken, minReceiveAmount, msg.sender);
    }

    /**
     * @inheritdoc IFullRedemptionVault
     */
    function claim(
        uint256 requestId,
        uint256 amountMToken,
        uint256 minReceiveAmount,
        address recipient
    ) external returns (uint256) {
        return _claim(requestId, amountMToken, minReceiveAmount, recipient);
    }

    /**
     * @inheritdoc IFullRedemptionVault
     */
    function reallocate(uint256 requestId) external onlyContractAdmin {
        FullRedemptionRequest storage request = _getRequest(requestId);

        _requireStatus(
            requestId,
            request.status,
            FullRedemptionStatus.ReadyToClaim
        );
        require(
            block.timestamp > request.deadline,
            DeadlineNotPassed(requestId, request.deadline)
        );

        address tokensReceiver = redemptionVault.tokensReceiver();
        address paymentToken = request.paymentToken;
        address depositAsset = request.depositAsset;
        uint256 depositDecimals = _tokenDecimals(depositAsset);
        uint256 reserved = request.reserved;
        uint256 depositLeft = request.depositLeft;

        request.status = FullRedemptionStatus.Reallocated;
        request.reserved = 0;
        request.depositLeft = 0;
        held[paymentToken] -= reserved;
        held[depositAsset] -= depositLeft;

        uint256 serviceFee = _finalizeRequest(request);

        // a deposit in mToken is sent, not burned
        _tokenTransferFromTo(
            depositAsset,
            address(this),
            tokensReceiver,
            depositLeft,
            depositDecimals
        );
        _tokenTransferFromTo(
            paymentToken,
            address(this),
            tokensReceiver,
            reserved,
            _tokenDecimals(paymentToken)
        );

        emit RequestReallocated(
            requestId,
            tokensReceiver,
            reserved,
            depositLeft
        );

        _transferServiceFee(
            requestId,
            depositAsset,
            serviceFee,
            depositDecimals
        );
    }

    /**
     * @inheritdoc IFullRedemptionVault
     */
    function cancelRequest(uint256 requestId) external onlyContractAdmin {
        _cancelRequest(requestId, _getRequest(requestId).wallet);
    }

    /**
     * @inheritdoc IFullRedemptionVault
     */
    function cancelRequest(uint256 requestId, address refundAddress)
        external
        onlyRoleDelayOverride(contractAdminRole(), TIMELOCK_DELAY, true)
    {
        _cancelRequest(requestId, refundAddress);
    }

    /**
     * @inheritdoc IFullRedemptionVault
     */
    function pauseRequest(uint256 requestId)
        external
        onlyRoleDelayOverride(
            contractAdminRole(),
            _pauseManager().pauseDelay(),
            true
        )
    {
        FullRedemptionRequest storage request = _getRequest(requestId);

        _requireStatus(
            requestId,
            request.status,
            FullRedemptionStatus.ReadyToClaim
        );
        require(!request.paused, RequestIsPaused(requestId));
        request.paused = true;

        emit RequestPaused(requestId);
    }

    /**
     * @inheritdoc IFullRedemptionVault
     */
    function unpauseRequest(uint256 requestId)
        external
        onlyRoleDelayOverride(
            contractAdminRole(),
            _pauseManager().unpauseDelay(),
            true
        )
    {
        FullRedemptionRequest storage request = _getRequest(requestId);

        _requireStatus(
            requestId,
            request.status,
            FullRedemptionStatus.ReadyToClaim
        );
        require(request.paused, RequestNotPaused(requestId));
        request.paused = false;

        emit RequestUnpaused(requestId);
    }

    /**
     * @inheritdoc IFullRedemptionVault
     */
    function extendDeadline(uint256 requestId, uint256 newDeadline)
        external
        onlyContractAdmin
    {
        FullRedemptionRequest storage request = _getRequest(requestId);

        _requireStatus(
            requestId,
            request.status,
            FullRedemptionStatus.ReadyToClaim
        );

        uint256 period = _getClaimPeriod();

        require(
            newDeadline > request.deadline &&
                newDeadline <= block.timestamp + period,
            InvalidDeadline(requestId, newDeadline)
        );

        request.deadline = newDeadline;

        emit DeadlineExtended(requestId, newDeadline);
    }

    /**
     * @inheritdoc IFullRedemptionVault
     * @dev unlike the other vaults, it sends only free liquidity
     */
    function withdrawToken(address token, uint256 amount)
        external
        onlyContractAdmin
    {
        uint256 free = freeLiquidity(token);
        uint256 amountBase18 = amount.convertToBase18(_tokenDecimals(token));

        require(
            amountBase18 <= free,
            InsufficientFreeLiquidity(token, free, amountBase18)
        );

        address withdrawTo = redemptionVault.tokensReceiver();

        IERC20(token).safeTransfer(withdrawTo, amount);

        emit WithdrawToken(token, withdrawTo, amount);
    }

    /**
     * @inheritdoc IFullRedemptionVault
     * @dev reverts if the new value > 100%
     */
    function setDepositPercentageBps(uint256 newDepositPercentageBps)
        external
        onlyContractAdmin
    {
        _validateBps(newDepositPercentageBps);

        depositPercentageBps = newDepositPercentageBps;
        emit SetDepositPercentageBps(newDepositPercentageBps);
    }

    /**
     * @inheritdoc IFullRedemptionVault
     */
    function setServiceFeeAmount(uint256 newServiceFeeAmount)
        external
        onlyContractAdmin
    {
        serviceFeeAmount = newServiceFeeAmount;
        emit SetServiceFeeAmount(newServiceFeeAmount);
    }

    /**
     * @inheritdoc IFullRedemptionVault
     */
    function setMinRequestAmount(uint256 newMinRequestAmount)
        external
        onlyContractAdmin
    {
        minRequestAmount = newMinRequestAmount;
        emit SetMinRequestAmount(newMinRequestAmount);
    }

    /**
     * @inheritdoc IFullRedemptionVault
     */
    function setClaimPeriod(uint256 newClaimPeriod) external onlyContractAdmin {
        claimPeriod = newClaimPeriod;
        emit SetClaimPeriod(newClaimPeriod);
    }

    /**
     * @inheritdoc IFullRedemptionVault
     * @dev reverts if the new value > 100%
     */
    function setRateToleranceBps(uint256 newRateToleranceBps)
        external
        onlyContractAdmin
    {
        _validateBps(newRateToleranceBps);

        rateToleranceBps = newRateToleranceBps;
        emit SetRateToleranceBps(newRateToleranceBps);
    }

    /**
     * @inheritdoc IFullRedemptionVault
     * @dev reverts if the new value > 100%
     */
    function setMaxRateAdjustmentBps(uint256 newMaxRateAdjustmentBps)
        external
        onlyContractAdmin
    {
        _validateBps(newMaxRateAdjustmentBps);

        maxRateAdjustmentBps = newMaxRateAdjustmentBps;
        emit SetMaxRateAdjustmentBps(newMaxRateAdjustmentBps);
    }

    /**
     * @inheritdoc IFullRedemptionVault
     * @dev reverts if `newBounds.max` > 100%
     */
    function setDepositPercentageBpsBounds(Bounds calldata newBounds)
        external
        onlyRoleDelayOverride(contractAdminRole(), TIMELOCK_DELAY, true)
    {
        _setBounds(depositPercentageBpsBounds, newBounds, true);
        emit SetDepositPercentageBpsBounds(newBounds.min, newBounds.max);
    }

    /**
     * @inheritdoc IFullRedemptionVault
     */
    function setServiceFeeAmountBounds(Bounds calldata newBounds)
        external
        onlyRoleDelayOverride(contractAdminRole(), TIMELOCK_DELAY, true)
    {
        _setBounds(serviceFeeAmountBounds, newBounds, false);
        emit SetServiceFeeAmountBounds(newBounds.min, newBounds.max);
    }

    /**
     * @inheritdoc IFullRedemptionVault
     */
    function setMinRequestAmountBounds(Bounds calldata newBounds)
        external
        onlyRoleDelayOverride(contractAdminRole(), TIMELOCK_DELAY, true)
    {
        _setBounds(minRequestAmountBounds, newBounds, false);
        emit SetMinRequestAmountBounds(newBounds.min, newBounds.max);
    }

    /**
     * @inheritdoc IFullRedemptionVault
     */
    function setClaimPeriodBounds(Bounds calldata newBounds)
        external
        onlyRoleDelayOverride(contractAdminRole(), TIMELOCK_DELAY, true)
    {
        _setBounds(claimPeriodBounds, newBounds, false);
        emit SetClaimPeriodBounds(newBounds.min, newBounds.max);
    }

    /**
     * @inheritdoc IFullRedemptionVault
     * @dev reverts if `newBounds.max` > 100%
     */
    function setRateToleranceBpsBounds(Bounds calldata newBounds)
        external
        onlyRoleDelayOverride(contractAdminRole(), TIMELOCK_DELAY, true)
    {
        _setBounds(rateToleranceBpsBounds, newBounds, true);
        emit SetRateToleranceBpsBounds(newBounds.min, newBounds.max);
    }

    /**
     * @inheritdoc IFullRedemptionVault
     * @dev reverts if `newBounds.max` > 100%
     */
    function setMaxRateAdjustmentBpsBounds(Bounds calldata newBounds)
        external
        onlyRoleDelayOverride(contractAdminRole(), TIMELOCK_DELAY, true)
    {
        _setBounds(maxRateAdjustmentBpsBounds, newBounds, true);
        emit SetMaxRateAdjustmentBpsBounds(newBounds.min, newBounds.max);
    }

    /**
     * @inheritdoc IFullRedemptionVault
     * @dev reverts address zero or equal address(this)
     */
    function setServiceFeeReceiver(address receiver)
        external
        onlyRoleDelayOverride(contractAdminRole(), TIMELOCK_DELAY, true)
    {
        _validateServiceFeeReceiver(receiver);

        serviceFeeReceiver = receiver;
        emit SetServiceFeeReceiver(receiver);
    }

    /**
     * @inheritdoc IFullRedemptionVault
     * @dev does not check that `token` is a payment token, request creation does
     */
    function changeTokenAllowance(address token, uint256 allowance)
        external
        onlyContractAdmin
    {
        tokenAllowance[token] = allowance;
        emit ChangeTokenAllowance(token, allowance);
    }

    /**
     * @inheritdoc IFullRedemptionVault
     */
    function freeFromMinAmount(address user, bool enable)
        external
        onlyContractAdmin
    {
        require(
            isFreeFromMinAmount[user] != enable,
            IManageableVault.SameAddressValue(user)
        );

        isFreeFromMinAmount[user] = enable;
        emit FreeFromMinAmount(user, enable);
    }

    /**
     * @inheritdoc IFullRedemptionVault
     */
    function setServiceFeeWaived(address account, bool enable)
        external
        onlyContractAdmin
    {
        require(serviceFeeWaived[account] != enable, SameBoolValue(enable));

        serviceFeeWaived[account] = enable;
        emit SetServiceFeeWaived(account, enable);
    }

    /**
     * @inheritdoc IFullRedemptionVault
     */
    function setEnforceRequestUnicity(bool enforce) external onlyContractAdmin {
        require(enforceRequestUnicity != enforce, SameBoolValue(enforce));

        enforceRequestUnicity = enforce;
        emit SetEnforceRequestUnicity(enforce);
    }

    /**
     * @inheritdoc IFullRedemptionVault
     */
    function getRequest(uint256 requestId)
        external
        view
        returns (FullRedemptionRequest memory)
    {
        return _requests[requestId];
    }

    /**
     * @inheritdoc IFullRedemptionVault
     */
    function freeLiquidity(address token) public view returns (uint256) {
        uint256 balance = IERC20(token)
            .balanceOf(address(this))
            .convertToBase18(_tokenDecimals(token));
        uint256 heldAmount = held[token];

        return balance > heldAmount ? balance - heldAmount : 0;
    }

    /**
     * @inheritdoc Greenlistable
     */
    function greenlistedRole() public view virtual override returns (bytes32) {
        return _GREENLISTED_ROLE;
    }

    /**
     * @inheritdoc WithMidasAccessControl
     */
    function contractAdminRole()
        public
        view
        virtual
        override
        returns (bytes32)
    {
        return _CONTRACT_ADMIN_ROLE;
    }

    /**
     * @inheritdoc WithMidasAccessControl
     * @dev same as in ManageableVault, a paused function
     * cannot be called by an admin either
     */
    function _validateFunctionAccessWithTimelock(
        bytes32 role,
        uint32 overrideDelay,
        bool roleIsFunctionOperator,
        address account,
        bool validateFunctionRole
    ) internal view override {
        PauseGuardsLibrary.requireFnNotPaused(accessControl, msg.sig);

        super._validateFunctionAccessWithTimelock(
            role,
            overrideDelay,
            roleIsFunctionOperator,
            account,
            validateFunctionRole
        );
    }

    /**
     * @dev processes a request. Sets its rate and its deadline
     * and reserves free liquidity for it. The wallet of the request
     * must pass the greenlist, the blacklist and the sanctions list
     * @param requestId request id
     * @param rate mToken/USD rate (decimals 18)
     * @param isSafe if true, the rate must be within `rateToleranceBps`
     * of the rate at request creation time
     */
    function _process(
        uint256 requestId,
        uint256 rate,
        bool isSafe
    ) private {
        FullRedemptionRequest storage request = _getRequest(requestId);

        _requireStatus(
            requestId,
            request.status,
            FullRedemptionStatus.Submitted
        );
        _validateUserAccess(request.wallet, false);
        require(rate > 0, IManageableVault.InvalidNewMTokenRate());

        if (isSafe) {
            uint256 tolerance = rateToleranceBps;

            require(
                _isWithinBounds(tolerance, rateToleranceBpsBounds),
                RateToleranceBpsOutOfBounds(tolerance)
            );
            _requireRateWithin(request.savedRate, rate, tolerance);
        }

        uint256 deadline = block.timestamp + _getClaimPeriod();

        uint256 reserved = _reserve(request, rate);

        request.processedRate = rate;
        request.deadline = deadline;
        request.status = FullRedemptionStatus.ReadyToClaim;

        emit RequestProcessed(requestId, rate, reserved, deadline, isSafe);
    }

    /**
     * @dev changes the rate of a processed request
     * @param requestId request id
     * @param newRate mToken/USD rate (decimals 18)
     * @param isSafe if true, the rate must be within `maxRateAdjustmentBps`
     * of `processedRate`. If false, the rate has no limit
     * and becomes the new `processedRate`
     */
    function _adjustRate(
        uint256 requestId,
        uint256 newRate,
        bool isSafe
    ) private {
        FullRedemptionRequest storage request = _getRequest(requestId);

        _requireStatus(
            requestId,
            request.status,
            FullRedemptionStatus.ReadyToClaim
        );
        require(newRate > 0, IManageableVault.InvalidNewMTokenRate());

        if (isSafe) {
            uint256 maxAdjustment = maxRateAdjustmentBps;

            require(
                _isWithinBounds(maxAdjustment, maxRateAdjustmentBpsBounds),
                MaxRateAdjustmentBpsOutOfBounds(maxAdjustment)
            );
            // the limit is measured from one fixed rate,
            // so many small changes cannot add up
            _requireRateWithin(request.processedRate, newRate, maxAdjustment);
        } else {
            // without this the next safe change could only
            // bring the rate back to the rate that was wrong
            request.processedRate = newRate;
        }

        uint256 reserved = _reserve(request, newRate);

        emit ExchangeRateAdjusted(requestId, newRate, reserved, isSafe);
    }

    /**
     * @dev sets the rate of a request and makes its reserved liquidity
     * equal to what the request needs at this rate. What it needs more
     * comes from free liquidity and decreases the allowance of the payment
     * token, what it needs less becomes free liquidity
     * @param request request
     * @param rate mToken/USD rate (decimals 18)
     * @return reserved new reserved amount (decimals 18)
     */
    function _reserve(FullRedemptionRequest storage request, uint256 rate)
        private
        returns (uint256 reserved)
    {
        address paymentToken = request.paymentToken;

        // after this check 1 payment token counts as 1 USD,
        // so the mToken/USD rate is the rate in payment tokens
        _requireStableToken(paymentToken);

        reserved = _calcReserved(request, rate);

        require(reserved > 0, IManageableVault.InvalidAmount());

        uint256 previous = request.reserved;

        if (reserved > previous) {
            uint256 required = reserved - previous;
            uint256 free = freeLiquidity(paymentToken);

            require(
                free >= required,
                InsufficientFreeLiquidity(paymentToken, free, required)
            );

            _requireAllowance(paymentToken, required, true);

            held[paymentToken] += required;
        } else {
            // what a lower rate frees does not come back to the allowance
            held[paymentToken] -= previous - reserved;
        }

        request.rate = rate;
        request.reserved = reserved;
    }

    /**
     * @dev calculates the liquidity that a request needs at a given rate
     * @param request request
     * @param rate mToken/USD rate (decimals 18)
     * @return amount of payment token (decimals 18), rounded down
     * to the decimals of the payment token
     */
    function _calcReserved(FullRedemptionRequest storage request, uint256 rate)
        private
        view
        returns (uint256)
    {
        uint256 amountMToken = request.remaining;

        // a deposit in mToken counts as mToken that the wallet gave in advance.
        // A claim burns it and pays for it at the request rate
        if (request.depositAsset == address(mToken)) {
            amountMToken += request.depositLeft;
        }

        // the token fee is never transferred. It only makes the amount smaller
        return
            _truncate(
                (amountMToken *
                    rate *
                    (ONE_HUNDRED_PERCENT - request.feePercent)) /
                    (10**18 * ONE_HUNDRED_PERCENT),
                _tokenDecimals(request.paymentToken)
            );
    }

    /**
     * @dev checks that `amount` is within the allowance of `token`.
     * As `_requireAndUpdateAllowance` in ManageableVault,
     * but it can also check with no decrease
     * @param token address of payment token
     * @param amount amount of payment token (decimals 18)
     * @param decrease if true, decreases the allowance by `amount`
     */
    function _requireAllowance(
        address token,
        uint256 amount,
        bool decrease
    ) private {
        uint256 prevAllowance = tokenAllowance[token];
        if (prevAllowance == type(uint256).max) return;

        require(
            prevAllowance >= amount,
            IManageableVault.AllowanceExceeded(prevAllowance, amount)
        );

        if (decrease) tokenAllowance[token] = prevAllowance - amount;
    }

    /**
     * @dev sets the bounds of a setting
     * @param bounds bounds to change
     * @param newBounds new bounds
     * @param isBps if true, `newBounds.max` cannot be greater than 100%
     */
    function _setBounds(
        Bounds storage bounds,
        Bounds calldata newBounds,
        bool isBps
    ) private {
        require(
            newBounds.min <= newBounds.max,
            InvalidBounds(newBounds.min, newBounds.max)
        );
        if (isBps) _validateBps(newBounds.max);

        bounds.min = newBounds.min;
        bounds.max = newBounds.max;
    }

    /**
     * @dev reads the settings that request creation uses and validates
     * that each of them is within its bounds, also for a wallet
     * that the setting does not apply to. Validates the minimum request size
     * @param wallet address that creates the request
     * @param requestValue value of the request in USD (decimals 18)
     * @return depositBps deposit as a share of the request value, 1% = 100
     * @return serviceFeeUsd service fee of the wallet in USD (decimals 18)
     */
    function _getCreationSettings(address wallet, uint256 requestValue)
        private
        view
        returns (uint256 depositBps, uint256 serviceFeeUsd)
    {
        depositBps = depositPercentageBps;
        serviceFeeUsd = serviceFeeAmount;
        uint256 minAmount = minRequestAmount;

        require(
            _isWithinBounds(depositBps, depositPercentageBpsBounds),
            DepositPercentageBpsOutOfBounds(depositBps)
        );
        require(
            _isWithinBounds(serviceFeeUsd, serviceFeeAmountBounds),
            ServiceFeeAmountOutOfBounds(serviceFeeUsd)
        );
        require(
            _isWithinBounds(minAmount, minRequestAmountBounds),
            MinRequestAmountOutOfBounds(minAmount)
        );

        require(
            isFreeFromMinAmount[wallet] || requestValue >= minAmount,
            IManageableVault.AmountLessThanMin(requestValue, minAmount)
        );

        if (serviceFeeWaived[wallet]) serviceFeeUsd = 0;
    }

    /**
     * @dev reads the claim period and validates that it is within its bounds
     * @return period claim period in seconds
     */
    function _getClaimPeriod() private view returns (uint256 period) {
        period = claimPeriod;

        require(
            _isWithinBounds(period, claimPeriodBounds),
            ClaimPeriodOutOfBounds(period)
        );
    }

    /**
     * @dev checks if a value is within the bounds of its setting
     * @param value value of the setting
     * @param bounds bounds of the setting
     * @return true if `value` is not less than the minimum
     * and not greater than the maximum
     */
    function _isWithinBounds(uint256 value, Bounds storage bounds)
        private
        view
        returns (bool)
    {
        return value >= bounds.min && value <= bounds.max;
    }

    /**
     * @dev validates that the address can receive service fees.
     * A service fee sent to the vault itself would become free liquidity
     * @param receiver address to validate
     */
    function _validateServiceFeeReceiver(address receiver) private view {
        require(
            receiver != address(0) && receiver != address(this),
            InvalidAddress(receiver)
        );
    }

    /**
     * @dev validates that a percent value is not greater than 100%.
     * As `_validateFee` in ManageableVault, with no check of a minimum
     * @param value percent value, 1% = 100
     */
    function _validateBps(uint256 value) private pure {
        require(
            value <= ONE_HUNDRED_PERCENT,
            IManageableVault.InvalidFee(value)
        );
    }

    /**
     * @dev claim logic
     * a claim reads nothing from the linked vault and no data feed,
     * so a change there after processing cannot stop a claim.
     * It does not check the deadline
     * @param requestId request id
     * @param amountMToken amount of mToken to claim (decimals 18)
     * @param minReceiveAmount minimum amount of payment token to receive (decimals 18)
     * @param recipient address that receives the payment token and the deposit share
     * @return amount of payment token that was paid in original decimals
     */
    function _claim(
        uint256 requestId,
        uint256 amountMToken,
        uint256 minReceiveAmount,
        address recipient
    ) private returns (uint256) {
        _validateUserAccess(msg.sender, true);

        if (recipient != msg.sender) {
            _validateRecipient(recipient);
        }

        FullRedemptionRequest storage request = _getRequest(requestId);

        require(
            request.wallet == msg.sender,
            NotRequestWallet(requestId, msg.sender)
        );
        _requireStatus(
            requestId,
            request.status,
            FullRedemptionStatus.ReadyToClaim
        );
        require(!request.paused, RequestIsPaused(requestId));

        address depositAsset = request.depositAsset;
        uint256 paymentDecimals = _tokenDecimals(request.paymentToken);
        uint256 depositDecimals = _tokenDecimals(depositAsset);
        uint256 payout;
        uint256 depositShare;
        uint256 serviceFee;
        bool isLastClaim;

        // prevents stack too deep error
        {
            uint256 remaining = request.remaining;

            require(
                amountMToken <= remaining,
                AmountExceedsRemaining(amountMToken, remaining)
            );

            // a claim of x mTokens takes the share x / remaining of what is left,
            // rounded down. The last claim has x == remaining and takes all
            payout = _truncate(
                (request.reserved * amountMToken) / remaining,
                paymentDecimals
            );
            depositShare = _truncate(
                (request.depositLeft * amountMToken) / remaining,
                depositDecimals
            );

            // a claim that pays nothing would only burn mTokens
            require(payout > 0, IManageableVault.InvalidAmount());
            require(
                payout >= minReceiveAmount,
                IManageableVault.SlippageExceeded(minReceiveAmount, payout)
            );

            request.remaining = remaining - amountMToken;
            request.reserved -= payout;
            request.depositLeft -= depositShare;
            held[request.paymentToken] -= payout;
            held[depositAsset] -= depositShare;

            isLastClaim = amountMToken == remaining;

            if (isLastClaim) {
                request.status = FullRedemptionStatus.Completed;
                serviceFee = _finalizeRequest(request);
            }
        }

        mToken.burn(msg.sender, amountMToken);

        if (depositAsset != address(mToken)) {
            _tokenTransferFromTo(
                depositAsset,
                address(this),
                recipient,
                depositShare,
                depositDecimals
            );
        } else if (depositShare > 0) {
            // the payment tokens for this share of the deposit
            // are a part of `payout`, because `reserved` includes them
            mToken.burn(address(this), depositShare);
        }

        _tokenTransferFromTo(
            request.paymentToken,
            address(this),
            recipient,
            payout,
            paymentDecimals
        );

        emit Claimed(
            requestId,
            msg.sender,
            recipient,
            amountMToken,
            payout,
            depositShare
        );

        if (isLastClaim) {
            emit RequestCompleted(requestId);
            _transferServiceFee(
                requestId,
                depositAsset,
                serviceFee,
                depositDecimals
            );
        }

        return payout.convertFromBase18(paymentDecimals);
    }

    /**
     * @dev cancel logic. Closes a request that is not processed
     * and sends its deposit and its service fee to `refundAddress`
     * @param requestId request id
     * @param refundAddress address that receives the deposit and the service fee
     */
    function _cancelRequest(uint256 requestId, address refundAddress) private {
        _validateRecipient(refundAddress);

        FullRedemptionRequest storage request = _getRequest(requestId);

        _requireStatus(
            requestId,
            request.status,
            FullRedemptionStatus.Submitted
        );

        address depositAsset = request.depositAsset;
        uint256 depositLeft = request.depositLeft;

        request.status = FullRedemptionStatus.Canceled;
        request.depositLeft = 0;
        held[depositAsset] -= depositLeft;

        uint256 serviceFee = _finalizeRequest(request);

        _tokenTransferFromTo(
            depositAsset,
            address(this),
            refundAddress,
            depositLeft + serviceFee,
            _tokenDecimals(depositAsset)
        );

        emit RequestCanceled(requestId, refundAddress, depositLeft, serviceFee);
    }

    /**
     * @dev the part that is the same in every final step. Takes the service fee
     * out of the request and out of `held`, and takes the request
     * out of the active requests of its wallet
     * @param request request
     * @return serviceFee service fee amount (decimals 18)
     */
    function _finalizeRequest(FullRedemptionRequest storage request)
        private
        returns (uint256 serviceFee)
    {
        serviceFee = request.serviceFee;
        request.serviceFee = 0;
        held[request.depositAsset] -= serviceFee;
        --activeRequests[request.wallet];
    }

    /**
     * @dev sends the service fee of a request to `serviceFeeReceiver`
     * @param requestId request id
     * @param depositAsset token of the service fee
     * @param serviceFee service fee amount (decimals 18)
     * @param depositDecimals decimals of `depositAsset`
     */
    function _transferServiceFee(
        uint256 requestId,
        address depositAsset,
        uint256 serviceFee,
        uint256 depositDecimals
    ) private {
        address receiver = serviceFeeReceiver;

        _tokenTransferFromTo(
            depositAsset,
            address(this),
            receiver,
            serviceFee,
            depositDecimals
        );

        emit ServiceFeeTransferred(requestId, receiver, serviceFee);
    }

    /**
     * @dev do safeTransfer or safeTransferFrom on a given token
     * and converts `amount` from base18
     * to amount with a correct precision.
     * Same as in ManageableVault
     * @param token address of token
     * @param from address. If its address(this) the safeTransfer will be used
     * instead of safeTransferFrom
     * @param to address
     * @param amount amount of `token` (decimals 18)
     * @param tokenDecimals token decimals
     */
    function _tokenTransferFromTo(
        address token,
        address from,
        address to,
        uint256 amount,
        uint256 tokenDecimals
    ) private {
        if (amount == 0) return;

        uint256 transferAmount = amount.convertFromBase18(tokenDecimals);
        uint256 truncatedAmount = transferAmount.convertToBase18(tokenDecimals);

        require(
            amount == truncatedAmount,
            IManageableVault.InvalidRounding(amount, truncatedAmount)
        );

        if (from == address(this)) {
            IERC20(token).safeTransfer(to, transferAmount);
        } else {
            IERC20(token).safeTransferFrom(from, to, transferAmount);
        }
    }

    /**
     * @dev validates that `user` passes the greenlist, the blacklist
     * and the sanctions list. Same as in ManageableVault
     * @param user user address
     * @param validatePaused if true, validates if function is not paused
     */
    function _validateUserAccess(address user, bool validatePaused)
        private
        view
        onlyGreenlisted(user)
        onlyNotBlacklisted(user)
        onlyNotSanctioned(user)
    {
        require(user != address(0), InvalidAddress(user));
        if (!validatePaused) return;
        PauseGuardsLibrary.requireNotPaused(accessControl, msg.sig);
    }

    /**
     * @dev validates that `recipient` passes the blacklist
     * and the sanctions list. It needs no greenlist role
     * @param recipient address that receives the payout of a claim
     * or the refund of a cancel
     */
    function _validateRecipient(address recipient)
        private
        view
        onlyNotBlacklisted(recipient)
        onlyNotSanctioned(recipient)
    {
        require(recipient != address(0), InvalidAddress(recipient));
    }

    /**
     * @dev returns the request and validates that it exists
     * @param requestId request id
     * @return request request
     */
    function _getRequest(uint256 requestId)
        private
        view
        returns (FullRedemptionRequest storage request)
    {
        request = _requests[requestId];

        require(
            request.wallet != address(0),
            IManageableVault.RequestNotExists(requestId)
        );
    }

    /**
     * @dev pause manager of the access control
     * @return pause manager
     */
    function _pauseManager() private view returns (IMidasPauseManager) {
        return IMidasPauseManager(accessControl.pauseManager());
    }

    /**
     * @dev validates that the request has the expected status
     * @param requestId request id
     * @param status actual request status
     * @param expected expected request status
     */
    function _requireStatus(
        uint256 requestId,
        FullRedemptionStatus status,
        FullRedemptionStatus expected
    ) private pure {
        require(status == expected, UnexpectedRequestStatus(requestId, status));
    }

    /**
     * @dev validates that `rate` differs from `referenceRate`
     * by `toleranceBps` at most. Same as `_requireVariationTolerance`
     * in ManageableVault
     * @param referenceRate rate to compare with
     * @param rate rate to validate
     * @param toleranceBps largest allowed difference, 1% = 100
     */
    function _requireRateWithin(
        uint256 referenceRate,
        uint256 rate,
        uint256 toleranceBps
    ) private pure {
        uint256 difference = rate >= referenceRate
            ? rate - referenceRate
            : referenceRate - rate;

        uint256 differenceBps = (difference * ONE_HUNDRED_PERCENT) /
            referenceRate;

        require(
            differenceBps <= toleranceBps,
            IManageableVault.PriceVariationExceeded(differenceBps, toleranceBps)
        );
    }

    /**
     * @dev validates that `token` is a stable payment token of the linked vault
     * and that its data feed is healthy. The data feed reverts when
     * the price is out of its expected range
     * @param token address of token
     * @return fee token fee percent, 1% = 100
     */
    function _requireStableToken(address token)
        private
        view
        returns (uint256 fee)
    {
        address dataFeed;
        bool stable;

        (dataFeed, fee, , stable) = redemptionVault.tokensConfig(token);

        // the linked vault deletes the config of a removed payment token
        require(
            dataFeed != address(0),
            IManageableVault.UnknownPaymentToken(token)
        );
        require(stable, PaymentTokenNotStable(token));

        IDataFeed(dataFeed).getDataInBase18();
    }

    /**
     * @dev gets and validates the mToken/USD rate of the linked vault
     * @return rate mToken/USD rate (decimals 18)
     */
    function _getMTokenRate() private view returns (uint256 rate) {
        rate = redemptionVault.mTokenDataFeed().getDataInBase18();

        require(rate > 0, IManageableVault.InvalidTokenRate(rate));
    }

    /**
     * @dev retrieves decimals of a given `token`
     * @param token address of token
     * @return decimals decimals value of a given `token`
     */
    function _tokenDecimals(address token) private view returns (uint8) {
        return IERC20Metadata(token).decimals();
    }

    /**
     * @dev rounds `value` down to `decimals` precision
     * @param value value (decimals 18)
     * @param decimals decimals
     * @return rounded value (decimals 18)
     */
    function _truncate(uint256 value, uint256 decimals)
        private
        pure
        returns (uint256)
    {
        return value.convertFromBase18(decimals).convertToBase18(decimals);
    }
}
