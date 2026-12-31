// SPDX-License-Identifier: BUSL-1.1
pragma solidity 0.8.34;

import "./ERC20Mock.sol";
import "./OndoFeesMock.sol";
import "../interfaces/usdy/IUSDYManager.sol";

contract OndoInstantManagerMock is IUSDYManager, IOndoOracle, IOndoIDRegistry {
    address public immutable rwaToken;
    address public immutable usdc;
    IOndoFees public immutable ondoSubscriptionFees;
    IOndoFees public immutable ondoRedemptionFees;
    uint256 public minimumDepositUSD = 1e18;
    uint256 public minimumRedemptionUSD = 1e18;

    uint256 private _globalLimit = type(uint256).max;
    uint256 private _routerCash = type(uint256).max;
    mapping(address => uint256) private _prices;
    mapping(address => bytes32) private _ids;

    int256 private _credit;
    int256 private _report;
    uint256 private _unspent;

    error UserNotRegistered();
    error DepositAmountTooSmall();
    error RwaReceiveAmountTooSmall();
    error RedemptionAmountTooSmall();
    error RateLimitExceeded();
    error ReceiveAmountTooSmall();
    error InsufficientWithdrawTokens();

    event Subscription(
        address indexed caller,
        uint256 input,
        uint256 minimum,
        uint256 allowance
    );
    event Redemption(
        address indexed caller,
        uint256 input,
        uint256 minimum,
        uint256 allowance
    );

    constructor(address usdy_, address usdc_) {
        rwaToken = usdy_;
        usdc = usdc_;
        _prices[usdc_] = 1e18;
        ondoSubscriptionFees = new OndoFeesMock();
        ondoRedemptionFees = new OndoFeesMock();
    }

    function ondoOracle() external view returns (IOndoOracle) {
        return this;
    }

    function ondoIDRegistry() external view returns (IOndoIDRegistry) {
        return this;
    }

    function setPrice(address token, uint256 price) external {
        _prices[token] = price;
    }

    function getAssetPrice(address token) external view returns (uint256) {
        return _prices[token];
    }

    function setUserID(address user, bytes32 id) external {
        _ids[user] = id;
    }

    function getRegisteredID(address, address user)
        external
        view
        returns (bytes32)
    {
        return _ids[user];
    }

    function setMinimums(uint256 deposit, uint256 redemption) external {
        minimumDepositUSD = deposit;
        minimumRedemptionUSD = redemption;
    }

    function setGlobalLimit(uint256 available) external {
        _globalLimit = available;
    }

    function setRouterCash(uint256 amount) external {
        _routerCash = amount;
    }

    // Simulate faults independently in the balance, return value and allowance.
    function setSettlement(
        int256 credit,
        int256 report,
        uint256 unspent
    ) external {
        _credit = credit;
        _report = report;
        _unspent = unspent;
    }

    function subscribe(
        address token,
        uint256 amount,
        uint256 minimum
    ) external returns (uint256) {
        require(_ids[msg.sender] != 0, UserNotRegistered());
        require(token == usdc, "OndoMock: unsupported token");
        IERC20 cash = IERC20(token);
        emit Subscription(
            msg.sender,
            amount,
            minimum,
            cash.allowance(msg.sender, address(this))
        );
        require(
            cash.transferFrom(msg.sender, address(this), amount - _unspent),
            "OndoMock: USDC transfer failed"
        );
        uint256 usd = (_prices[token] * amount) / 1e6;
        require(usd >= minimumDepositUSD, DepositAmountTooSmall());
        uint256 out = (usd * 1e18) / _prices[rwaToken];
        require(out >= minimum, RwaReceiveAmountTooSmall());
        ERC20Mock(rwaToken).mint(msg.sender, uint256(int256(out) + _credit));
        return uint256(int256(out) + _report);
    }

    function redeem(
        uint256 amount,
        address token,
        uint256 minimum
    ) external returns (uint256) {
        require(_ids[msg.sender] != 0, UserNotRegistered());
        require(token == usdc, "OndoMock: unsupported token");
        ERC20Mock reserve = ERC20Mock(rwaToken);
        emit Redemption(
            msg.sender,
            amount,
            minimum,
            reserve.allowance(msg.sender, address(this))
        );
        require(
            reserve.transferFrom(msg.sender, address(this), amount - _unspent),
            "OndoMock: USDY transfer failed"
        );
        reserve.burn(address(this), amount - _unspent);

        uint256 usd = (_prices[rwaToken] * amount) / 1e18;
        require(usd >= minimumRedemptionUSD, RedemptionAmountTooSmall());
        require(usd <= _globalLimit, RateLimitExceeded());
        uint256 out = (usd * 1e6) / _prices[token];
        require(out >= minimum, ReceiveAmountTooSmall());
        require(out <= _routerCash, InsufficientWithdrawTokens());
        _globalLimit -= usd;
        _routerCash -= out;
        require(
            IERC20(token).transfer(msg.sender, uint256(int256(out) + _credit)),
            "OndoMock: USDC payout failed"
        );
        return uint256(int256(out) + _report);
    }
}
