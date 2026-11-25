import { loadFixture } from '@nomicfoundation/hardhat-network-helpers';
import { increase } from '@nomicfoundation/hardhat-network-helpers/dist/src/helpers/time';
import { days } from '@nomicfoundation/hardhat-network-helpers/dist/src/helpers/time/duration';
import { SignerWithAddress } from '@nomiclabs/hardhat-ethers/signers';
import { expect } from 'chai';
import { BigNumber, BigNumberish, constants } from 'ethers';
import { formatUnits, Interface, parseUnits } from 'ethers/lib/utils';

import { encodeFnSelector } from '../../helpers/utils';
import { FullRedemptionVaultTest__factory } from '../../typechain-types';
import { acErrors, blackList, setupPermissionRole } from '../common/ac.helpers';
import {
  approveBase18,
  mintToken,
  pauseGlobalTest,
  pauseVault,
  pauseVaultFn,
} from '../common/common.helpers';
import { setRoundData } from '../common/data-feed.helpers';
import { mTokenPermissionedMinBalanceFixture } from '../common/fixtures';
import {
  FRV_BOUNDED_SETTINGS,
  FRV_TEST_SETTINGS,
  FrvStatus,
  adjustFullRedemptionRateTest,
  cancelFullRedemptionRequestTest,
  cancelFullRedemptionRequestToAddressTest,
  changeFrvTokenAllowanceTest,
  checkFrvInvariants,
  claimFullRedemptionTest,
  createFullRedemptionRequestTest,
  extendFullRedemptionDeadlineTest,
  freeFromFrvMinAmountTest,
  fullRedemptionVaultFixture,
  pauseFullRedemptionRequestTest,
  processFullRedemptionRequestTest,
  reallocateFullRedemptionTest,
  safeAdjustFullRedemptionRateTest,
  safeProcessFullRedemptionRequestsTest,
  setFrvEnforceRequestUnicityTest,
  setFrvServiceFeeReceiverTest,
  setFrvServiceFeeWaivedTest,
  setFrvSettingTest,
  withdrawFullRedemptionTokenTest,
} from '../common/full-redemption-vault.helpers';
import {
  addPaymentTokenTest,
  removePaymentTokenTest,
  setTokensReceiverTest,
} from '../common/manageable-vault.helpers';
import {
  executeTimelockOperationTester,
  scheduleTimelockOperationTester,
} from '../common/timelock-manager.helpers';
import { initializeRv } from '../common/vault-initializer.helpers';

// All amounts and rates in this file are for the tests only.
// In the fixture 1 mToken is 5 USD, the deposit is 2%, the service fee is 4,000 USD,
// the claim period is 30 days, a pause of a request has no delay and an unpause waits one day.
const mTokens = (amount: number | string) => parseUnits(amount.toString());
const usd = mTokens;
const RATE_5 = parseUnits('5');

const TIMELOCK_REVERT = 'TimelockController: underlying transaction reverted';
const SOME_ADDRESS = '0x000000000000000000000000000000000000dEaD';

const load = async () => {
  const fixture = await loadFixture(fullRedemptionVaultFixture);
  const {
    fullRedemptionVault,
    owner,
    timelockManager,
    timelock,
    accessControl,
    pauseManager,
  } = fixture;
  const timelockOnly = { timelockManager, timelock, accessControl, owner };

  return {
    ...fixture,
    params: { fullRedemptionVault, owner },
    timelockOnly,
    timelockParams: { fullRedemptionVault, ...timelockOnly },
    pauseParams: { pauseManager, owner },
    // accounts of the fixture that have no role and no tokens
    operator: fixture.regularAccounts[3],
    otherAccount: fixture.regularAccounts[4],
  };
};

type Ctx = Awaited<ReturnType<typeof load>>;

/**
 * A request of `wallet` for 1,000 mTokens in USDC, processed at 5.00.
 * With a deposit in USDC: 5,000 USDC reserved, 100 USDC of deposit.
 * With a deposit in mTokens: 5,100 USDC reserved, 20 mTokens of deposit, 800 mTokens of service fee
 */
const createProcessedRequest = async (
  ctx: Ctx,
  opt?: { wallet?: SignerWithAddress; depositInMToken?: boolean },
) => {
  const { params, fullRedemptionVault, stableCoins, mTBILL, user } = ctx;

  const id = await createFullRedemptionRequestTest(
    params,
    stableCoins.usdc,
    opt?.depositInMToken ? mTBILL : stableCoins.usdc,
    mTokens(1000),
    { from: opt?.wallet ?? user },
  );

  await mintToken(
    stableCoins.usdc,
    fullRedemptionVault,
    opt?.depositInMToken ? 5100 : 5000,
  );
  await processFullRedemptionRequestTest(params, id!, RATE_5);

  return id!;
};

describe('FullRedemptionVault: scenarios', function () {
  describe('a rate change with no limit, through the timelock', () => {
    it('a change that waits in the timelock is public: with no pause the wallet claims all at the old rate, and the change fails', async () => {
      const ctx = await load();
      const { params, timelockOnly, fullRedemptionVault, owner, user } = ctx;
      const id = await createProcessedRequest(ctx);

      // the rate must be 0.50, not 5.00. The correction waits for two days
      const data = fullRedemptionVault.interface.encodeFunctionData(
        'adjustRate',
        [id, parseUnits('0.5')],
      );

      await scheduleTimelockOperationTester(
        timelockOnly,
        fullRedemptionVault.address,
        data,
      );

      const claimed = await claimFullRedemptionTest(params, id, mTokens(1000), {
        from: user,
      });

      expect(claimed!.payout).eq(usd(5000));

      await increase(days(2));
      await executeTimelockOperationTester(
        timelockOnly,
        fullRedemptionVault.address,
        data,
        owner.address,
        { revertMessage: TIMELOCK_REVERT },
      );

      expect((await fullRedemptionVault.getRequest(id)).status).eq(
        FrvStatus.Completed,
      );
    });

    it('a change that fails at execution can run again after the repair, when the executor asked for a revert', async () => {
      const ctx = await load();
      const { timelockOnly, fullRedemptionVault, owner, stableCoins } = ctx;
      const id = await createProcessedRequest(ctx);

      // 6.00 needs 1,000 USDC more, and the vault has no free liquidity
      const data = fullRedemptionVault.interface.encodeFunctionData(
        'adjustRate',
        [id, parseUnits('6')],
      );

      await scheduleTimelockOperationTester(
        timelockOnly,
        fullRedemptionVault.address,
        data,
      );
      await increase(days(2));

      await executeTimelockOperationTester(
        timelockOnly,
        fullRedemptionVault.address,
        data,
        owner.address,
        { revertMessage: TIMELOCK_REVERT },
      );

      await mintToken(stableCoins.usdc, fullRedemptionVault, 1000);
      await executeTimelockOperationTester(
        timelockOnly,
        fullRedemptionVault.address,
        data,
        owner.address,
      );

      const request = await fullRedemptionVault.getRequest(id);

      expect(request.rate).eq(parseUnits('6'));
      expect(request.reserved).eq(usd(6000));
      await checkFrvInvariants(fullRedemptionVault);
    });

    it('a change that fails at execution is lost when the executor did not ask for a revert: it must wait in the timelock again', async () => {
      const ctx = await load();
      const { timelockOnly, fullRedemptionVault, owner, stableCoins } = ctx;
      const id = await createProcessedRequest(ctx);
      const data = fullRedemptionVault.interface.encodeFunctionData(
        'adjustRate',
        [id, parseUnits('6')],
      );
      const schedule = () =>
        scheduleTimelockOperationTester(
          timelockOnly,
          fullRedemptionVault.address,
          data,
        );

      await schedule();
      await increase(days(2));
      await executeTimelockOperationTester(
        timelockOnly,
        fullRedemptionVault.address,
        data,
        owner.address,
        { revertOnFailure: false, expectExecutionSuccess: false },
      );

      // the liquidity arrives, but the operation is closed
      await mintToken(stableCoins.usdc, fullRedemptionVault, 1000);
      await executeTimelockOperationTester(
        timelockOnly,
        fullRedemptionVault.address,
        data,
        owner.address,
        { revertCustomError: { customErrorName: 'UnexpectedOperationStatus' } },
      );
      expect((await fullRedemptionVault.getRequest(id)).rate).eq(RATE_5);

      await schedule();
      await executeTimelockOperationTester(
        timelockOnly,
        fullRedemptionVault.address,
        data,
        owner.address,
        { revertCustomError: { customErrorName: 'TimelockOperationNotReady' } },
      );
      await increase(days(2));
      await executeTimelockOperationTester(
        timelockOnly,
        fullRedemptionVault.address,
        data,
        owner.address,
      );

      expect((await fullRedemptionVault.getRequest(id)).rate).eq(
        parseUnits('6'),
      );
    });

    it('an account with only the permission for adjustRate changes a rate with no limit through the timelock, and cannot call it directly', async () => {
      const ctx = await load();
      const {
        timelockOnly,
        fullRedemptionVault,
        accessControl,
        owner,
        stableCoins,
        operator,
      } = ctx;
      const id = await createProcessedRequest(ctx);
      const newRate = parseUnits('50');

      await setupPermissionRole(
        { accessControl, owner },
        await fullRedemptionVault.contractAdminRole(),
        fullRedemptionVault.address,
        'adjustRate(uint256,uint256)',
        operator.address,
      );

      await expect(
        fullRedemptionVault.connect(operator).adjustRate(id, newRate),
      ).revertedWithCustomError(fullRedemptionVault, 'SenderIsNotTimelock');

      await mintToken(stableCoins.usdc, fullRedemptionVault, 45_000);

      const data = fullRedemptionVault.interface.encodeFunctionData(
        'adjustRate',
        [id, newRate],
      );

      await scheduleTimelockOperationTester(
        timelockOnly,
        fullRedemptionVault.address,
        data,
        {},
        { from: operator },
      );
      await increase(days(2));
      await executeTimelockOperationTester(
        timelockOnly,
        fullRedemptionVault.address,
        data,
        operator.address,
      );

      const request = await fullRedemptionVault.getRequest(id);

      expect(request.rate).eq(newRate);
      expect(request.processedRate).eq(newRate);
      expect(request.reserved).eq(usd(50_000));
      await checkFrvInvariants(fullRedemptionVault);
    });

    it('should fail: a rate so small that nothing can be reserved', async () => {
      const ctx = await load();
      const id = await createProcessedRequest(ctx);

      await adjustFullRedemptionRateTest(ctx.timelockParams, id, 1, {
        underlyingError: { customErrorName: 'InvalidAmount' },
      });
    });

    it('two changes of one request wait in the timelock: the one that runs last sets the rate, also when it was scheduled first', async () => {
      const ctx = await load();
      const { timelockOnly, fullRedemptionVault, owner } = ctx;
      const id = await createProcessedRequest(ctx);
      const encode = (rate: string) =>
        fullRedemptionVault.interface.encodeFunctionData('adjustRate', [
          id,
          parseUnits(rate),
        ]);
      const firstScheduled = encode('4');
      const scheduledLater = encode('4.2');

      // 4.00 is scheduled, then the admin sees that 4.20 is right and schedules it too.
      // The first call stays in the timelock, its proposer cannot take it back
      for (const data of [firstScheduled, scheduledLater]) {
        await scheduleTimelockOperationTester(
          timelockOnly,
          fullRedemptionVault.address,
          data,
        );
      }
      await increase(days(2));

      for (const data of [scheduledLater, firstScheduled]) {
        await executeTimelockOperationTester(
          timelockOnly,
          fullRedemptionVault.address,
          data,
          owner.address,
        );
      }

      const request = await fullRedemptionVault.getRequest(id);

      expect(request.rate).eq(parseUnits('4'));
      expect(request.processedRate).eq(parseUnits('4'));
      expect(request.reserved).eq(usd(4000));
      await checkFrvInvariants(fullRedemptionVault);
    });
  });

  describe('processAtCustomRate has no limit and no delay', () => {
    it('a rate ten times too high: the safe functions refuse it, the unsafe one takes it, and the wallet is paid with the liquidity that was sent for another request', async () => {
      const ctx = await load();
      const { params, fullRedemptionVault, stableCoins, user, otherUser } = ctx;

      // request 0: 1,000 mTokens of `user`. Request 1: 9,000 mTokens of `otherUser`.
      // At 5.00 they need 5,000 and 45,000 USDC
      await createFullRedemptionRequestTest(
        params,
        stableCoins.usdc,
        stableCoins.usdc,
        mTokens(1000),
        { from: user },
      );
      await createFullRedemptionRequestTest(
        params,
        stableCoins.usdc,
        stableCoins.usdc,
        mTokens(9000),
        { from: otherUser },
      );
      await mintToken(stableCoins.usdc, fullRedemptionVault, 50_000);

      const wrongRate = parseUnits('50');

      await safeProcessFullRedemptionRequestsTest(params, [0], [wrongRate], {
        revertCustomError: { customErrorName: 'PriceVariationExceeded' },
      });
      await processFullRedemptionRequestTest(params, 0, wrongRate);

      expect(
        await fullRedemptionVault.freeLiquidity(stableCoins.usdc.address),
      ).eq(0);

      const claimed = await claimFullRedemptionTest(params, 0, mTokens(1000), {
        from: user,
      });

      expect(claimed!.payout).eq(usd(50_000));

      await processFullRedemptionRequestTest(params, 1, RATE_5, {
        revertCustomError: { customErrorName: 'InsufficientFreeLiquidity' },
      });
    });
  });

  describe('a request pause', () => {
    it('a pause is one call, an unpause waits for the unpause delay of the pause manager: the wallet cannot claim in between', async () => {
      const ctx = await load();
      const { params, timelockOnly, fullRedemptionVault, owner, user } = ctx;
      const id = await createProcessedRequest(ctx);
      const requestIsPaused = {
        from: user,
        revertCustomError: { customErrorName: 'RequestIsPaused' },
      };

      await pauseFullRedemptionRequestTest(params, id);

      await expect(
        fullRedemptionVault.unpauseRequest(id),
      ).revertedWithCustomError(fullRedemptionVault, 'SenderIsNotTimelock');

      const data = fullRedemptionVault.interface.encodeFunctionData(
        'unpauseRequest',
        [id],
      );

      await scheduleTimelockOperationTester(
        timelockOnly,
        fullRedemptionVault.address,
        data,
      );

      // one hour before the end of the delay
      await increase(days(1) - 3600);
      await executeTimelockOperationTester(
        timelockOnly,
        fullRedemptionVault.address,
        data,
        owner.address,
        { revertCustomError: { customErrorName: 'TimelockOperationNotReady' } },
      );
      await claimFullRedemptionTest(params, id, mTokens(250), requestIsPaused);

      await increase(3600);
      await executeTimelockOperationTester(
        timelockOnly,
        fullRedemptionVault.address,
        data,
        owner.address,
      );
      await claimFullRedemptionTest(params, id, mTokens(250), { from: user });
    });

    it('while unpauseRequest is paused as a function, an unpause cannot be scheduled', async () => {
      const ctx = await load();
      const { params, timelockOnly, pauseParams, fullRedemptionVault } = ctx;
      const id = await createProcessedRequest(ctx);

      await pauseFullRedemptionRequestTest(params, id);
      await pauseVaultFn(
        pauseParams,
        fullRedemptionVault,
        encodeFnSelector('unpauseRequest(uint256)'),
      );

      await scheduleTimelockOperationTester(
        timelockOnly,
        fullRedemptionVault.address,
        fullRedemptionVault.interface.encodeFunctionData('unpauseRequest', [
          id,
        ]),
        {},
        { revertCustomError: { customErrorName: 'InvalidPreflightError' } },
      );
    });

    it('with a pause delay in the pause manager a request pause goes through the timelock too, and the wallet claims while it waits', async () => {
      const ctx = await load();
      const {
        params,
        timelockOnly,
        fullRedemptionVault,
        pauseManager,
        owner,
        user,
      } = ctx;
      const id = await createProcessedRequest(ctx);

      // the pause delay of the pause manager changes through its own timelock of two days
      const setPauseDelay = pauseManager.interface.encodeFunctionData(
        'setPauseDelay',
        [3600],
      );

      await scheduleTimelockOperationTester(
        timelockOnly,
        pauseManager.address,
        setPauseDelay,
      );
      await increase(days(2));
      await executeTimelockOperationTester(
        timelockOnly,
        pauseManager.address,
        setPauseDelay,
        owner.address,
      );
      expect(await pauseManager.pauseDelay()).eq(3600);

      await pauseFullRedemptionRequestTest(params, id, {
        revertCustomError: { customErrorName: 'SenderIsNotTimelock' },
      });

      const data = fullRedemptionVault.interface.encodeFunctionData(
        'pauseRequest',
        [id],
      );

      await scheduleTimelockOperationTester(
        timelockOnly,
        fullRedemptionVault.address,
        data,
      );
      await claimFullRedemptionTest(params, id, mTokens(250), { from: user });

      await increase(3600);
      await executeTimelockOperationTester(
        timelockOnly,
        fullRedemptionVault.address,
        data,
        owner.address,
      );

      expect((await fullRedemptionVault.getRequest(id)).paused).eq(true);
      await claimFullRedemptionTest(params, id, mTokens(250), {
        from: user,
        revertCustomError: { customErrorName: 'RequestIsPaused' },
      });
    });

    describe('a rate change with no limit and an unpause wait in the timelock at the same time', () => {
      // The rate must be 4.00, not 5.00. An admin pauses the request and schedules
      // the rate change (two days) and the unpause (one day) one after the other
      const pauseAndScheduleBoth = async (ctx: Ctx) => {
        const { params, timelockOnly, fullRedemptionVault, owner } = ctx;
        const id = await createProcessedRequest(ctx);
        const adjustRate = fullRedemptionVault.interface.encodeFunctionData(
          'adjustRate',
          [id, parseUnits('4')],
        );
        const unpause = fullRedemptionVault.interface.encodeFunctionData(
          'unpauseRequest',
          [id],
        );

        await pauseFullRedemptionRequestTest(params, id);

        for (const data of [adjustRate, unpause]) {
          await scheduleTimelockOperationTester(
            timelockOnly,
            fullRedemptionVault.address,
            data,
          );
        }

        const execute = (
          data: string,
          opt?: Parameters<typeof executeTimelockOperationTester>[4],
        ) =>
          executeTimelockOperationTester(
            timelockOnly,
            fullRedemptionVault.address,
            data,
            owner.address,
            opt,
          );

        return { id, adjustRate, unpause, execute };
      };

      it('the wallet waits for the longer delay, not for the sum of the two', async () => {
        const ctx = await load();
        const { params, user } = ctx;
        const { id, adjustRate, unpause, execute } = await pauseAndScheduleBoth(
          ctx,
        );

        // after one day the unpause is ready and the rate change is not. The admin waits
        await increase(days(1));
        await execute(adjustRate, {
          revertCustomError: { customErrorName: 'TimelockOperationNotReady' },
        });
        await claimFullRedemptionTest(params, id, mTokens(1000), {
          from: user,
          revertCustomError: { customErrorName: 'RequestIsPaused' },
        });

        // two days after the pause the rate change runs, then the unpause
        await increase(days(1));
        await execute(adjustRate);
        await execute(unpause);

        const claimed = await claimFullRedemptionTest(
          params,
          id,
          mTokens(1000),
          { from: user },
        );

        expect(claimed!.payout).eq(usd(4000));
      });

      it('nothing in the vault keeps that order: when the unpause runs first, the wallet claims all at the old rate, and the rate change fails', async () => {
        const ctx = await load();
        const { params, fullRedemptionVault, user } = ctx;
        const { id, adjustRate, unpause, execute } = await pauseAndScheduleBoth(
          ctx,
        );

        await increase(days(1));
        await execute(unpause);

        const claimed = await claimFullRedemptionTest(
          params,
          id,
          mTokens(1000),
          { from: user },
        );

        expect(claimed!.payout).eq(usd(5000));

        await increase(days(1));
        await execute(adjustRate, { revertMessage: TIMELOCK_REVERT });

        expect((await fullRedemptionVault.getRequest(id)).status).eq(
          FrvStatus.Completed,
        );
      });
    });
  });

  describe('the linked RV and its price feeds', () => {
    it('should fail: the price feed of the mToken is not healthy: no request can be created and the current-rate path fails. The saved-rate path works', async () => {
      const ctx = await load();
      const {
        params,
        fullRedemptionVault,
        stableCoins,
        user,
        mockedAggregatorMToken,
      } = ctx;
      const revertMessage = 'DF: feed is unhealthy';

      const id = await createFullRedemptionRequestTest(
        params,
        stableCoins.usdc,
        stableCoins.usdc,
        mTokens(1000),
        { from: user },
      );

      await mintToken(stableCoins.usdc, fullRedemptionVault, 5000);

      // the price of the mToken leaves its range
      await setRoundData({ mockedAggregator: mockedAggregatorMToken }, 0.01);

      await createFullRedemptionRequestTest(
        params,
        stableCoins.usdc,
        stableCoins.usdc,
        mTokens(1000),
        { from: user, revertMessage },
      );
      await safeProcessFullRedemptionRequestsTest(params, [id!], 'current', {
        revertMessage,
      });
      await safeProcessFullRedemptionRequestsTest(params, [id!], 'saved');
    });

    it('should fail: the RV made the payment token not stable: no processing and no rate change. A claim works', async () => {
      const ctx = await load();
      const {
        params,
        timelockParams,
        fullRedemptionVault,
        redemptionVault,
        owner,
        stableCoins,
        dataFeed,
        user,
        otherUser,
      } = ctx;
      const rvParams = { vault: redemptionVault, owner };
      const notStable = { customErrorName: 'PaymentTokenNotStable' };

      const processedId = await createProcessedRequest(ctx);
      const waitingId = await createFullRedemptionRequestTest(
        params,
        stableCoins.usdc,
        stableCoins.usdc,
        mTokens(1000),
        { from: otherUser },
      );

      await mintToken(stableCoins.usdc, fullRedemptionVault, 5000);

      await removePaymentTokenTest(rvParams, stableCoins.usdc);
      await addPaymentTokenTest(
        rvParams,
        stableCoins.usdc,
        dataFeed.address,
        0,
        false,
      );

      await processFullRedemptionRequestTest(params, waitingId!, RATE_5, {
        revertCustomError: notStable,
      });
      await safeAdjustFullRedemptionRateTest(
        params,
        processedId,
        parseUnits('4.95'),
        { revertCustomError: notStable },
      );
      await adjustFullRedemptionRateTest(
        timelockParams,
        processedId,
        parseUnits('4'),
        { underlyingError: notStable },
      );

      await claimFullRedemptionTest(params, processedId, mTokens(1000), {
        from: user,
      });
    });
  });

  describe('pauses that are not a request pause, and the deadline', () => {
    it('the global pause stops createRequest and claim, the deadline runs, and an admin reallocates and takes the deposit', async () => {
      const ctx = await load();
      const { params, pauseParams, stableCoins, user } = ctx;
      const id = await createProcessedRequest(ctx);
      const revertCustomError = { customErrorName: 'Paused' };

      await pauseGlobalTest(pauseParams);

      await createFullRedemptionRequestTest(
        params,
        stableCoins.usdc,
        stableCoins.usdc,
        mTokens(1000),
        { from: user, revertCustomError },
      );
      await claimFullRedemptionTest(params, id, mTokens(1000), {
        from: user,
        revertCustomError,
      });

      await increase(days(30) + 1);

      // the wallet had no block in which it was able to claim after the pause began
      await reallocateFullRedemptionTest(params, id);
    });

    it('a pause of the mToken stops every claim and the seizure of a deposit in mTokens, and no deadline moves', async () => {
      const ctx = await load();
      const { params, pauseParams, mTBILL, user, otherUser } = ctx;
      const revertCustomError = { customErrorName: 'Paused' };

      // request 0: deposit in USDC. Request 1: deposit in mTokens
      const stableDeposit = await createProcessedRequest(ctx);
      const mTokenDeposit = await createProcessedRequest(ctx, {
        wallet: otherUser,
        depositInMToken: true,
      });

      await pauseVault(pauseParams, mTBILL);

      await claimFullRedemptionTest(params, stableDeposit, mTokens(250), {
        from: user,
        revertCustomError,
      });
      await claimFullRedemptionTest(params, mTokenDeposit, mTokens(250), {
        from: otherUser,
        revertCustomError,
      });

      await increase(days(30) + 1);

      await reallocateFullRedemptionTest(params, stableDeposit);
      await reallocateFullRedemptionTest(params, mTokenDeposit, {
        revertCustomError,
      });
    });

    it('one form of claim is paused, the other form still works', async () => {
      const ctx = await load();
      const { params, pauseParams, fullRedemptionVault, user, otherUser } = ctx;
      const id = await createProcessedRequest(ctx);

      await pauseVaultFn(
        pauseParams,
        fullRedemptionVault,
        encodeFnSelector('claim(uint256,uint256,uint256)'),
      );

      await claimFullRedemptionTest(params, id, mTokens(250), {
        from: user,
        revertCustomError: { customErrorName: 'Paused' },
      });
      await claimFullRedemptionTest(params, id, mTokens(250), {
        from: user,
        recipient: otherUser,
      });
    });
  });

  describe('the two forms of cancelRequest', () => {
    it('an account with only the permission for the form with no address refunds the wallet of the request, and cannot give another address', async () => {
      const ctx = await load();
      const {
        params,
        timelockParams,
        fullRedemptionVault,
        accessControl,
        owner,
        stableCoins,
        user,
        otherUser,
        operator,
      } = ctx;

      for (const wallet of [user, otherUser]) {
        await createFullRedemptionRequestTest(
          params,
          stableCoins.usdc,
          stableCoins.usdc,
          mTokens(1000),
          { from: wallet },
        );
      }

      await setupPermissionRole(
        { accessControl, owner },
        await fullRedemptionVault.contractAdminRole(),
        fullRedemptionVault.address,
        'cancelRequest(uint256)',
        operator.address,
      );

      // the form with an address is another function, with its own permission
      await cancelFullRedemptionRequestToAddressTest(
        timelockParams,
        0,
        operator,
        {
          withoutTimelock: true,
          from: operator,
          revertCustomError: acErrors.WMAC_HASNT_PERMISSION,
        },
      );

      const balanceBefore = await stableCoins.usdc.balanceOf(user.address);

      await cancelFullRedemptionRequestTest(params, 0, { from: operator });

      expect(await stableCoins.usdc.balanceOf(user.address)).eq(
        balanceBefore.add(
          parseUnits('4100', await stableCoins.usdc.decimals()),
        ),
      );
      expect(await stableCoins.usdc.balanceOf(operator.address)).eq(0);
    });

    it('one form of cancelRequest is paused, the other form still works', async () => {
      const ctx = await load();
      const {
        params,
        timelockParams,
        pauseParams,
        fullRedemptionVault,
        stableCoins,
        user,
      } = ctx;

      for (let i = 0; i < 2; i++) {
        await createFullRedemptionRequestTest(
          params,
          stableCoins.usdc,
          stableCoins.usdc,
          mTokens(1000),
          { from: user },
        );
      }

      await pauseVaultFn(
        pauseParams,
        fullRedemptionVault,
        encodeFnSelector('cancelRequest(uint256,address)'),
      );

      await cancelFullRedemptionRequestToAddressTest(timelockParams, 0, user, {
        withoutTimelock: true,
        revertCustomError: { customErrorName: 'Paused' },
      });
      await cancelFullRedemptionRequestTest(params, 0);
    });

    it('an account with only the permission for the form with an address cannot take a deposit alone: its call waits 2 days in the timelock, and a cancel with no address stops it', async () => {
      const ctx = await load();
      const {
        params,
        timelockOnly,
        timelockParams,
        fullRedemptionVault,
        accessControl,
        owner,
        stableCoins,
        user,
        operator,
      } = ctx;
      const usdcDecimals = await stableCoins.usdc.decimals();

      // two requests of 1,000 mTokens with a deposit in USDC, 100 + 4,000 USDC each
      for (let i = 0; i < 2; i++) {
        await createFullRedemptionRequestTest(
          params,
          stableCoins.usdc,
          stableCoins.usdc,
          mTokens(1000),
          { from: user },
        );
      }

      await setupPermissionRole(
        { accessControl, owner },
        await fullRedemptionVault.contractAdminRole(),
        fullRedemptionVault.address,
        'cancelRequest(uint256,address)',
        operator.address,
      );

      // a direct call fails
      await cancelFullRedemptionRequestToAddressTest(
        timelockParams,
        0,
        operator,
        {
          withoutTimelock: true,
          from: operator,
          revertCustomError: { customErrorName: 'SenderIsNotTimelock' },
        },
      );

      // the account schedules a refund of the two requests to itself
      const refundToOperator = (id: number) =>
        fullRedemptionVault.interface.encodeFunctionData(
          'cancelRequest(uint256,address)',
          [id, operator.address],
        );

      for (const id of [0, 1]) {
        await scheduleTimelockOperationTester(
          timelockOnly,
          fullRedemptionVault.address,
          refundToOperator(id),
          {},
          { from: operator },
        );
      }

      // an admin sees the calls and cancels request 0 with the form with no address
      const walletBalance = await stableCoins.usdc.balanceOf(user.address);

      await cancelFullRedemptionRequestTest(params, 0);

      expect(await stableCoins.usdc.balanceOf(user.address)).eq(
        walletBalance.add(parseUnits('4100', usdcDecimals)),
      );

      await increase(days(2));

      // the scheduled call for request 0 fails, because the request is canceled
      await executeTimelockOperationTester(
        timelockOnly,
        fullRedemptionVault.address,
        refundToOperator(0),
        operator.address,
        {
          revertMessage: 'TimelockController: underlying transaction reverted',
        },
      );
      expect(await stableCoins.usdc.balanceOf(operator.address)).eq(0);

      // nobody stopped the call for request 1. The account cannot execute it.
      // If the executor of the timelock executes it, the refund goes to the account
      await executeTimelockOperationTester(
        timelockOnly,
        fullRedemptionVault.address,
        refundToOperator(1),
        operator.address,
        {
          from: operator,
          revertCustomError: acErrors.WMAC_HASNT_PERMISSION,
        },
      );
      await executeTimelockOperationTester(
        timelockOnly,
        fullRedemptionVault.address,
        refundToOperator(1),
        operator.address,
      );
      expect(await stableCoins.usdc.balanceOf(operator.address)).eq(
        parseUnits('4100', usdcDecimals),
      );
    });

    it('the refund address can be the vault itself: the refund becomes free liquidity, and the only way out is the tokens receiver', async () => {
      const ctx = await load();
      const {
        params,
        timelockOnly,
        fullRedemptionVault,
        owner,
        stableCoins,
        user,
      } = ctx;
      const usdc = stableCoins.usdc.address;

      const id = await createFullRedemptionRequestTest(
        params,
        stableCoins.usdc,
        stableCoins.usdc,
        mTokens(1000),
        { from: user },
      );
      const walletBalance = await stableCoins.usdc.balanceOf(user.address);

      expect(await fullRedemptionVault.freeLiquidity(usdc)).eq(0);

      // the helper of a cancel expects the refund address to get tokens.
      // Here the vault pays itself, so the call goes to the timelock directly
      const data = fullRedemptionVault.interface.encodeFunctionData(
        'cancelRequest(uint256,address)',
        [id!, fullRedemptionVault.address],
      );

      await scheduleTimelockOperationTester(
        timelockOnly,
        fullRedemptionVault.address,
        data,
      );
      await increase(days(2));
      await executeTimelockOperationTester(
        timelockOnly,
        fullRedemptionVault.address,
        data,
        owner.address,
      );

      expect(await fullRedemptionVault.freeLiquidity(usdc)).eq(usd(4100));
      expect(await stableCoins.usdc.balanceOf(user.address)).eq(walletBalance);
      await checkFrvInvariants(fullRedemptionVault);

      await withdrawFullRedemptionTokenTest(
        params,
        stableCoins.usdc,
        parseUnits('4100', await stableCoins.usdc.decimals()),
      );
    });

    it('the recipient of a claim can be the vault itself: the payout and the deposit share become free liquidity', async () => {
      const ctx = await load();
      const { fullRedemptionVault, stableCoins, user } = ctx;
      const id = await createProcessedRequest(ctx);
      const walletBalance = await stableCoins.usdc.balanceOf(user.address);

      await fullRedemptionVault
        .connect(user)
        ['claim(uint256,uint256,uint256,address)'](
          id,
          mTokens(250),
          0,
          fullRedemptionVault.address,
        );

      // 1,250 USDC of payout and 25 USDC of deposit
      expect(
        await fullRedemptionVault.freeLiquidity(stableCoins.usdc.address),
      ).eq(usd(1275));
      expect(await stableCoins.usdc.balanceOf(user.address)).eq(walletBalance);
      await checkFrvInvariants(fullRedemptionVault);
    });
  });

  describe('setup outside the vault', () => {
    it('without the burner role of the mToken a request is created and processed, and only the claim fails', async () => {
      const ctx = await load();
      const { params, fullRedemptionVault, accessControl, mTBILL, user } = ctx;

      await accessControl.revokeRole(
        await mTBILL.burnerRole(),
        fullRedemptionVault.address,
      );

      const id = await createProcessedRequest(ctx);

      expect((await fullRedemptionVault.getRequest(id)).deadline).gt(0);

      await claimFullRedemptionTest(params, id, mTokens(250), {
        from: user,
        revertCustomError: acErrors.WMAC_HASNT_PERMISSION,
      });
    });
  });

  describe('a receiver that cannot receive', () => {
    it('the service fee receiver cannot receive: the last claim and the reallocation fail, a claim of all but 1 wei works, and a new receiver repairs it after the timelock', async () => {
      const ctx = await load();
      const {
        params,
        timelockParams,
        accessControl,
        owner,
        mTBILL,
        user,
        otherUser,
        serviceFeeReceiver,
        otherAccount,
      } = ctx;
      const revertCustomError = acErrors.WMAC_BLACKLISTED;

      // the deposit and the service fee of the two requests are in mTokens
      const claimed = await createProcessedRequest(ctx, {
        depositInMToken: true,
      });
      const notClaimed = await createProcessedRequest(ctx, {
        wallet: otherUser,
        depositInMToken: true,
      });

      // the mToken refuses a transfer to an address on the blacklist
      await blackList(
        { blacklistable: mTBILL, accessControl, owner },
        serviceFeeReceiver,
      );

      await claimFullRedemptionTest(params, claimed, mTokens(1000), {
        from: user,
        revertCustomError,
      });
      await claimFullRedemptionTest(params, claimed, mTokens(1000).sub(1), {
        from: user,
      });

      await increase(days(30) + 1);
      await reallocateFullRedemptionTest(params, notClaimed, {
        revertCustomError,
      });

      await setFrvServiceFeeReceiverTest(timelockParams, otherAccount);

      await claimFullRedemptionTest(params, claimed, 1, { from: user });
      await reallocateFullRedemptionTest(params, notClaimed);
    });

    it('the tokens receiver cannot receive: a reallocation fails until the admin of the RV changes the receiver', async () => {
      const ctx = await load();
      const {
        params,
        accessControl,
        owner,
        mTBILL,
        redemptionVault,
        tokensReceiver,
        otherAccount,
      } = ctx;
      const id = await createProcessedRequest(ctx, { depositInMToken: true });

      await blackList(
        { blacklistable: mTBILL, accessControl, owner },
        tokensReceiver,
      );
      await increase(days(30) + 1);

      await reallocateFullRedemptionTest(params, id, {
        revertCustomError: acErrors.WMAC_BLACKLISTED,
      });

      // the setting is in the RV, not in the vault
      await setTokensReceiverTest(
        { vault: redemptionVault, owner },
        otherAccount.address,
      );
      await reallocateFullRedemptionTest(params, id);
    });
  });

  describe('allowance of a payment token', () => {
    it('two requests pass the check of an allowance that only one of them can use', async () => {
      const ctx = await load();
      const { params, fullRedemptionVault, stableCoins, user, otherUser } = ctx;

      await changeFrvTokenAllowanceTest(params, stableCoins.usdc, usd(6000));

      // each request needs 5,000 USDC
      for (const wallet of [user, otherUser]) {
        await createFullRedemptionRequestTest(
          params,
          stableCoins.usdc,
          stableCoins.usdc,
          mTokens(1000),
          { from: wallet },
        );
      }
      await mintToken(stableCoins.usdc, fullRedemptionVault, 10_000);

      await processFullRedemptionRequestTest(params, 0, RATE_5);
      await processFullRedemptionRequestTest(params, 1, RATE_5, {
        revertCustomError: { customErrorName: 'AllowanceExceeded' },
      });

      await changeFrvTokenAllowanceTest(params, stableCoins.usdc, usd(5000));
      await processFullRedemptionRequestTest(params, 1, RATE_5);
    });

    it('a request so small that nothing can be reserved is created while the allowance is zero', async () => {
      const ctx = await load();
      const { params, stableCoins, user } = ctx;

      await changeFrvTokenAllowanceTest(params, stableCoins.usdc, 0);

      await createFullRedemptionRequestTest(
        params,
        stableCoins.usdc,
        stableCoins.usdc,
        mTokens(1000),
        {
          from: user,
          revertCustomError: { customErrorName: 'AllowanceExceeded' },
        },
      );

      // with 1 wei of mToken the wallet pays the service fee, and the amount to reserve is zero
      const id = await createFullRedemptionRequestTest(
        params,
        stableCoins.usdc,
        stableCoins.usdc,
        1,
        { from: user },
      );

      await processFullRedemptionRequestTest(params, id!, RATE_5, {
        revertCustomError: { customErrorName: 'InvalidAmount' },
      });
      await cancelFullRedemptionRequestTest(params, id!);
    });
  });

  describe('function permissions', () => {
    type RequestState = 'none' | 'submitted' | 'processed' | 'expired';

    // the request that the case needs: 1,000 mTokens of `user` in USDC
    const prepare = async (ctx: Ctx, state: RequestState) => {
      const { params, fullRedemptionVault, stableCoins, user } = ctx;

      await mintToken(stableCoins.usdc, fullRedemptionVault, 6000);

      if (state === 'none') {
        return constants.Zero;
      }

      const id = await createFullRedemptionRequestTest(
        params,
        stableCoins.usdc,
        stableCoins.usdc,
        mTokens(1000),
        { from: user },
      );

      if (state === 'submitted') {
        return id!;
      }

      await processFullRedemptionRequestTest(params, id!, RATE_5);
      await increase(state === 'expired' ? days(30) + 1 : days(1));

      return id!;
    };

    const cases: {
      fn: string;
      state: RequestState;
      run: (
        ctx: Ctx,
        from: SignerWithAddress,
        id: BigNumber,
      ) => Promise<unknown>;
    }[] = [
      {
        fn: 'safeProcessAtSavedRateBulk(uint256[])',
        state: 'submitted',
        run: ({ params }, from, id) =>
          safeProcessFullRedemptionRequestsTest(params, [id], 'saved', {
            from,
          }),
      },
      {
        fn: 'safeProcessAtCurrentRateBulk(uint256[])',
        state: 'submitted',
        run: ({ params }, from, id) =>
          safeProcessFullRedemptionRequestsTest(params, [id], 'current', {
            from,
          }),
      },
      {
        fn: 'safeProcessAtCustomRateBulk(uint256[],uint256[])',
        state: 'submitted',
        run: ({ params }, from, id) =>
          safeProcessFullRedemptionRequestsTest(params, [id], [RATE_5], {
            from,
          }),
      },
      {
        fn: 'processAtCustomRate(uint256,uint256)',
        state: 'submitted',
        run: ({ params }, from, id) =>
          processFullRedemptionRequestTest(params, id, RATE_5, { from }),
      },
      {
        fn: 'safeAdjustRate(uint256,uint256)',
        state: 'processed',
        run: ({ params }, from, id) =>
          safeAdjustFullRedemptionRateTest(params, id, parseUnits('4.95'), {
            from,
          }),
      },
      {
        fn: 'pauseRequest(uint256)',
        state: 'processed',
        run: ({ params }, from, id) =>
          pauseFullRedemptionRequestTest(params, id, { from }),
      },
      {
        fn: 'extendDeadline(uint256,uint256)',
        state: 'processed',
        run: async ({ params, fullRedemptionVault }, from, id) =>
          extendFullRedemptionDeadlineTest(
            params,
            id,
            (await fullRedemptionVault.getRequest(id)).deadline.add(3600),
            { from },
          ),
      },
      {
        fn: 'reallocate(uint256)',
        state: 'expired',
        run: ({ params }, from, id) =>
          reallocateFullRedemptionTest(params, id, { from }),
      },
      {
        fn: 'cancelRequest(uint256)',
        state: 'submitted',
        run: ({ params }, from, id) =>
          cancelFullRedemptionRequestTest(params, id, { from }),
      },
      {
        fn: 'withdrawToken(address,uint256)',
        state: 'none',
        run: async ({ params, stableCoins }, from) =>
          withdrawFullRedemptionTokenTest(
            params,
            stableCoins.usdc,
            parseUnits('10', await stableCoins.usdc.decimals()),
            { from },
          ),
      },
      ...FRV_BOUNDED_SETTINGS.map((setting) => ({
        fn: `set${setting[0].toUpperCase()}${setting.slice(1)}(uint256)`,
        state: 'none' as RequestState,
        run: ({ params }: Ctx, from: SignerWithAddress) =>
          setFrvSettingTest(params, setting, 100, { from }),
      })),
      {
        fn: 'changeTokenAllowance(address,uint256)',
        state: 'none',
        run: ({ params, stableCoins }, from) =>
          changeFrvTokenAllowanceTest(params, stableCoins.usdc, 1, { from }),
      },
      {
        fn: 'freeFromMinAmount(address,bool)',
        state: 'none',
        run: ({ params, user }, from) =>
          freeFromFrvMinAmountTest(params, user, true, { from }),
      },
      {
        fn: 'setServiceFeeWaived(address,bool)',
        state: 'none',
        run: ({ params, user }, from) =>
          setFrvServiceFeeWaivedTest(params, user, true, { from }),
      },
      {
        fn: 'setEnforceRequestUnicity(bool)',
        state: 'none',
        run: ({ params }, from) =>
          setFrvEnforceRequestUnicityTest(params, true, { from }),
      },
      {
        fn: 'setGreenlistEnable(bool)',
        state: 'none',
        run: ({ fullRedemptionVault }, from) =>
          expect(fullRedemptionVault.connect(from).setGreenlistEnable(true))
            .to.emit(fullRedemptionVault, 'SetGreenlistEnable')
            .withArgs(true),
      },
      {
        fn: 'setSanctionsList(address)',
        state: 'none',
        run: ({ fullRedemptionVault }, from) =>
          expect(
            fullRedemptionVault.connect(from).setSanctionsList(SOME_ADDRESS),
          )
            .to.emit(fullRedemptionVault, 'SetSanctionsList')
            .withArgs(SOME_ADDRESS),
      },
    ];

    cases.forEach(({ fn, state, run }) => {
      it(`${fn}: an account with only the permission for this function calls it`, async () => {
        const ctx = await load();
        const { fullRedemptionVault, accessControl, owner, operator } = ctx;
        const id = await prepare(ctx, state);

        await setupPermissionRole(
          { accessControl, owner },
          await fullRedemptionVault.contractAdminRole(),
          fullRedemptionVault.address,
          fn,
          operator.address,
        );

        await run(ctx, operator, id);
      });
    });

    it('should fail: a permission for one function gives no other function', async () => {
      const ctx = await load();
      const { params, fullRedemptionVault, accessControl, owner, operator } =
        ctx;
      const id = await prepare(ctx, 'submitted');

      await setupPermissionRole(
        { accessControl, owner },
        await fullRedemptionVault.contractAdminRole(),
        fullRedemptionVault.address,
        'pauseRequest(uint256)',
        operator.address,
      );

      await cancelFullRedemptionRequestTest(params, id, {
        from: operator,
        revertCustomError: acErrors.WMAC_HASNT_PERMISSION,
      });
      await processFullRedemptionRequestTest(params, id, RATE_5, {
        from: operator,
        revertCustomError: acErrors.WMAC_HASNT_PERMISSION,
      });
    });

    it('an account with only the permission changes the service fee receiver through the timelock', async () => {
      const ctx = await load();
      const {
        timelockOnly,
        fullRedemptionVault,
        accessControl,
        owner,
        operator,
        otherAccount,
      } = ctx;

      await setupPermissionRole(
        { accessControl, owner },
        await fullRedemptionVault.contractAdminRole(),
        fullRedemptionVault.address,
        'setServiceFeeReceiver(address)',
        operator.address,
      );

      await expect(
        fullRedemptionVault
          .connect(operator)
          .setServiceFeeReceiver(otherAccount.address),
      ).revertedWithCustomError(fullRedemptionVault, 'SenderIsNotTimelock');

      const data = fullRedemptionVault.interface.encodeFunctionData(
        'setServiceFeeReceiver',
        [otherAccount.address],
      );

      await scheduleTimelockOperationTester(
        timelockOnly,
        fullRedemptionVault.address,
        data,
        {},
        { from: operator },
      );
      await increase(days(2));
      await executeTimelockOperationTester(
        timelockOnly,
        fullRedemptionVault.address,
        data,
        operator.address,
      );

      expect(await fullRedemptionVault.serviceFeeReceiver()).eq(
        otherAccount.address,
      );
    });
  });

  describe('a paused admin function fails for an admin too', () => {
    const bounded = FRV_BOUNDED_SETTINGS.map(
      (setting) => `set${setting[0].toUpperCase()}${setting.slice(1)}`,
    );

    const functions: [signature: string, args: unknown[]][] = [
      ...bounded.map((name): [string, unknown[]] => [`${name}(uint256)`, [1]]),
      ...bounded.map((name): [string, unknown[]] => [
        `${name}Bounds(uint256,uint256)`,
        [0, 1],
      ]),
      ['setServiceFeeReceiver(address)', [SOME_ADDRESS]],
      ['changeTokenAllowance(address,uint256)', [SOME_ADDRESS, 1]],
      ['freeFromMinAmount(address,bool)', [SOME_ADDRESS, true]],
      ['setServiceFeeWaived(address,bool)', [SOME_ADDRESS, true]],
      ['setEnforceRequestUnicity(bool)', [true]],
      ['setGreenlistEnable(bool)', [true]],
      ['setSanctionsList(address)', [SOME_ADDRESS]],
      ['safeAdjustRate(uint256,uint256)', [0, 1]],
      ['adjustRate(uint256,uint256)', [0, 1]],
      ['reallocate(uint256)', [0]],
      ['cancelRequest(uint256)', [0]],
      ['cancelRequest(uint256,address)', [0, SOME_ADDRESS]],
      ['pauseRequest(uint256)', [0]],
      ['unpauseRequest(uint256)', [0]],
      ['extendDeadline(uint256,uint256)', [0, 1]],
      ['withdrawToken(address,uint256)', [SOME_ADDRESS, 1]],
    ];

    functions.forEach(([signature, args]) => {
      it(`should fail: ${signature} is paused`, async () => {
        const { pauseParams, fullRedemptionVault, owner } = await load();
        const selector = encodeFnSelector(signature);

        await pauseVaultFn(pauseParams, fullRedemptionVault, selector);

        await expect(
          owner.sendTransaction({
            to: fullRedemptionVault.address,
            // the signature is a plain string here, so the typed overloads do not apply
            data: (
              fullRedemptionVault.interface as Interface
            ).encodeFunctionData(signature, args),
          }),
        )
          .revertedWithCustomError(fullRedemptionVault, 'Paused')
          .withArgs(fullRedemptionVault.address, selector);
      });
    });

    it('should fail: a paused function with a timelock cannot be scheduled', async () => {
      const { pauseParams, timelockOnly, fullRedemptionVault } = await load();

      await pauseVaultFn(
        pauseParams,
        fullRedemptionVault,
        encodeFnSelector('adjustRate(uint256,uint256)'),
      );

      await scheduleTimelockOperationTester(
        timelockOnly,
        fullRedemptionVault.address,
        fullRedemptionVault.interface.encodeFunctionData('adjustRate', [0, 1]),
        {},
        { revertCustomError: { customErrorName: 'InvalidPreflightError' } },
      );
    });
  });

  describe('an mToken that is permissioned and enforces a minimum balance', () => {
    // A vault on such an mToken, with no role in the mToken yet.
    // `user` is on the greenlist of the mToken, has 1,000.5 mTokens and USDC
    const flaggedMTokenFixture = async () => {
      const fixture = await mTokenPermissionedMinBalanceFixture();
      const {
        owner,
        accessControl,
        mockedSanctionsList,
        tokensReceiver,
        requestRedeemer,
        mTokenToUsdDataFeed,
        dataFeed,
        stableCoins,
        regularAccounts,
        mTokenPermissionedMinBalance: mToken,
        mTokenPermissionedMinBalanceRoles: roles,
      } = fixture;
      const [user] = regularAccounts;

      const redemptionVault = await initializeRv(
        {
          accessControl,
          mockedSanctionsList,
          mTBILL: mToken,
          mTokenToUsdDataFeed,
          tokensReceiver,
          requestRedeemer,
        },
        undefined,
        { from: owner },
      );

      await addPaymentTokenTest(
        { vault: redemptionVault, owner },
        stableCoins.usdc,
        dataFeed.address,
        0,
        true,
      );

      const fullRedemptionVault = await new FullRedemptionVaultTest__factory(
        owner,
      ).deploy();

      await fullRedemptionVault.initialize({
        ac: accessControl.address,
        sanctionsList: mockedSanctionsList.address,
        redemptionVault: redemptionVault.address,
        serviceFeeReceiver: regularAccounts[regularAccounts.length - 1].address,
        ...FRV_TEST_SETTINGS,
      });

      await accessControl['grantRole(bytes32,address)'](
        await fullRedemptionVault.contractAdminRole(),
        owner.address,
      );
      await fullRedemptionVault.changeTokenAllowance(
        stableCoins.usdc.address,
        constants.MaxUint256,
      );

      await accessControl['grantRole(bytes32,address)'](
        roles.greenlisted,
        user.address,
      );
      await mintToken(mToken, user, 1000.5);
      await approveBase18(user, mToken, fullRedemptionVault, 1_000_000);
      await mintToken(stableCoins.usdc, user, 1_000_000);
      await approveBase18(
        user,
        stableCoins.usdc,
        fullRedemptionVault,
        1_000_000,
      );

      const grant = (role: string, account: { address: string }) =>
        accessControl['grantRole(bytes32,address)'](role, account.address);

      return {
        ...fixture,
        fullRedemptionVault,
        mToken,
        roles,
        user,
        grant,
        params: { fullRedemptionVault, owner },
      };
    };

    it('a deposit in a stable token: the vault needs the burner role, and the wallet cannot keep less than 1 mToken', async () => {
      const {
        params,
        fullRedemptionVault,
        mToken,
        roles,
        stableCoins,
        user,
        grant,
      } = await loadFixture(flaggedMTokenFixture);

      const id = await createFullRedemptionRequestTest(
        params,
        stableCoins.usdc,
        stableCoins.usdc,
        mTokens(1000),
        { from: user },
      );

      await mintToken(stableCoins.usdc, fullRedemptionVault, 5000);
      await processFullRedemptionRequestTest(params, id!, RATE_5);

      await claimFullRedemptionTest(params, id!, mTokens(500), {
        from: user,
        revertCustomError: acErrors.WMAC_HASNT_PERMISSION,
      });

      await grant(roles.burn, fullRedemptionVault);

      // the wallet has 1,000.5 mTokens, so a claim of 1,000 would leave 0.5
      await claimFullRedemptionTest(params, id!, mTokens(1000), {
        from: user,
        revertCustomError: {
          customErrorName: 'MinBalanceNotMet',
          contract: mToken,
        },
      });
      // a claim of 999.5 leaves 1 mToken
      await claimFullRedemptionTest(params, id!, mTokens('999.5'), {
        from: user,
      });
    });

    it('a deposit in mTokens: each role that is missing in the mToken stops one step', async () => {
      const {
        params,
        fullRedemptionVault,
        mToken,
        roles,
        stableCoins,
        tokensReceiver,
        user,
        grant,
      } = await loadFixture(flaggedMTokenFixture);
      const notGreenlisted = { customErrorName: 'NotGreenlisted' };
      const minBalanceNotMet = {
        customErrorName: 'MinBalanceNotMet',
        contract: mToken,
      };

      // no service fee, so the vault holds only the deposit
      await setFrvServiceFeeWaivedTest(params, user, true);

      // 1. the deposit cannot arrive, the vault is not on the greenlist of the mToken
      await createFullRedemptionRequestTest(
        params,
        stableCoins.usdc,
        mToken,
        mTokens(50),
        { from: user, revertCustomError: notGreenlisted },
      );
      await grant(roles.greenlisted, fullRedemptionVault);

      // 50 mTokens. The deposit is 1 mToken, and 255 USDC are reserved for 51 mTokens
      const id = await createFullRedemptionRequestTest(
        params,
        stableCoins.usdc,
        mToken,
        mTokens(50),
        { from: user },
      );

      await mintToken(stableCoins.usdc, fullRedemptionVault, 255);
      await processFullRedemptionRequestTest(params, id!, RATE_5);
      await grant(roles.burn, fullRedemptionVault);

      // 2. a claim of 25 burns 0.5 mToken of the deposit and leaves 0.5 in the vault
      await claimFullRedemptionTest(params, id!, mTokens(25), {
        from: user,
        revertCustomError: minBalanceNotMet,
      });
      await grant(roles.minBalanceExempt, fullRedemptionVault);
      await claimFullRedemptionTest(params, id!, mTokens(25), { from: user });

      await increase(days(30) + 1);

      // 3. the 0.5 mToken that is left cannot go to the tokens receiver
      await reallocateFullRedemptionTest(params, id!, {
        revertCustomError: notGreenlisted,
      });
      await grant(roles.greenlisted, tokensReceiver);
      await reallocateFullRedemptionTest(params, id!, {
        revertCustomError: minBalanceNotMet,
      });
      await grant(roles.minBalanceExempt, tokensReceiver);
      await reallocateFullRedemptionTest(params, id!);
    });
  });

  describe('a long random run', () => {
    // a small generator with a fixed seed, so that a failure can be repeated
    const generator = (seed: number) => () => {
      seed = (seed * 1664525 + 1013904223) % 4294967296;
      return seed / 4294967296;
    };

    /**
     * Requests, claims and rate changes in four tokens, in a random order.
     * Every helper checks the balances of its step and the invariants.
     * At the end every request becomes final, and the vault must hold nothing
     * that an admin cannot withdraw
     * @returns how many steps of each kind ran
     */
    const run = async (seed: number, steps: number) => {
      const ctx = await load();
      const {
        params,
        timelockParams,
        fullRedemptionVault,
        stableCoins,
        mTBILL,
        user,
        otherUser,
      } = ctx;
      const random = generator(seed);
      const count = {
        created: 0,
        processed: 0,
        cancelled: 0,
        claims: 0,
        completed: 0,
        safeRateChanges: 0,
        rateChangesWithNoLimit: 0,
        reallocated: 0,
      };
      const pick = <T>(items: T[]) =>
        items[Math.floor(random() * items.length)];
      // a number of wei between `min` and `max`, with digits in every place
      const between = (min: BigNumber, max: BigNumber) =>
        min.add(
          max
            .sub(min)
            .mul(Math.floor(random() * 1e9))
            .div(1e9),
        );
      const scaled = (value: BigNumber, minBps: number, maxBps: number) =>
        value
          .mul(minBps + Math.floor(random() * (maxBps - minBps + 1)))
          .div(10_000);

      const paymentTokens = [
        stableCoins.usdc,
        stableCoins.dai,
        stableCoins.usdc6,
      ];
      const depositAssets = [...paymentTokens, mTBILL];
      const wallets = [user, otherUser];
      const byAddress = Object.fromEntries(
        wallets.map((wallet) => [wallet.address, wallet]),
      );
      const tokenOf = (address: string) =>
        paymentTokens.find((token) => token.address === address)!;

      const submitted: BigNumber[] = [];
      const processed: BigNumber[] = [];
      const remove = (list: BigNumber[], id: BigNumber) =>
        list.splice(
          list.findIndex((item) => item.eq(id)),
          1,
        );

      // sends more than the request can need at `rate`. What is not used stays free liquidity
      const fund = async (id: BigNumber, rate: BigNumberish) => {
        const request = await fullRedemptionVault.getRequest(id);
        const needed = request.remaining
          .add(request.depositLeft)
          .mul(rate)
          .div(parseUnits('1'));

        await mintToken(
          tokenOf(request.paymentToken),
          fullRedemptionVault,
          Math.ceil(Number(formatUnits(needed))) + 1,
        );
      };

      const create = async () => {
        const id = await createFullRedemptionRequestTest(
          params,
          pick(paymentTokens),
          pick(depositAssets),
          between(parseUnits('0.001'), mTokens(3000)),
          { from: pick(wallets) },
        );

        submitted.push(id!);
        count.created++;
      };

      const process = async () => {
        const id = pick(submitted);
        const rate = scaled(RATE_5, 9_700, 10_300).add(
          Math.floor(random() * 1e9),
        );

        await fund(id, rate);
        await processFullRedemptionRequestTest(params, id, rate);
        remove(submitted, id);
        processed.push(id);
        count.processed++;
      };

      const cancel = async (id: BigNumber) => {
        await cancelFullRedemptionRequestTest(params, id);
        remove(submitted, id);
        count.cancelled++;
      };

      const claim = async (id: BigNumber, all: boolean) => {
        const request = await fullRedemptionVault.getRequest(id);
        const wallet = byAddress[request.wallet];
        const smallest = parseUnits('1', 12);
        const amount =
          all || request.remaining.lte(smallest)
            ? request.remaining
            : between(smallest, request.remaining);

        await claimFullRedemptionTest(params, id, amount, {
          from: wallet,
          recipient:
            random() < 0.3
              ? wallets.find((other) => other !== wallet)
              : undefined,
        });

        count.claims++;

        if (amount.eq(request.remaining)) {
          remove(processed, id);
          count.completed++;
        }
      };

      const changeRate = async (withNoLimit: boolean) => {
        const id = pick(processed);
        const request = await fullRedemptionVault.getRequest(id);

        // a request with dust left can reserve nothing at a new rate
        if (request.remaining.lt(parseUnits('1', 13))) {
          return;
        }

        const rate = withNoLimit
          ? scaled(request.rate, 5_000, 20_000)
          : scaled(request.processedRate, 9_900, 10_100);

        await fund(id, rate);

        if (withNoLimit) {
          await adjustFullRedemptionRateTest(timelockParams, id, rate);
          count.rateChangesWithNoLimit++;
        } else {
          await safeAdjustFullRedemptionRateTest(params, id, rate);
          count.safeRateChanges++;
        }
      };

      for (let step = 0; step < steps; step++) {
        const choice = random();

        if (
          (choice < 0.22 && count.created < 16) ||
          (!submitted.length && !processed.length)
        ) {
          await create();
        } else if (choice < 0.42 && submitted.length) {
          await process();
        } else if (choice < 0.46 && submitted.length) {
          await cancel(pick(submitted));
        } else if (choice < 0.84 && processed.length) {
          await claim(pick(processed), random() < 0.12);
        } else if (choice < 0.95 && processed.length) {
          await changeRate(false);
        } else if (processed.length) {
          await changeRate(true);
        }
      }

      // four more requests, so that the end has requests to reallocate.
      // Two of them with a part claimed, two with nothing claimed
      for (let i = 0; i < 4; i++) {
        await create();
        await process();
      }
      for (const id of processed.slice(-2)) {
        const { remaining } = await fullRedemptionVault.getRequest(id);

        await claimFullRedemptionTest(params, id, remaining.div(3), {
          from: byAddress[(await fullRedemptionVault.getRequest(id)).wallet],
        });
        count.claims++;
      }

      // at the end every request becomes final
      await increase(days(31));

      for (const [index, id] of [...processed].entries()) {
        if (index % 2 === 0) {
          await claim(id, true);
        } else {
          await reallocateFullRedemptionTest(params, id);
          count.reallocated++;
        }
      }

      for (const id of [...submitted]) {
        await cancel(id);
      }

      for (const token of depositAssets) {
        expect(await fullRedemptionVault.held(token.address)).eq(0);

        const free = await fullRedemptionVault.freeLiquidity(token.address);
        const balance = await token.balanceOf(fullRedemptionVault.address);

        expect(free).eq(
          balance.mul(parseUnits('1', 18 - (await token.decimals()))),
        );

        if (balance.gt(0)) {
          await withdrawFullRedemptionTokenTest(params, token, balance);
        }

        expect(await token.balanceOf(fullRedemptionVault.address)).eq(0);
      }

      return count;
    };

    [20261126, 7, 424242].forEach((seed) => {
      it(`seed ${seed}: the invariants hold after every step, and nothing is left when all requests are final`, async function () {
        this.timeout(600_000);

        const count = await run(seed, 120);

        // the run is not empty, each kind of step ran
        expect(count.created).gte(8);
        expect(count.processed).gte(5);
        expect(count.claims).gte(30);
        expect(count.completed).gte(2);
        expect(count.safeRateChanges).gte(5);
        expect(count.rateChangesWithNoLimit).gte(1);
        expect(count.reallocated).gte(2);
      });
    });
  });
});
