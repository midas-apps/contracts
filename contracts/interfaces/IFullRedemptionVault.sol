// SPDX-License-Identifier: MIT
pragma solidity 0.8.34;

/**
 * @notice Status of a full redemption request
 * @dev `Completed`, `Reallocated` and `Canceled` are final
 */
enum FullRedemptionStatus {
    Submitted,
    ReadyToClaim,
    PartiallyClaimed,
    Completed,
    Reallocated,
    Canceled
}

/**
 * @notice Full redemption request struct
 * @dev all amounts and rates have 18 decimals
 */
struct FullRedemptionRequest {
    /// @notice address that created the request. Only it can claim
    address wallet;
    /// @notice token the wallet receives
    address paymentToken;
    /// @notice token of the deposit and of the service fee, the mToken or a stable payment token
    address depositAsset;
    /// @notice request status
    FullRedemptionStatus status;
    /// @notice true while an admin has paused the request. A paused request cannot be claimed
    bool paused;
    /// @notice amount of mToken the wallet wants to redeem
    uint256 requested;
    /// @notice amount of mToken that is not claimed yet
    uint256 remaining;
    /// @notice deposit still held for the request, in `depositAsset`
    uint256 depositLeft;
    /// @notice service fee held for the request, in `depositAsset`
    uint256 serviceFee;
    /// @notice payment token fee percent that was fixed at request creation time, 1% = 100
    uint256 feePercent;
    /// @notice mToken/USD rate at request creation time
    uint256 savedRate;
    /// @notice rate that the limit of `safeAdjustRate` is measured from, set at processing and by `adjustRate`
    uint256 processedRate;
    /// @notice request rate used now, the amount of `paymentToken` for one mToken before the fee
    uint256 rate;
    /// @notice amount of `paymentToken` reserved for the request and not paid yet
    uint256 reserved;
    /// @notice timestamp after which the request can be reallocated. An admin can move it to a later time
    uint256 deadline;
}

/**
 * @notice Bounds of a number setting
 * @dev the setter of a setting accepts a value outside its bounds,
 * but the functions that use the value fail
 */
struct Bounds {
    /// @notice smallest allowed value
    uint256 min;
    /// @notice largest allowed value
    uint256 max;
}

/**
 * @notice Full redemption vault init params
 */
struct FullRedemptionVaultInitParams {
    /// @notice address of the access control contract
    address ac;
    /// @notice address of the sanctions list contract
    address sanctionsList;
    /// @notice address of the linked redemption vault
    address redemptionVault;
    /// @notice address that receives service fees
    address serviceFeeReceiver;
    /// @notice deposit as a share of the request value, 1% = 100
    uint256 depositPercentageBps;
    /// @notice service fee in USD (decimals 18)
    uint256 serviceFeeAmount;
    /// @notice time in seconds from processing to the deadline
    uint256 claimPeriod;
    /// @notice largest difference between a safe processing rate and the rate at creation time, 1% = 100
    uint256 rateToleranceBps;
    /// @notice largest difference between a rate of `safeAdjustRate` and `processedRate` of the request, 1% = 100
    uint256 maxRateAdjustmentBps;
    /// @notice smallest value of a request in USD (decimals 18)
    uint256 minRequestAmount;
    /// @notice if true, a wallet can have only one active request
    bool enforceRequestUnicity;
    /// @notice bounds of `depositPercentageBps`
    Bounds depositPercentageBpsBounds;
    /// @notice bounds of `serviceFeeAmount`
    Bounds serviceFeeAmountBounds;
    /// @notice bounds of `minRequestAmount`
    Bounds minRequestAmountBounds;
    /// @notice bounds of `claimPeriod`
    Bounds claimPeriodBounds;
    /// @notice bounds of `rateToleranceBps`
    Bounds rateToleranceBpsBounds;
    /// @notice bounds of `maxRateAdjustmentBps`
    Bounds maxRateAdjustmentBpsBounds;
}

/**
 * @title IFullRedemptionVault
 * @author RedDuck Software
 */
interface IFullRedemptionVault {
    /**
     * @param requestId request id
     * @param wallet function caller (msg.sender)
     * @param paymentToken address of the payment token
     * @param depositAsset address of the deposit asset
     * @param amountMToken amount of mToken to redeem
     * @param depositAmount deposit amount in `depositAsset` (decimals 18)
     * @param serviceFee service fee amount in `depositAsset` (decimals 18)
     * @param feePercent payment token fee percent of the request
     * @param mTokenRate mToken/USD rate at creation time
     */
    event RequestCreated(
        uint256 indexed requestId,
        address indexed wallet,
        address indexed paymentToken,
        address depositAsset,
        uint256 amountMToken,
        uint256 depositAmount,
        uint256 serviceFee,
        uint256 feePercent,
        uint256 mTokenRate
    );

    /**
     * @param requestId request id
     * @param rate request rate
     * @param reserved amount of payment token reserved for the request (decimals 18)
     * @param deadline timestamp after which the request can be reallocated
     * @param isSafe true for the safe process functions. False for `processAtCustomRate`
     */
    event RequestProcessed(
        uint256 indexed requestId,
        uint256 rate,
        uint256 reserved,
        uint256 deadline,
        bool isSafe
    );

    /**
     * @param requestId request id
     * @param rate new request rate
     * @param reserved new amount of payment token reserved for the request (decimals 18)
     * @param isSafe true for `safeAdjustRate`. False for `adjustRate`,
     * then `rate` is also the new `processedRate` of the request
     */
    event ExchangeRateAdjusted(
        uint256 indexed requestId,
        uint256 rate,
        uint256 reserved,
        bool isSafe
    );

    /**
     * @param requestId request id
     * @param wallet function caller (msg.sender)
     * @param recipient address that received the payment token
     * @param amountMToken amount of mToken that was burned from `wallet`
     * @param amountTokenOut amount of payment token that was paid (decimals 18)
     */
    event Claimed(
        uint256 indexed requestId,
        address indexed wallet,
        address indexed recipient,
        uint256 amountMToken,
        uint256 amountTokenOut
    );

    /**
     * @notice the share of the deposit that left the request in a claim.
     * A deposit in a stable token was sent to the recipient.
     * A deposit in mToken was burned, and its payment tokens are a part of
     * `amountTokenOut` of the `Claimed` event
     * @param requestId request id
     * @param amount amount of deposit asset (decimals 18)
     */
    event DepositReturned(uint256 indexed requestId, uint256 amount);

    /**
     * @param requestId request id
     */
    event RequestCompleted(uint256 indexed requestId);

    /**
     * @param requestId request id
     * @param receiver address that received the service fee
     * @param amount amount of deposit asset that was sent (decimals 18)
     */
    event ServiceFeeTransferred(
        uint256 indexed requestId,
        address indexed receiver,
        uint256 amount
    );

    /**
     * @param requestId request id
     * @param receiver address that received the unused liquidity
     * @param amount amount of payment token that was sent (decimals 18)
     */
    event RequestReallocated(
        uint256 indexed requestId,
        address indexed receiver,
        uint256 amount
    );

    /**
     * @param requestId request id
     * @param receiver address that received the seized deposit
     * @param amount amount of deposit asset that was sent (decimals 18)
     */
    event DepositSeized(
        uint256 indexed requestId,
        address indexed receiver,
        uint256 amount
    );

    /**
     * @param requestId request id
     * @param refundAddress address that received the deposit and the service fee
     * @param depositAmount amount of deposit asset that was returned (decimals 18)
     * @param serviceFee service fee amount in deposit asset that was returned (decimals 18)
     */
    event RequestCanceled(
        uint256 indexed requestId,
        address indexed refundAddress,
        uint256 depositAmount,
        uint256 serviceFee
    );

    /**
     * @param requestId request id
     */
    event RequestPaused(uint256 indexed requestId);

    /**
     * @param requestId request id
     */
    event RequestUnpaused(uint256 indexed requestId);

    /**
     * @param requestId request id
     * @param deadline new deadline of the request
     */
    event DeadlineExtended(uint256 indexed requestId, uint256 deadline);

    /**
     * @param token token that was withdrawn
     * @param withdrawTo address to which tokens were withdrawn
     * @param amount `token` transfer amount
     */
    event WithdrawToken(
        address indexed token,
        address indexed withdrawTo,
        uint256 amount
    );

    /**
     * @param newValue new deposit as a share of the request value, 1% = 100
     */
    event SetDepositPercentageBps(uint256 newValue);

    /**
     * @param newValue new service fee in USD (decimals 18)
     */
    event SetServiceFeeAmount(uint256 newValue);

    /**
     * @param newValue new smallest value of a request in USD (decimals 18)
     */
    event SetMinRequestAmount(uint256 newValue);

    /**
     * @param newValue new time in seconds from processing to the deadline
     */
    event SetClaimPeriod(uint256 newValue);

    /**
     * @param newValue new tolerance of the safe processing functions, 1% = 100
     */
    event SetRateToleranceBps(uint256 newValue);

    /**
     * @param newValue new largest rate adjustment, 1% = 100
     */
    event SetMaxRateAdjustmentBps(uint256 newValue);

    /**
     * @param min new smallest allowed `depositPercentageBps`
     * @param max new largest allowed `depositPercentageBps`
     */
    event SetDepositPercentageBpsBounds(uint256 min, uint256 max);

    /**
     * @param min new smallest allowed `serviceFeeAmount`
     * @param max new largest allowed `serviceFeeAmount`
     */
    event SetServiceFeeAmountBounds(uint256 min, uint256 max);

    /**
     * @param min new smallest allowed `minRequestAmount`
     * @param max new largest allowed `minRequestAmount`
     */
    event SetMinRequestAmountBounds(uint256 min, uint256 max);

    /**
     * @param min new smallest allowed `claimPeriod`
     * @param max new largest allowed `claimPeriod`
     */
    event SetClaimPeriodBounds(uint256 min, uint256 max);

    /**
     * @param min new smallest allowed `rateToleranceBps`
     * @param max new largest allowed `rateToleranceBps`
     */
    event SetRateToleranceBpsBounds(uint256 min, uint256 max);

    /**
     * @param min new smallest allowed `maxRateAdjustmentBps`
     * @param max new largest allowed `maxRateAdjustmentBps`
     */
    event SetMaxRateAdjustmentBpsBounds(uint256 min, uint256 max);

    /**
     * @param receiver new address that receives service fees
     */
    event SetServiceFeeReceiver(address indexed receiver);

    /**
     * @param token address of the payment token
     * @param allowance new allowance of the token (decimals 18)
     */
    event ChangeTokenAllowance(address indexed token, uint256 allowance);

    /**
     * @param user address of the user
     * @param enable is the user free from the minimum request size
     */
    event FreeFromMinAmount(address indexed user, bool enable);

    /**
     * @param account address of the account
     * @param enable is the service fee waived for the account
     */
    event SetServiceFeeWaived(address indexed account, bool enable);

    /**
     * @param enforce can a wallet have only one active request
     */
    event SetEnforceRequestUnicity(bool enforce);

    /**
     * @notice error when the minimum of the bounds is greater than the maximum
     * @param min smallest allowed value
     * @param max largest allowed value
     */
    error InvalidBounds(uint256 min, uint256 max);

    /**
     * @notice error when the deposit percentage is outside its bounds
     * @param depositPercentageBps actual deposit percentage
     */
    error DepositPercentageBpsOutOfBounds(uint256 depositPercentageBps);

    /**
     * @notice error when the service fee is outside its bounds
     * @param serviceFeeAmount actual service fee
     */
    error ServiceFeeAmountOutOfBounds(uint256 serviceFeeAmount);

    /**
     * @notice error when the minimum request size is outside its bounds
     * @param minRequestAmount actual minimum request size
     */
    error MinRequestAmountOutOfBounds(uint256 minRequestAmount);

    /**
     * @notice error when the claim period is outside its bounds
     * @param claimPeriod actual claim period
     */
    error ClaimPeriodOutOfBounds(uint256 claimPeriod);

    /**
     * @notice error when the rate tolerance is outside its bounds
     * @param rateToleranceBps actual rate tolerance
     */
    error RateToleranceBpsOutOfBounds(uint256 rateToleranceBps);

    /**
     * @notice error when the largest rate adjustment is outside its bounds
     * @param maxRateAdjustmentBps actual largest rate adjustment
     */
    error MaxRateAdjustmentBpsOutOfBounds(uint256 maxRateAdjustmentBps);

    /**
     * @notice error when the wallet already has a request that is not final
     * @param wallet wallet address
     */
    error ActiveRequestExists(address wallet);

    /**
     * @notice error when the token is not a stable payment token of the linked vault
     * @param token token address
     */
    error PaymentTokenNotStable(address token);

    /**
     * @notice error when the deposit and the service fee are greater than the maximum the wallet gave
     * @param maxPayAmount maximum amount the wallet agreed to pay
     * @param payAmount deposit plus service fee
     */
    error MaxPayAmountExceeded(uint256 maxPayAmount, uint256 payAmount);

    /**
     * @notice error when the request status does not allow the operation
     * @param requestId request id
     * @param status actual request status
     */
    error InvalidRequestStatus(uint256 requestId, FullRedemptionStatus status);

    /**
     * @notice error when the caller is not the wallet of the request
     * @param requestId request id
     * @param caller function caller
     */
    error NotRequestWallet(uint256 requestId, address caller);

    /**
     * @notice error when the claim is greater than the remaining amount of the request
     * @param amount amount of mToken to claim
     * @param remaining amount of mToken that is not claimed yet
     */
    error AmountExceedsRemaining(uint256 amount, uint256 remaining);

    /**
     * @notice error when the vault does not have enough free liquidity
     * @param token token address
     * @param freeLiquidity free liquidity of the token (decimals 18)
     * @param required required amount (decimals 18)
     */
    error InsufficientFreeLiquidity(
        address token,
        uint256 freeLiquidity,
        uint256 required
    );

    /**
     * @notice error when the deadline of the request has not passed
     * @param requestId request id
     * @param deadline deadline of the request
     */
    error DeadlineNotPassed(uint256 requestId, uint256 deadline);

    /**
     * @notice error when the new deadline is not later than the deadline of the request,
     * or is later than the block time plus the claim period
     * @param requestId request id
     * @param newDeadline new deadline
     */
    error InvalidDeadline(uint256 requestId, uint256 newDeadline);

    /**
     * @notice error when the request is paused
     * @param requestId request id
     */
    error RequestIsPaused(uint256 requestId);

    /**
     * @notice error when the request is not paused
     * @param requestId request id
     */
    error RequestNotPaused(uint256 requestId);

    /**
     * @notice creates a full redemption request.
     * Transfers the deposit and the service fee from the msg.sender to the vault.
     * The value of the request must not be less than the minimum request size,
     * and the liquidity that the request needs must be within the allowance
     * of the payment token
     * @param paymentToken stable payment token of the linked vault to receive
     * @param depositAsset token to pay the deposit and the service fee in,
     * the mToken or a stable payment token of the linked vault
     * @param amountMToken amount of mToken to redeem (decimals 18)
     * @param maxPayAmount maximum of deposit plus service fee to pay,
     * in `depositAsset` (decimals 18)
     * @return requestId request id
     */
    function createRequest(
        address paymentToken,
        address depositAsset,
        uint256 amountMToken,
        uint256 maxPayAmount
    ) external returns (uint256 requestId);

    /**
     * @notice processes requests at the mToken rate of their creation time.
     * Sets the request rate and reserves free liquidity for each request.
     * Reverts if one of the requests cannot be processed.
     * can be called only from permissioned actor.
     * @param requestIds request ids
     */
    function safeProcessAtSavedRateBulk(uint256[] calldata requestIds) external;

    /**
     * @notice processes requests at the current mToken rate of the data feed.
     * The rate must be within the tolerance of the rate at creation time.
     * Reverts if one of the requests cannot be processed.
     * can be called only from permissioned actor.
     * @param requestIds request ids
     */
    function safeProcessAtCurrentRateBulk(uint256[] calldata requestIds)
        external;

    /**
     * @notice processes requests at the given rates.
     * Each rate must be within the tolerance of the rate at creation time.
     * Reverts if one of the requests cannot be processed.
     * can be called only from permissioned actor.
     * @param requestIds request ids
     * @param rates mToken/USD rates, one for each request (decimals 18)
     */
    function safeProcessAtCustomRateBulk(
        uint256[] calldata requestIds,
        uint256[] calldata rates
    ) external;

    /**
     * @notice sets the request rate and reserves free liquidity for the request.
     * Does not check the rate against the rate at creation time.
     * can be called only from permissioned actor.
     * @param requestId request id
     * @param rate mToken/USD rate (decimals 18)
     */
    function processAtCustomRate(uint256 requestId, uint256 rate) external;

    /**
     * @notice changes the rate of a processed request for the amount
     * that is not claimed yet. The new rate must be within
     * `maxRateAdjustmentBps` of `processedRate` of the request.
     * Reserves more free liquidity for a higher rate, within the allowance
     * of the payment token, and frees liquidity for a lower rate.
     * can be called only from permissioned actor.
     * @param requestId request id
     * @param newRate mToken/USD rate (decimals 18)
     */
    function safeAdjustRate(uint256 requestId, uint256 newRate) external;

    /**
     * @notice changes the rate of a processed request for the amount
     * that is not claimed yet, with no limit of the change. It is for a rate
     * that `safeAdjustRate` cannot correct. The new rate becomes
     * `processedRate` of the request. Reserves more free liquidity
     * for a higher rate, within the allowance of the payment token,
     * and frees liquidity for a lower rate.
     * can be called only from permissioned actor, through the timelock.
     * @param requestId request id
     * @param newRate mToken/USD rate (decimals 18)
     */
    function adjustRate(uint256 requestId, uint256 newRate) external;

    /**
     * @notice burns mToken from the msg.sender and pays the same share
     * of the reserved liquidity and of the deposit of the request.
     * Can be called only by the wallet of the request
     * @param requestId request id
     * @param amountMToken amount of mToken to claim (decimals 18)
     * @param minReceiveAmount minimum amount of payment token to receive (decimals 18)
     * @return amount of payment token that was paid in original decimals
     */
    function claim(
        uint256 requestId,
        uint256 amountMToken,
        uint256 minReceiveAmount
    ) external returns (uint256);

    /**
     * @notice does the same as claim, but pays to a custom recipient.
     * The recipient must pass the blacklist and the sanctions list.
     * It does not need to be on the greenlist
     * @param requestId request id
     * @param amountMToken amount of mToken to claim (decimals 18)
     * @param minReceiveAmount minimum amount of payment token to receive (decimals 18)
     * @param recipient address that receives the payment token and the deposit share
     * @return amount of payment token that was paid in original decimals
     */
    function claim(
        uint256 requestId,
        uint256 amountMToken,
        uint256 minReceiveAmount,
        address recipient
    ) external returns (uint256);

    /**
     * @notice closes a processed request after its deadline, also if the request
     * is paused. Sends the unused liquidity and the remaining
     * deposit to the tokens receiver of the linked vault and the service fee
     * to the service fee receiver.
     * can be called only from permissioned actor.
     * @param requestId request id
     */
    function reallocate(uint256 requestId) external;

    /**
     * @notice closes a request that is not processed. Sends the deposit
     * and the service fee to the wallet of the request.
     * can be called only from permissioned actor.
     * @param requestId request id
     */
    function cancelRequest(uint256 requestId) external;

    /**
     * @notice does the same as cancelRequest, but sends the deposit
     * and the service fee to a custom address. It is for a request
     * whose wallet must not or cannot receive them.
     * The address must pass the blacklist and the sanctions list.
     * can be called only from permissioned actor, through the timelock.
     * @param requestId request id
     * @param refundAddress address that receives the deposit and the service fee
     */
    function cancelRequest(uint256 requestId, address refundAddress) external;

    /**
     * @notice pauses a processed request. A paused request cannot be claimed.
     * A pause does not move the deadline of the request.
     * can be called only from permissioned actor.
     * The timelock delay is the pause delay of the pause manager
     * @param requestId request id
     */
    function pauseRequest(uint256 requestId) external;

    /**
     * @notice unpauses a request.
     * can be called only from permissioned actor.
     * The timelock delay is the unpause delay of the pause manager
     * @param requestId request id
     */
    function unpauseRequest(uint256 requestId) external;

    /**
     * @notice moves the deadline of a processed request to a later time.
     * can be called only from permissioned actor.
     * @param requestId request id
     * @param newDeadline new deadline, later than the deadline of the request
     * and not later than the block time plus the claim period
     */
    function extendDeadline(uint256 requestId, uint256 newDeadline) external;

    /**
     * @notice sends free liquidity to the tokens receiver of the linked vault.
     * can be called only from permissioned actor.
     * @param token token address
     * @param amount token amount, in the decimals of the token
     */
    function withdrawToken(address token, uint256 amount) external;

    /**
     * @notice sets the deposit as a share of the request value.
     * Accepts a value outside its bounds, then no request can be created.
     * can be called only from permissioned actor.
     * @param newDepositPercentageBps new deposit percentage, 1% = 100
     */
    function setDepositPercentageBps(uint256 newDepositPercentageBps) external;

    /**
     * @notice sets the service fee.
     * Accepts a value outside its bounds, then no request can be created.
     * can be called only from permissioned actor.
     * @param newServiceFeeAmount new service fee in USD (decimals 18)
     */
    function setServiceFeeAmount(uint256 newServiceFeeAmount) external;

    /**
     * @notice sets the smallest value of a request.
     * Accepts a value outside its bounds, then no request can be created.
     * can be called only from permissioned actor.
     * @param newMinRequestAmount new smallest request value in USD (decimals 18)
     */
    function setMinRequestAmount(uint256 newMinRequestAmount) external;

    /**
     * @notice sets the time from processing to the deadline of a request.
     * Does not change the deadline of a request that is already processed.
     * Accepts a value outside its bounds, then no request can be processed
     * and no deadline can be extended.
     * can be called only from permissioned actor.
     * @param newClaimPeriod new claim period in seconds
     */
    function setClaimPeriod(uint256 newClaimPeriod) external;

    /**
     * @notice sets the tolerance of the safe processing functions.
     * Accepts a value outside its bounds, then the safe processing functions fail.
     * can be called only from permissioned actor.
     * @param newRateToleranceBps new rate tolerance, 1% = 100
     */
    function setRateToleranceBps(uint256 newRateToleranceBps) external;

    /**
     * @notice sets the largest adjustment of the rate of a processed request
     * in `safeAdjustRate`. Accepts a value outside its bounds,
     * then `safeAdjustRate` fails.
     * can be called only from permissioned actor.
     * @param newMaxRateAdjustmentBps new largest rate adjustment, 1% = 100
     */
    function setMaxRateAdjustmentBps(uint256 newMaxRateAdjustmentBps) external;

    /**
     * @notice sets the bounds of `depositPercentageBps`.
     * can be called only from permissioned actor, through the timelock.
     * @param min smallest allowed value
     * @param max largest allowed value
     */
    function setDepositPercentageBpsBounds(uint256 min, uint256 max) external;

    /**
     * @notice sets the bounds of `serviceFeeAmount`.
     * can be called only from permissioned actor, through the timelock.
     * @param min smallest allowed value
     * @param max largest allowed value
     */
    function setServiceFeeAmountBounds(uint256 min, uint256 max) external;

    /**
     * @notice sets the bounds of `minRequestAmount`.
     * can be called only from permissioned actor, through the timelock.
     * @param min smallest allowed value
     * @param max largest allowed value
     */
    function setMinRequestAmountBounds(uint256 min, uint256 max) external;

    /**
     * @notice sets the bounds of `claimPeriod`.
     * can be called only from permissioned actor, through the timelock.
     * @param min smallest allowed value
     * @param max largest allowed value
     */
    function setClaimPeriodBounds(uint256 min, uint256 max) external;

    /**
     * @notice sets the bounds of `rateToleranceBps`.
     * can be called only from permissioned actor, through the timelock.
     * @param min smallest allowed value
     * @param max largest allowed value
     */
    function setRateToleranceBpsBounds(uint256 min, uint256 max) external;

    /**
     * @notice sets the bounds of `maxRateAdjustmentBps`.
     * can be called only from permissioned actor, through the timelock.
     * @param min smallest allowed value
     * @param max largest allowed value
     */
    function setMaxRateAdjustmentBpsBounds(uint256 min, uint256 max) external;

    /**
     * @notice sets the address that receives service fees.
     * can be called only from permissioned actor, through the timelock.
     * @param receiver new receiver. Not the zero address and not the vault
     */
    function setServiceFeeReceiver(address receiver) external;

    /**
     * @notice sets the amount of a payment token that the vault can reserve
     * for requests. Processing a request and a higher rate decrease it.
     * Zero means that the vault does not accept the token,
     * `type(uint256).max` means no limit.
     * can be called only from permissioned actor.
     * @param token address of the payment token
     * @param allowance new allowance (decimals 18)
     */
    function changeTokenAllowance(address token, uint256 allowance) external;

    /**
     * @notice frees a user from the minimum request size, or ends it.
     * can be called only from permissioned actor.
     * @param user address of the user
     * @param enable is the user free from the minimum
     */
    function freeFromMinAmount(address user, bool enable) external;

    /**
     * @notice waives the service fee for an account, or ends the waiver.
     * The waiver is read when a request is created. It does not change
     * the payment token fee.
     * can be called only from permissioned actor.
     * @param account address of the account
     * @param enable is the service fee waived
     */
    function setServiceFeeWaived(address account, bool enable) external;

    /**
     * @notice sets if a wallet can have only one active request.
     * can be called only from permissioned actor.
     * @param enforce if true, request creation fails for a wallet
     * that has a request that is not final
     */
    function setEnforceRequestUnicity(bool enforce) external;

    /**
     * @notice request data
     * @dev a request that does not exist has zero `wallet`
     * @param requestId request id
     * @return request data
     */
    function getRequest(uint256 requestId)
        external
        view
        returns (FullRedemptionRequest memory);

    /**
     * @notice amount of token in the vault that does not belong to a request
     * @param token token address
     * @return free liquidity of the token (decimals 18)
     */
    function freeLiquidity(address token) external view returns (uint256);
}
