import { loadFixture } from '@nomicfoundation/hardhat-network-helpers';
import {
  increase,
  setNextBlockTimestamp,
} from '@nomicfoundation/hardhat-network-helpers/dist/src/helpers/time';
import { days } from '@nomicfoundation/hardhat-network-helpers/dist/src/helpers/time/duration';
import { SignerWithAddress } from '@nomiclabs/hardhat-ethers/signers';
import { expect } from 'chai';
import { BigNumber, BigNumberish, constants } from 'ethers';
import { formatUnits, Interface, parseUnits } from 'ethers/lib/utils';

import { encodeFnSelector } from '../../helpers/utils';
import {
  FullRedemptionVault__factory,
  FullRedemptionVaultTest__factory,
} from '../../typechain-types';
import {
  NO_DELAY,
  acErrors,
  blackList,
  greenList,
  setupPermissionRole,
} from '../common/ac.helpers';
import {
  approveBase18,
  mintToken,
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
  setFrvBoundsTest,
  setFrvEnforceRequestUnicityTest,
  setFrvServiceFeeReceiverTest,
  setFrvServiceFeeWaivedTest,
  setFrvSettingTest,
  unpauseFullRedemptionRequestTest,
  withdrawFullRedemptionTokenTest,
} from '../common/full-redemption-vault.helpers';
import {
  addPaymentTokenTest,
  changeTokenFeeTest,
  removePaymentTokenTest,
  setTokensReceiverTest,
  setWaivedFeeAccountTest,
} from '../common/manageable-vault.helpers';
import {
  executeTimelockOperationTester,
  scheduleTimelockOperationTester,
} from '../common/timelock-manager.helpers';
import { initializeRv } from '../common/vault-initializer.helpers';
import { sanctionUser } from '../common/with-sanctions-list.helpers';

const CREATE_FN = encodeFnSelector(
  'createRequest(address,address,uint256,uint256)',
);
const PROCESS_FN = encodeFnSelector('processAtCustomRate(uint256,uint256)');
const CLAIM_FN = encodeFnSelector('claim(uint256,uint256,uint256)');

// All amounts and rates in this file are for the tests only.
// In the fixture 1 mToken is 5 USD, the deposit is 2%, the service fee is 4,000 USD,
// the claim period is 30 days, a pause of a request has no delay and an unpause waits one day.
const mTokens = (amount: number | string) => parseUnits(amount.toString());
const usd = mTokens;
const RATE_5 = parseUnits('5');

const TIMELOCK_REVERT = 'TimelockController: underlying transaction reverted';
const SOME_ADDRESS = '0x000000000000000000000000000000000000dEaD';

/**
 * The fixture with the params that the helpers take: `params` for a direct call,
 * `timelockParams` for a call through the timelock, `pauseParams` for the pause manager
 */
const loadVault = async () => {
  const fixture = await loadFixture(fullRedemptionVaultFixture);
  const {
    fullRedemptionVault,
    owner,
    timelockManager,
    timelock,
    accessControl,
    pauseManager,
    regularAccounts,
  } = fixture;
  const params = { fullRedemptionVault, owner };

  return {
    ...fixture,
    params,
    timelockParams: { ...params, timelockManager, timelock, accessControl },
    pauseParams: { pauseManager, owner },
    // accounts of the fixture that have no role and no tokens
    operator: regularAccounts[3],
    otherAccount: regularAccounts[4],
  };
};

type Ctx = Awaited<ReturnType<typeof loadVault>>;

/**
 * Creates a request of `wallet` for 1,000 mTokens and processes it at 5.00.
 * It reserves 5,000 USDC, or 4,950 DAI after the token fee of 1%.
 * A deposit in mTokens adds 2% to the reserved amount
 * @returns request id
 */
const createProcessedRequest = async (
  ctx: Ctx,
  opt?: {
    wallet?: SignerWithAddress;
    paymentToken?: 'usdc' | 'dai';
    depositAsset?: 'usdc' | 'dai' | 'mToken';
  },
) => {
  const { params, fullRedemptionVault, stableCoins, mTBILL, user } = ctx;
  const paymentToken = stableCoins[opt?.paymentToken ?? 'usdc'];
  const depositAsset = opt?.depositAsset ?? 'usdc';
  const reserved = opt?.paymentToken === 'dai' ? 4950 : 5000;

  const id = await createFullRedemptionRequestTest(
    params,
    paymentToken,
    depositAsset === 'mToken' ? mTBILL : stableCoins[depositAsset],
    mTokens(1000),
    { from: opt?.wallet ?? user },
  );

  await mintToken(
    paymentToken,
    fullRedemptionVault,
    depositAsset === 'mToken' ? reserved + reserved / 50 : reserved,
  );
  await processFullRedemptionRequestTest(params, id!, RATE_5);

  return id!;
};

/** `loadVault` with request 0 of `user`, a request of `createProcessedRequest` */
const loadProcessedRequestOf = async (
  paymentToken: 'usdc' | 'dai',
  depositAsset: 'usdc' | 'dai',
) => {
  // not a fixture of its own, because `loadFixture` cannot switch between two fixtures and back
  const ctx = await loadVault();

  await createProcessedRequest(ctx, { paymentToken, depositAsset });

  return ctx;
};

describe('FullRedemptionVault', function () {
  describe('deployment', () => {
    it('sets the initial values', async () => {
      const {
        fullRedemptionVault,
        redemptionVault,
        accessControl,
        mockedSanctionsList,
        mTBILL,
        serviceFeeReceiver,
      } = await loadFixture(fullRedemptionVaultFixture);

      expect(await fullRedemptionVault.accessControl()).eq(
        accessControl.address,
      );
      expect(await fullRedemptionVault.sanctionsList()).eq(
        mockedSanctionsList.address,
      );
      expect(await fullRedemptionVault.redemptionVault()).eq(
        redemptionVault.address,
      );
      expect(await fullRedemptionVault.mToken()).eq(mTBILL.address);
      expect(await fullRedemptionVault.serviceFeeReceiver()).eq(
        serviceFeeReceiver.address,
      );
      expect(await fullRedemptionVault.depositPercentageBps()).eq(
        FRV_TEST_SETTINGS.depositPercentageBps,
      );
      expect(await fullRedemptionVault.serviceFeeAmount()).eq(
        FRV_TEST_SETTINGS.serviceFeeAmount,
      );
      expect(await fullRedemptionVault.claimPeriod()).eq(
        FRV_TEST_SETTINGS.claimPeriod,
      );
      expect(await fullRedemptionVault.rateToleranceBps()).eq(
        FRV_TEST_SETTINGS.rateToleranceBps,
      );
      expect(await fullRedemptionVault.maxRateAdjustmentBps()).eq(
        FRV_TEST_SETTINGS.maxRateAdjustmentBps,
      );
      expect(await fullRedemptionVault.minRequestAmount()).eq(
        FRV_TEST_SETTINGS.minRequestAmount,
      );
      expect(await fullRedemptionVault.enforceRequestUnicity()).eq(
        FRV_TEST_SETTINGS.enforceRequestUnicity,
      );

      for (const setting of FRV_BOUNDED_SETTINGS) {
        const bounds = await fullRedemptionVault[`${setting}Bounds`]();
        const expected = FRV_TEST_SETTINGS[`${setting}Bounds`];

        expect(bounds.min, `minimum of ${setting}`).eq(expected.min);
        expect(bounds.max, `maximum of ${setting}`).eq(expected.max);
      }

      expect(await fullRedemptionVault.currentRequestId()).eq(0);
      expect(await fullRedemptionVault.greenlistEnabled()).eq(false);
    });

    it('a new vault accepts no payment token until an admin sets an allowance', async () => {
      const {
        owner,
        redemptionVault,
        accessControl,
        mockedSanctionsList,
        serviceFeeReceiver,
        stableCoins,
      } = await loadFixture(fullRedemptionVaultFixture);

      const vault = await new FullRedemptionVaultTest__factory(owner).deploy();
      await vault.initialize({
        ac: accessControl.address,
        sanctionsList: mockedSanctionsList.address,
        redemptionVault: redemptionVault.address,
        serviceFeeReceiver: serviceFeeReceiver.address,
        ...FRV_TEST_SETTINGS,
      });

      expect(await vault.tokenAllowance(stableCoins.usdc.address)).eq(0);
    });

    it('should fail: initialize a second time', async () => {
      const {
        fullRedemptionVault,
        redemptionVault,
        accessControl,
        mockedSanctionsList,
        serviceFeeReceiver,
      } = await loadFixture(fullRedemptionVaultFixture);

      await expect(
        fullRedemptionVault.initialize({
          ac: accessControl.address,
          sanctionsList: mockedSanctionsList.address,
          redemptionVault: redemptionVault.address,
          serviceFeeReceiver: serviceFeeReceiver.address,
          ...FRV_TEST_SETTINGS,
        }),
      ).revertedWith('Initializable: contract is already initialized');
    });

    it('should fail: initialize the implementation contract', async () => {
      const {
        owner,
        redemptionVault,
        accessControl,
        mockedSanctionsList,
        serviceFeeReceiver,
        fullRedemptionVault,
      } = await loadFixture(fullRedemptionVaultFixture);

      const implementation = await new FullRedemptionVault__factory(
        owner,
      ).deploy(
        await fullRedemptionVault.contractAdminRole(),
        await fullRedemptionVault.greenlistedRole(),
      );

      await expect(
        implementation.initialize({
          ac: accessControl.address,
          sanctionsList: mockedSanctionsList.address,
          redemptionVault: redemptionVault.address,
          serviceFeeReceiver: serviceFeeReceiver.address,
          ...FRV_TEST_SETTINGS,
        }),
      ).revertedWith('Initializable: contract is already initialized');
    });

    it('should fail: wrong addresses at initialization', async () => {
      const {
        owner,
        redemptionVault,
        accessControl,
        mockedSanctionsList,
        serviceFeeReceiver,
      } = await loadFixture(fullRedemptionVaultFixture);

      const params = {
        ac: accessControl.address,
        sanctionsList: mockedSanctionsList.address,
        redemptionVault: redemptionVault.address,
        serviceFeeReceiver: serviceFeeReceiver.address,
        ...FRV_TEST_SETTINGS,
      };

      const deploy = () => new FullRedemptionVaultTest__factory(owner).deploy();

      let vault = await deploy();
      await expect(
        vault.initialize({ ...params, ac: constants.AddressZero }),
      ).revertedWithCustomError(vault, 'InvalidAddress');

      vault = await deploy();
      await expect(
        vault.initialize({ ...params, redemptionVault: constants.AddressZero }),
      ).revertedWithCustomError(vault, 'InvalidAddress');

      vault = await deploy();
      await expect(
        vault.initialize({
          ...params,
          serviceFeeReceiver: constants.AddressZero,
        }),
      ).revertedWithCustomError(vault, 'InvalidAddress');

      // a receiver is needed also when the service fee is zero,
      // because an admin can set a fee later with no delay
      vault = await deploy();
      await expect(
        vault.initialize({
          ...params,
          serviceFeeReceiver: constants.AddressZero,
          serviceFeeAmount: 0,
        }),
      ).revertedWithCustomError(vault, 'InvalidAddress');

      // a service fee sent to the vault itself would become free liquidity
      vault = await deploy();
      await expect(
        vault.initialize({ ...params, serviceFeeReceiver: vault.address }),
      ).revertedWithCustomError(vault, 'InvalidAddress');
    });

    const initializeWith = async (
      settings: Partial<typeof FRV_TEST_SETTINGS>,
    ) => {
      const {
        owner,
        redemptionVault,
        accessControl,
        mockedSanctionsList,
        serviceFeeReceiver,
      } = await loadFixture(fullRedemptionVaultFixture);

      const vault = await new FullRedemptionVaultTest__factory(owner).deploy();

      return {
        vault,
        tx: vault.initialize({
          ac: accessControl.address,
          sanctionsList: mockedSanctionsList.address,
          redemptionVault: redemptionVault.address,
          serviceFeeReceiver: serviceFeeReceiver.address,
          ...FRV_TEST_SETTINGS,
          ...settings,
        }),
      };
    };

    for (const setting of [
      'depositPercentageBps',
      'rateToleranceBps',
      'maxRateAdjustmentBps',
    ] as const) {
      it(`should fail: ${setting} above 100% at initialization`, async () => {
        const { vault, tx } = await initializeWith({ [setting]: 10_001 });

        await expect(tx)
          .revertedWithCustomError(vault, 'InvalidFee')
          .withArgs(10_001);
      });

      it(`should fail: a maximum of ${setting} above 100% at initialization`, async () => {
        const { vault, tx } = await initializeWith({
          [`${setting}Bounds`]: { min: 0, max: 10_001 },
        });

        await expect(tx)
          .revertedWithCustomError(vault, 'InvalidFee')
          .withArgs(10_001);
      });
    }

    for (const setting of FRV_BOUNDED_SETTINGS) {
      it(`should fail: a minimum of ${setting} above its maximum at initialization`, async () => {
        const { vault, tx } = await initializeWith({
          [`${setting}Bounds`]: { min: 101, max: 100 },
        });

        await expect(tx)
          .revertedWithCustomError(vault, 'InvalidBounds')
          .withArgs(101, 100);
      });
    }

    it('a value outside its bounds is accepted at initialization', async () => {
      // as in the setters, the functions that use the value fail, not the deployment
      const { tx } = await initializeWith({
        depositPercentageBps: 600,
        depositPercentageBpsBounds: { min: 0, max: 500 },
      });

      await expect(tx).not.reverted;
    });
  });

  describe('createRequest()', () => {
    it('takes the deposit and the service fee and stores the request', async () => {
      const { fullRedemptionVault, owner, stableCoins, user } =
        await loadFixture(fullRedemptionVaultFixture);

      await createFullRedemptionRequestTest(
        { fullRedemptionVault, owner },
        stableCoins.usdc,
        stableCoins.usdc,
        mTokens(1000),
        { from: user },
      );

      // 1,000 mTokens x 5 USD = 5,000 USD. Deposit 2% = 100 USDC. Service fee 4,000 USDC
      const request = await fullRedemptionVault.getRequest(0);
      expect(request.depositLeft).eq(usd(100));
      expect(request.serviceFee).eq(usd(4000));
      expect(request.savedRate).eq(RATE_5);
      expect(request.feePercent).eq(0);
      expect(await stableCoins.usdc.balanceOf(fullRedemptionVault.address)).eq(
        parseUnits('4100', 8),
      );
    });

    it('the deposit asset can differ from the payment token', async () => {
      const { fullRedemptionVault, owner, stableCoins, user } =
        await loadFixture(fullRedemptionVaultFixture);

      await createFullRedemptionRequestTest(
        { fullRedemptionVault, owner },
        stableCoins.dai,
        stableCoins.usdc6,
        mTokens(1000),
        { from: user },
      );

      const request = await fullRedemptionVault.getRequest(0);
      // dai has a token fee of 1% in the linked RV
      expect(request.feePercent).eq(100);
      expect(await stableCoins.usdc6.balanceOf(fullRedemptionVault.address)).eq(
        parseUnits('4100', 6),
      );
      expect(await stableCoins.dai.balanceOf(fullRedemptionVault.address)).eq(
        0,
      );
    });

    it('rounds the deposit down to the decimals of the deposit asset', async () => {
      const { fullRedemptionVault, owner, stableCoins, user } =
        await loadFixture(fullRedemptionVaultFixture);

      // value 5.0000000005 USD, deposit 2% = 0.10000000001 USD
      await createFullRedemptionRequestTest(
        { fullRedemptionVault, owner },
        stableCoins.usdc6,
        stableCoins.usdc6,
        mTokens('1.0000000001'),
        { from: user },
      );

      expect((await fullRedemptionVault.getRequest(0)).depositLeft).eq(
        usd('0.1'),
      );
    });

    it('a wallet with a fee waiver in the RV gets a request with no token fee', async () => {
      const { fullRedemptionVault, redemptionVault, owner, stableCoins, user } =
        await loadFixture(fullRedemptionVaultFixture);

      await setWaivedFeeAccountTest(
        { vault: redemptionVault, owner },
        user.address,
        true,
      );

      await createFullRedemptionRequestTest(
        { fullRedemptionVault, owner },
        stableCoins.dai,
        stableCoins.dai,
        mTokens(1000),
        { from: user },
      );

      expect((await fullRedemptionVault.getRequest(0)).feePercent).eq(0);
    });

    it('a wallet can pass the exact amount as the maximum to pay', async () => {
      const { fullRedemptionVault, owner, stableCoins, user } =
        await loadFixture(fullRedemptionVaultFixture);

      await createFullRedemptionRequestTest(
        { fullRedemptionVault, owner },
        stableCoins.usdc,
        stableCoins.usdc,
        mTokens(1000),
        { from: user, maxPayAmount: usd(4100) },
      );
    });

    it('should fail: the deposit and the service fee are more than the maximum to pay', async () => {
      const {
        fullRedemptionVault,
        owner,
        stableCoins,
        user,
        mockedAggregatorMToken,
      } = await loadFixture(fullRedemptionVaultFixture);

      // the mToken price went up after the user signed, so the deposit is now 102 USDC
      await setRoundData({ mockedAggregator: mockedAggregatorMToken }, 5.1);

      await createFullRedemptionRequestTest(
        { fullRedemptionVault, owner },
        stableCoins.usdc,
        stableCoins.usdc,
        mTokens(1000),
        {
          from: user,
          maxPayAmount: usd(4100),
          revertCustomError: {
            customErrorName: 'MaxPayAmountExceeded',
            args: [usd(4100), usd(4102)],
          },
        },
      );
    });

    it('should fail: amount is zero', async () => {
      const { fullRedemptionVault, owner, stableCoins, user } =
        await loadFixture(fullRedemptionVaultFixture);

      await createFullRedemptionRequestTest(
        { fullRedemptionVault, owner },
        stableCoins.usdc,
        stableCoins.usdc,
        0,
        { from: user, revertCustomError: { customErrorName: 'InvalidAmount' } },
      );
    });

    it('should fail: the token fee of the payment token is 100% and the wallet has no fee waiver', async () => {
      const { fullRedemptionVault, redemptionVault, owner, stableCoins, user } =
        await loadFixture(fullRedemptionVaultFixture);
      const params = { fullRedemptionVault, owner };

      // with this fee nothing can be reserved, so the request could never be processed
      await changeTokenFeeTest(
        { vault: redemptionVault, owner },
        stableCoins.usdc.address,
        10_000,
      );

      await createFullRedemptionRequestTest(
        params,
        stableCoins.usdc,
        stableCoins.usdc,
        mTokens(1000),
        {
          from: user,
          revertCustomError: { customErrorName: 'InvalidFee', args: [10_000] },
        },
      );

      // a wallet with a fee waiver pays no token fee, so it can create the request
      await setWaivedFeeAccountTest(
        { vault: redemptionVault, owner },
        user.address,
        true,
      );
      await createFullRedemptionRequestTest(
        params,
        stableCoins.usdc,
        stableCoins.usdc,
        mTokens(1000),
        { from: user },
      );
    });

    it('should fail: the payment token is not a payment token of the RV', async () => {
      const { fullRedemptionVault, owner, stableCoins, user } =
        await loadFixture(fullRedemptionVaultFixture);

      await createFullRedemptionRequestTest(
        { fullRedemptionVault, owner },
        stableCoins.usdt,
        stableCoins.usdc,
        mTokens(1000),
        {
          from: user,
          revertCustomError: {
            customErrorName: 'UnknownPaymentToken',
            args: [stableCoins.usdt.address],
          },
        },
      );
    });

    it('should fail: the payment token is not stable', async () => {
      const { fullRedemptionVault, owner, stableCoins, otherCoins, user } =
        await loadFixture(fullRedemptionVaultFixture);

      await createFullRedemptionRequestTest(
        { fullRedemptionVault, owner },
        otherCoins.wbtc,
        stableCoins.usdc,
        mTokens(1000),
        {
          from: user,
          revertCustomError: {
            customErrorName: 'PaymentTokenNotStable',
            args: [otherCoins.wbtc.address],
          },
        },
      );
    });

    it('should fail: the deposit asset is not a stable payment token of the RV', async () => {
      const { fullRedemptionVault, owner, stableCoins, otherCoins, user } =
        await loadFixture(fullRedemptionVaultFixture);

      await createFullRedemptionRequestTest(
        { fullRedemptionVault, owner },
        stableCoins.usdc,
        stableCoins.usdt,
        mTokens(1000),
        {
          from: user,
          revertCustomError: { customErrorName: 'UnknownPaymentToken' },
        },
      );

      await createFullRedemptionRequestTest(
        { fullRedemptionVault, owner },
        stableCoins.usdc,
        otherCoins.wbtc,
        mTokens(1000),
        {
          from: user,
          revertCustomError: { customErrorName: 'PaymentTokenNotStable' },
        },
      );
    });

    it('should fail: the deposit asset has lost its peg', async () => {
      const { fullRedemptionVault, owner, stableCoins, user, daiAggregator } =
        await loadFixture(fullRedemptionVaultFixture);

      await setRoundData({ mockedAggregator: daiAggregator }, 0.95);

      await createFullRedemptionRequestTest(
        { fullRedemptionVault, owner },
        stableCoins.usdc,
        stableCoins.dai,
        mTokens(1000),
        { from: user, revertMessage: 'DF: feed is unhealthy' },
      );
    });

    it('should fail: the payment token has lost its peg', async () => {
      const { fullRedemptionVault, owner, stableCoins, user, daiAggregator } =
        await loadFixture(fullRedemptionVaultFixture);

      await setRoundData({ mockedAggregator: daiAggregator }, 0.95);

      await createFullRedemptionRequestTest(
        { fullRedemptionVault, owner },
        stableCoins.dai,
        stableCoins.usdc,
        mTokens(1000),
        { from: user, revertMessage: 'DF: feed is unhealthy' },
      );
    });

    it('should fail: the wallet did not approve the deposit asset', async () => {
      const { fullRedemptionVault, owner, stableCoins, regularAccounts } =
        await loadFixture(fullRedemptionVaultFixture);

      await mintToken(stableCoins.usdc, regularAccounts[2], 10_000);

      await createFullRedemptionRequestTest(
        { fullRedemptionVault, owner },
        stableCoins.usdc,
        stableCoins.usdc,
        mTokens(1000),
        {
          from: regularAccounts[2],
          revertMessage: 'ERC20: insufficient allowance',
        },
      );
    });

    it('greenlist on, the wallet is on the greenlist', async () => {
      const { fullRedemptionVault, owner, stableCoins, user, accessControl } =
        await loadFixture(fullRedemptionVaultFixture);

      await fullRedemptionVault.setGreenlistEnable(true);
      await greenList(
        { greenlistable: fullRedemptionVault, accessControl, owner },
        user,
      );

      await createFullRedemptionRequestTest(
        { fullRedemptionVault, owner },
        stableCoins.usdc,
        stableCoins.usdc,
        mTokens(1000),
        { from: user },
      );
    });

    it('should fail: greenlist on, the wallet is not on the greenlist', async () => {
      const { fullRedemptionVault, owner, stableCoins, user } =
        await loadFixture(fullRedemptionVaultFixture);

      await fullRedemptionVault.setGreenlistEnable(true);

      await createFullRedemptionRequestTest(
        { fullRedemptionVault, owner },
        stableCoins.usdc,
        stableCoins.usdc,
        mTokens(1000),
        {
          from: user,
          revertCustomError: { customErrorName: 'NotGreenlisted' },
        },
      );
    });

    it('should fail: the wallet is on the blacklist', async () => {
      const { fullRedemptionVault, owner, stableCoins, user, accessControl } =
        await loadFixture(fullRedemptionVaultFixture);

      await blackList(
        { blacklistable: fullRedemptionVault, accessControl, owner },
        user,
      );

      await createFullRedemptionRequestTest(
        { fullRedemptionVault, owner },
        stableCoins.usdc,
        stableCoins.usdc,
        mTokens(1000),
        { from: user, revertCustomError: acErrors.WMAC_BLACKLISTED },
      );
    });

    it('should fail: the wallet is on the sanctions list', async () => {
      const {
        fullRedemptionVault,
        owner,
        stableCoins,
        user,
        mockedSanctionsList,
      } = await loadFixture(fullRedemptionVaultFixture);

      await sanctionUser({ sanctionsList: mockedSanctionsList }, user);

      await createFullRedemptionRequestTest(
        { fullRedemptionVault, owner },
        stableCoins.usdc,
        stableCoins.usdc,
        mTokens(1000),
        { from: user, revertCustomError: { customErrorName: 'Sanctioned' } },
      );
    });

    it('should fail: request creation is paused', async () => {
      const { fullRedemptionVault, owner, stableCoins, user, pauseManager } =
        await loadFixture(fullRedemptionVaultFixture);

      await pauseVaultFn(
        { pauseManager, owner },
        fullRedemptionVault,
        CREATE_FN,
      );

      await createFullRedemptionRequestTest(
        { fullRedemptionVault, owner },
        stableCoins.usdc,
        stableCoins.usdc,
        mTokens(1000),
        { from: user, revertCustomError: { customErrorName: 'Paused' } },
      );
    });
  });

  describe('processAtCustomRate()', () => {
    it('reserves the liquidity and sets the rate and the deadline', async () => {
      const { fullRedemptionVault, owner, stableCoins, user } =
        await loadFixture(fullRedemptionVaultFixture);
      const params = { fullRedemptionVault, owner };

      await createFullRedemptionRequestTest(
        params,
        stableCoins.usdc,
        stableCoins.usdc,
        mTokens(1000),
        { from: user },
      );
      await mintToken(stableCoins.usdc, fullRedemptionVault, 5000);

      await processFullRedemptionRequestTest(params, 0, RATE_5);

      // 1,000 mTokens x 5 = 5,000 USDC
      expect((await fullRedemptionVault.getRequest(0)).reserved).eq(usd(5000));
      expect(
        await fullRedemptionVault.freeLiquidity(stableCoins.usdc.address),
      ).eq(0);
    });

    it('the token fee makes the reserved amount smaller', async () => {
      const { fullRedemptionVault, owner, stableCoins, user } =
        await loadFixture(fullRedemptionVaultFixture);
      const params = { fullRedemptionVault, owner };

      await createFullRedemptionRequestTest(
        params,
        stableCoins.dai,
        stableCoins.usdc,
        mTokens(1000),
        { from: user },
      );
      // Midas sends only the amount after the fee: 5,000 - 1% = 4,950
      await mintToken(stableCoins.dai, fullRedemptionVault, 4950);

      await processFullRedemptionRequestTest(params, 0, RATE_5);

      expect((await fullRedemptionVault.getRequest(0)).reserved).eq(usd(4950));
    });

    it('the rate can differ from the rate at creation', async () => {
      const { fullRedemptionVault, owner, stableCoins, user } =
        await loadFixture(fullRedemptionVaultFixture);
      const params = { fullRedemptionVault, owner };

      await createFullRedemptionRequestTest(
        params,
        stableCoins.usdc6,
        stableCoins.usdc6,
        mTokens(1000),
        { from: user },
      );
      await mintToken(stableCoins.usdc6, fullRedemptionVault, 10_000);

      await processFullRedemptionRequestTest(
        params,
        0,
        parseUnits('5.1234567891'),
      );

      // 5,123.4567891 rounded down to 6 decimals
      expect((await fullRedemptionVault.getRequest(0)).reserved).eq(
        usd('5123.456789'),
      );
    });

    it('should fail: the caller is not an admin', async () => {
      const { fullRedemptionVault, owner, stableCoins, user } =
        await loadFixture(fullRedemptionVaultFixture);
      const params = { fullRedemptionVault, owner };

      await createFullRedemptionRequestTest(
        params,
        stableCoins.usdc,
        stableCoins.usdc,
        mTokens(1000),
        { from: user },
      );
      await mintToken(stableCoins.usdc, fullRedemptionVault, 5000);

      await processFullRedemptionRequestTest(params, 0, RATE_5, {
        from: user,
        revertCustomError: acErrors.WMAC_HASNT_PERMISSION,
      });
    });

    it('should fail: the function is paused', async () => {
      const { fullRedemptionVault, owner, stableCoins, user, pauseManager } =
        await loadFixture(fullRedemptionVaultFixture);
      const params = { fullRedemptionVault, owner };

      await createFullRedemptionRequestTest(
        params,
        stableCoins.usdc,
        stableCoins.usdc,
        mTokens(1000),
        { from: user },
      );
      await mintToken(stableCoins.usdc, fullRedemptionVault, 5000);
      await pauseVaultFn(
        { pauseManager, owner },
        fullRedemptionVault,
        PROCESS_FN,
      );

      await processFullRedemptionRequestTest(params, 0, RATE_5, {
        revertCustomError: { customErrorName: 'Paused' },
      });
    });

    it('should fail: the wallet of the request is on the blacklist', async () => {
      const { fullRedemptionVault, owner, stableCoins, user, accessControl } =
        await loadFixture(fullRedemptionVaultFixture);
      const params = { fullRedemptionVault, owner };

      await createFullRedemptionRequestTest(
        params,
        stableCoins.usdc,
        stableCoins.usdc,
        mTokens(1000),
        { from: user },
      );
      await mintToken(stableCoins.usdc, fullRedemptionVault, 5000);
      await blackList(
        { blacklistable: fullRedemptionVault, accessControl, owner },
        user,
      );

      // the wallet cannot claim, so its claim period must not start
      await processFullRedemptionRequestTest(params, 0, RATE_5, {
        revertCustomError: acErrors.WMAC_BLACKLISTED,
      });
      await safeProcessFullRedemptionRequestsTest(params, [0], 'saved', {
        revertCustomError: acErrors.WMAC_BLACKLISTED,
      });
    });

    it('should fail: the wallet of the request is on the sanctions list', async () => {
      const {
        fullRedemptionVault,
        owner,
        stableCoins,
        user,
        mockedSanctionsList,
      } = await loadFixture(fullRedemptionVaultFixture);
      const params = { fullRedemptionVault, owner };

      await createFullRedemptionRequestTest(
        params,
        stableCoins.usdc,
        stableCoins.usdc,
        mTokens(1000),
        { from: user },
      );
      await mintToken(stableCoins.usdc, fullRedemptionVault, 5000);
      await sanctionUser({ sanctionsList: mockedSanctionsList }, user);

      await processFullRedemptionRequestTest(params, 0, RATE_5, {
        revertCustomError: { customErrorName: 'Sanctioned' },
      });
    });

    it('should fail: greenlist on, the wallet of the request is not on the greenlist', async () => {
      const { fullRedemptionVault, owner, stableCoins, user, accessControl } =
        await loadFixture(fullRedemptionVaultFixture);
      const params = { fullRedemptionVault, owner };

      await createFullRedemptionRequestTest(
        params,
        stableCoins.usdc,
        stableCoins.usdc,
        mTokens(1000),
        { from: user },
      );
      await mintToken(stableCoins.usdc, fullRedemptionVault, 5000);
      await fullRedemptionVault.setGreenlistEnable(true);

      await processFullRedemptionRequestTest(params, 0, RATE_5, {
        revertCustomError: { customErrorName: 'NotGreenlisted' },
      });

      await greenList(
        { greenlistable: fullRedemptionVault, accessControl, owner },
        user,
      );
      await processFullRedemptionRequestTest(params, 0, RATE_5);
    });

    it('should fail: the request does not exist', async () => {
      const { fullRedemptionVault, owner } = await loadFixture(
        fullRedemptionVaultFixture,
      );

      await processFullRedemptionRequestTest(
        { fullRedemptionVault, owner },
        0,
        RATE_5,
        {
          revertCustomError: {
            customErrorName: 'RequestNotExists',
            args: [0],
          },
        },
      );
    });

    it('should fail: the request is already processed', async () => {
      const { fullRedemptionVault, owner, stableCoins, user } =
        await loadFixture(fullRedemptionVaultFixture);
      const params = { fullRedemptionVault, owner };

      await createFullRedemptionRequestTest(
        params,
        stableCoins.usdc,
        stableCoins.usdc,
        mTokens(1000),
        { from: user },
      );
      await mintToken(stableCoins.usdc, fullRedemptionVault, 10_000);
      await processFullRedemptionRequestTest(params, 0, RATE_5);

      await processFullRedemptionRequestTest(params, 0, RATE_5, {
        revertCustomError: {
          customErrorName: 'UnexpectedRequestStatus',
          args: [0, FrvStatus.ReadyToClaim],
        },
      });
    });

    it('should fail: the rate is zero', async () => {
      const { fullRedemptionVault, owner, stableCoins, user } =
        await loadFixture(fullRedemptionVaultFixture);
      const params = { fullRedemptionVault, owner };

      await createFullRedemptionRequestTest(
        params,
        stableCoins.usdc,
        stableCoins.usdc,
        mTokens(1000),
        { from: user },
      );

      await processFullRedemptionRequestTest(params, 0, 0, {
        revertCustomError: { customErrorName: 'InvalidNewMTokenRate' },
      });
    });

    it('should fail: free liquidity is one unit less than needed', async () => {
      const { fullRedemptionVault, owner, stableCoins, user } =
        await loadFixture(fullRedemptionVaultFixture);
      const params = { fullRedemptionVault, owner };

      await createFullRedemptionRequestTest(
        params,
        stableCoins.usdc,
        stableCoins.dai,
        mTokens(1000),
        { from: user },
      );
      await stableCoins.usdc.mint(
        fullRedemptionVault.address,
        parseUnits('5000', 8).sub(1),
      );

      await processFullRedemptionRequestTest(params, 0, RATE_5, {
        revertCustomError: {
          customErrorName: 'InsufficientFreeLiquidity',
          args: [
            stableCoins.usdc.address,
            usd(5000).sub(parseUnits('1', 10)),
            usd(5000),
          ],
        },
      });

      await stableCoins.usdc.mint(fullRedemptionVault.address, 1);
      await processFullRedemptionRequestTest(params, 0, RATE_5);
    });

    it('should fail: a deposit and a service fee are not free liquidity', async () => {
      const { fullRedemptionVault, owner, stableCoins, user } =
        await loadFixture(fullRedemptionVaultFixture);
      const params = { fullRedemptionVault, owner };

      // FRV now holds 4,010 USDC of deposit and service fee. The request needs 500 USDC
      await createFullRedemptionRequestTest(
        params,
        stableCoins.usdc,
        stableCoins.usdc,
        mTokens(100),
        { from: user },
      );

      await processFullRedemptionRequestTest(params, 0, RATE_5, {
        revertCustomError: {
          customErrorName: 'InsufficientFreeLiquidity',
          args: [stableCoins.usdc.address, 0, usd(500)],
        },
      });
    });

    it('should fail: liquidity reserved for one request cannot be reserved again', async () => {
      const { fullRedemptionVault, owner, stableCoins, user, otherUser } =
        await loadFixture(fullRedemptionVaultFixture);
      const params = { fullRedemptionVault, owner };

      await createFullRedemptionRequestTest(
        params,
        stableCoins.usdc,
        stableCoins.dai,
        mTokens(1000),
        { from: user },
      );
      await createFullRedemptionRequestTest(
        params,
        stableCoins.usdc,
        stableCoins.dai,
        mTokens(1000),
        { from: otherUser },
      );
      await mintToken(stableCoins.usdc, fullRedemptionVault, 5000);

      await processFullRedemptionRequestTest(params, 0, RATE_5);

      await processFullRedemptionRequestTest(params, 1, RATE_5, {
        revertCustomError: {
          customErrorName: 'InsufficientFreeLiquidity',
          args: [stableCoins.usdc.address, 0, usd(5000)],
        },
      });
    });

    it('should fail: the payment token has lost its peg', async () => {
      const { fullRedemptionVault, owner, stableCoins, user, daiAggregator } =
        await loadFixture(fullRedemptionVaultFixture);
      const params = { fullRedemptionVault, owner };

      await createFullRedemptionRequestTest(
        params,
        stableCoins.dai,
        stableCoins.usdc,
        mTokens(1000),
        { from: user },
      );
      await mintToken(stableCoins.dai, fullRedemptionVault, 5000);
      await setRoundData({ mockedAggregator: daiAggregator }, 0.95);

      await processFullRedemptionRequestTest(params, 0, RATE_5, {
        revertMessage: 'DF: feed is unhealthy',
      });
    });

    it('should fail: the RV removed the payment token', async () => {
      const { fullRedemptionVault, redemptionVault, owner, stableCoins, user } =
        await loadFixture(fullRedemptionVaultFixture);
      const params = { fullRedemptionVault, owner };

      await createFullRedemptionRequestTest(
        params,
        stableCoins.usdc,
        stableCoins.dai,
        mTokens(1000),
        { from: user },
      );
      await mintToken(stableCoins.usdc, fullRedemptionVault, 5000);
      await removePaymentTokenTest(
        { vault: redemptionVault, owner },
        stableCoins.usdc,
      );

      await processFullRedemptionRequestTest(params, 0, RATE_5, {
        revertCustomError: { customErrorName: 'UnknownPaymentToken' },
      });
    });
  });

  describe('claim()', () => {
    // request 0 of `user`: 1,000 mTokens, 5,000 USDC reserved, deposit 100 USDC, service fee 4,000 USDC
    const loadProcessedRequest = () => loadProcessedRequestOf('usdc', 'usdc');

    it('burns mTokens and pays the share of the liquidity and of the deposit', async () => {
      const { params, user, fullRedemptionVault } =
        await loadProcessedRequest();

      const result = await claimFullRedemptionTest(params, 0, mTokens(250), {
        from: user,
      });

      // a quarter of the request: 1,250 USDC and 25 USDC of the deposit
      expect(result?.payout).eq(usd(1250));
      expect(result?.depositShare).eq(usd(25));

      // a partly claimed request keeps its status, the claimed amount is requested - remaining
      const request = await fullRedemptionVault.getRequest(0);
      expect(request.status).eq(FrvStatus.ReadyToClaim);
      expect(request.requested.sub(request.remaining)).eq(mTokens(250));
    });

    it('claim 25,000 of 400,000 mTokens at rate 1.00: pays 25,000 USDC and returns 500 USDC of the 8,000 USDC deposit', async () => {
      const {
        fullRedemptionVault,
        owner,
        stableCoins,
        user,
        mockedAggregatorMToken,
      } = await loadFixture(fullRedemptionVaultFixture);
      const params = { fullRedemptionVault, owner };

      await setRoundData({ mockedAggregator: mockedAggregatorMToken }, 1);
      await createFullRedemptionRequestTest(
        params,
        stableCoins.usdc,
        stableCoins.usdc,
        mTokens(400_000),
        { from: user },
      );
      await mintToken(stableCoins.usdc, fullRedemptionVault, 400_000);
      await processFullRedemptionRequestTest(params, 0, parseUnits('1'));

      const request = await fullRedemptionVault.getRequest(0);
      expect(request.reserved).eq(usd(400_000));
      expect(request.depositLeft).eq(usd(8000));

      const result = await claimFullRedemptionTest(params, 0, mTokens(25_000), {
        from: user,
      });

      expect(result?.payout).eq(usd(25_000));
      expect(result?.depositShare).eq(usd(500));
    });

    it('one claim for the full amount completes the request', async () => {
      const { params, user, fullRedemptionVault, stableCoins } =
        await loadProcessedRequest();

      const result = await claimFullRedemptionTest(params, 0, mTokens(1000), {
        from: user,
      });

      expect(result?.payout).eq(usd(5000));
      expect(result?.depositShare).eq(usd(100));
      expect((await fullRedemptionVault.getRequest(0)).status).eq(
        FrvStatus.Completed,
      );
      expect(await stableCoins.usdc.balanceOf(fullRedemptionVault.address)).eq(
        0,
      );
    });

    it('many claims with rounding pay exactly the reserved amount and the deposit, with no dust', async () => {
      const { fullRedemptionVault, owner, stableCoins, user } =
        await loadFixture(fullRedemptionVaultFixture);
      const params = { fullRedemptionVault, owner };

      await createFullRedemptionRequestTest(
        params,
        stableCoins.usdc6,
        stableCoins.dai,
        mTokens('1000.123456789123456789'),
        { from: user },
      );
      await mintToken(stableCoins.usdc6, fullRedemptionVault, 10_000);
      await processFullRedemptionRequestTest(
        params,
        0,
        parseUnits('5.033333333333333333'),
      );

      const { reserved, depositLeft } = await fullRedemptionVault.getRequest(0);
      let paid = constants.Zero;
      let depositReturned = constants.Zero;

      for (const amount of [
        mTokens('333.333333333333333333'),
        mTokens('0.000001'),
        mTokens('123.456789'),
        mTokens('500.000000000000000007'),
      ]) {
        const result = await claimFullRedemptionTest(params, 0, amount, {
          from: user,
        });
        paid = paid.add(result?.payout ?? 0);
        depositReturned = depositReturned.add(result?.depositShare ?? 0);
      }

      const { remaining } = await fullRedemptionVault.getRequest(0);
      const last = await claimFullRedemptionTest(params, 0, remaining, {
        from: user,
      });

      expect(paid.add(last?.payout ?? 0)).eq(reserved);
      expect(depositReturned.add(last?.depositShare ?? 0)).eq(depositLeft);
      expect(await stableCoins.dai.balanceOf(fullRedemptionVault.address)).eq(
        0,
      );
    });

    it('a claim after the deadline works and returns the deposit share', async () => {
      const { params, user } = await loadProcessedRequest();

      await increase(days(31));

      const result = await claimFullRedemptionTest(params, 0, mTokens(250), {
        from: user,
      });

      expect(result?.depositShare).eq(usd(25));
    });

    it('a claim reads nothing from the RV: it works after the RV removed the payment token and the price feeds became unhealthy', async () => {
      const {
        params,
        user,
        redemptionVault,
        owner,
        stableCoins,
        dataFeed,
        mTokenToUsdDataFeed,
        mockedAggregator,
        mockedAggregatorMToken,
      } = await loadProcessedRequest();

      await removePaymentTokenTest(
        { vault: redemptionVault, owner },
        stableCoins.usdc,
      );

      // the price of the payment token and the price of the mToken leave their ranges
      await setRoundData({ mockedAggregator }, 0.01);
      await setRoundData({ mockedAggregator: mockedAggregatorMToken }, 0.01);

      await expect(dataFeed.getDataInBase18()).revertedWith(
        'DF: feed is unhealthy',
      );
      await expect(mTokenToUsdDataFeed.getDataInBase18()).revertedWith(
        'DF: feed is unhealthy',
      );

      await claimFullRedemptionTest(params, 0, mTokens(1000), { from: user });
    });

    it('the claim pays at least the minimum the wallet gave', async () => {
      const { params, user } = await loadProcessedRequest();

      await claimFullRedemptionTest(params, 0, mTokens(250), {
        from: user,
        minReceiveAmount: usd(1250),
      });
    });

    it('should fail: the payout is less than the minimum', async () => {
      const { params, user } = await loadProcessedRequest();

      await claimFullRedemptionTest(params, 0, mTokens(250), {
        from: user,
        minReceiveAmount: usd(1250).add(1),
        revertCustomError: {
          customErrorName: 'SlippageExceeded',
          args: [usd(1250).add(1), usd(1250)],
        },
      });
    });

    it('should fail: the caller is not the wallet of the request', async () => {
      const { params, otherUser, owner } = await loadProcessedRequest();

      await claimFullRedemptionTest(params, 0, mTokens(250), {
        from: otherUser,
        revertCustomError: {
          customErrorName: 'NotRequestWallet',
          args: [0, otherUser.address],
        },
      });

      // an admin cannot claim either
      await claimFullRedemptionTest(params, 0, mTokens(250), {
        from: owner,
        revertCustomError: { customErrorName: 'NotRequestWallet' },
      });
    });

    it('should fail: no payout without the burn', async () => {
      const { params, user, mTBILL, otherUser } = await loadProcessedRequest();

      // the wallet keeps less mTokens than it claims
      await mTBILL
        .connect(user)
        .transfer(
          otherUser.address,
          (await mTBILL.balanceOf(user.address)).sub(mTokens(249)),
        );

      await claimFullRedemptionTest(params, 0, mTokens(250), {
        from: user,
        revertMessage: 'ERC20: burn amount exceeds balance',
      });
    });

    it('should fail: the claim is larger than the remaining amount', async () => {
      const { params, user } = await loadProcessedRequest();

      await claimFullRedemptionTest(params, 0, mTokens(400), { from: user });

      await claimFullRedemptionTest(params, 0, mTokens(600).add(1), {
        from: user,
        revertCustomError: {
          customErrorName: 'AmountExceedsRemaining',
          args: [mTokens(600).add(1), mTokens(600)],
        },
      });
    });

    it('should fail: amount is zero', async () => {
      const { params, user } = await loadProcessedRequest();

      await claimFullRedemptionTest(params, 0, 0, {
        from: user,
        revertCustomError: { customErrorName: 'InvalidAmount' },
      });
    });

    it('should fail: the claim is so small that the payout rounds down to zero', async () => {
      const { params, user } = await loadProcessedRequest();

      // 0.000000001 mTokens x 5 = 0.000000005 USDC, less than one unit of a token with 8 decimals
      await claimFullRedemptionTest(params, 0, mTokens('0.000000001'), {
        from: user,
        revertCustomError: { customErrorName: 'InvalidAmount' },
      });

      // 0.000000002 mTokens x 5 = 0.00000001 USDC, exactly one unit
      await claimFullRedemptionTest(params, 0, mTokens('0.000000002'), {
        from: user,
      });
    });

    it('should fail: the request does not exist', async () => {
      const { params, user } = await loadProcessedRequest();

      await claimFullRedemptionTest(params, 1, mTokens(250), {
        from: user,
        revertCustomError: { customErrorName: 'RequestNotExists', args: [1] },
      });
    });

    it('should fail: the request is not processed', async () => {
      const { fullRedemptionVault, owner, stableCoins, user } =
        await loadFixture(fullRedemptionVaultFixture);
      const params = { fullRedemptionVault, owner };

      await createFullRedemptionRequestTest(
        params,
        stableCoins.usdc,
        stableCoins.usdc,
        mTokens(1000),
        { from: user },
      );

      await claimFullRedemptionTest(params, 0, mTokens(250), {
        from: user,
        revertCustomError: {
          customErrorName: 'UnexpectedRequestStatus',
          args: [0, FrvStatus.Submitted],
        },
      });
    });

    it('should fail: the wallet is on the blacklist', async () => {
      const { params, user, fullRedemptionVault, accessControl, owner } =
        await loadProcessedRequest();

      await blackList(
        { blacklistable: fullRedemptionVault, accessControl, owner },
        user,
      );

      // an amount of zero never reaches the burn. The mToken has the same
      // blacklist error in its burn, so only this way the check of the vault is tested
      await claimFullRedemptionTest(params, 0, 0, {
        from: user,
        revertCustomError: acErrors.WMAC_BLACKLISTED,
      });
    });

    it('should fail: the wallet is on the sanctions list', async () => {
      const { params, user, mockedSanctionsList } =
        await loadProcessedRequest();

      await sanctionUser({ sanctionsList: mockedSanctionsList }, user);

      await claimFullRedemptionTest(params, 0, mTokens(250), {
        from: user,
        revertCustomError: { customErrorName: 'Sanctioned' },
      });
    });

    it('should fail: greenlist on, the wallet is not on the greenlist', async () => {
      const { params, user, fullRedemptionVault } =
        await loadProcessedRequest();

      await fullRedemptionVault.setGreenlistEnable(true);

      await claimFullRedemptionTest(params, 0, mTokens(250), {
        from: user,
        revertCustomError: { customErrorName: 'NotGreenlisted' },
      });
    });

    it('one form of claim is paused, the other form still works', async () => {
      const { params, pauseParams, fullRedemptionVault, user, otherUser } =
        await loadProcessedRequest();

      await pauseVaultFn(pauseParams, fullRedemptionVault, CLAIM_FN);

      await claimFullRedemptionTest(params, 0, mTokens(250), {
        from: user,
        revertCustomError: { customErrorName: 'Paused' },
      });
      await claimFullRedemptionTest(params, 0, mTokens(250), {
        from: user,
        recipient: otherUser,
      });
    });
  });

  describe('reallocate()', () => {
    // request 0 of `user`: 1,000 mTokens, 4,950 DAI reserved, deposit 100 USDC, service fee 4,000 USDC
    const loadProcessedRequest = () => loadProcessedRequestOf('dai', 'usdc');

    it('after the deadline, sends the liquidity and the deposit to the tokens receiver and the service fee to its receiver', async () => {
      const {
        params,
        stableCoins,
        tokensReceiver,
        serviceFeeReceiver,
        fullRedemptionVault,
      } = await loadProcessedRequest();

      await increase(days(30) + 1);
      await reallocateFullRedemptionTest(params, 0);

      expect(await stableCoins.dai.balanceOf(tokensReceiver.address)).eq(
        parseUnits('4950', 9),
      );
      expect(await stableCoins.usdc.balanceOf(tokensReceiver.address)).eq(
        parseUnits('100', 8),
      );
      expect(await stableCoins.usdc.balanceOf(serviceFeeReceiver.address)).eq(
        parseUnits('4000', 8),
      );
      expect(await stableCoins.dai.balanceOf(fullRedemptionVault.address)).eq(
        0,
      );
      expect(await stableCoins.usdc.balanceOf(fullRedemptionVault.address)).eq(
        0,
      );
    });

    it('after a partial claim, takes only what is left', async () => {
      const { params, user, stableCoins, tokensReceiver } =
        await loadProcessedRequest();

      await claimFullRedemptionTest(params, 0, mTokens(400), { from: user });
      await increase(days(31));
      await reallocateFullRedemptionTest(params, 0);

      // 60% is left: 2,970 DAI and 60 USDC of the deposit
      expect(await stableCoins.dai.balanceOf(tokensReceiver.address)).eq(
        parseUnits('2970', 9),
      );
      expect(await stableCoins.usdc.balanceOf(tokensReceiver.address)).eq(
        parseUnits('60', 8),
      );
    });

    it('uses the tokens receiver that the RV has at the time of the call', async () => {
      const { params, redemptionVault, owner, regularAccounts, stableCoins } =
        await loadProcessedRequest();

      await setTokensReceiverTest(
        { vault: redemptionVault, owner },
        regularAccounts[3].address,
      );
      await increase(days(31));
      await reallocateFullRedemptionTest(params, 0);

      expect(await stableCoins.dai.balanceOf(regularAccounts[3].address)).eq(
        parseUnits('4950', 9),
      );
    });

    it('should fail: the deadline has not passed', async () => {
      const { params, fullRedemptionVault } = await loadProcessedRequest();

      const { deadline } = await fullRedemptionVault.getRequest(0);

      const revertCustomError = {
        customErrorName: 'DeadlineNotPassed',
        args: [0, deadline],
      };

      await increase(days(29));
      await reallocateFullRedemptionTest(params, 0, { revertCustomError });

      // in the second of the deadline itself Midas cannot reallocate yet
      await setNextBlockTimestamp(deadline);
      await reallocateFullRedemptionTest(params, 0, { revertCustomError });

      await setNextBlockTimestamp(deadline.add(1));
      await reallocateFullRedemptionTest(params, 0);
    });

    it('should fail: the caller is not an admin', async () => {
      const { params, user } = await loadProcessedRequest();

      await increase(days(31));

      await reallocateFullRedemptionTest(params, 0, {
        from: user,
        revertCustomError: acErrors.WMAC_HASNT_PERMISSION,
      });
    });

    it('should fail: the request does not exist', async () => {
      const { params } = await loadProcessedRequest();

      await reallocateFullRedemptionTest(params, 1, {
        revertCustomError: { customErrorName: 'RequestNotExists', args: [1] },
      });
    });

    it('should fail: the request is not processed', async () => {
      const { fullRedemptionVault, owner, stableCoins, user } =
        await loadFixture(fullRedemptionVaultFixture);
      const params = { fullRedemptionVault, owner };

      await createFullRedemptionRequestTest(
        params,
        stableCoins.usdc,
        stableCoins.usdc,
        mTokens(1000),
        { from: user },
      );
      await increase(days(31));

      await reallocateFullRedemptionTest(params, 0, {
        revertCustomError: {
          customErrorName: 'UnexpectedRequestStatus',
          args: [0, FrvStatus.Submitted],
        },
      });
    });
  });

  describe('withdrawToken()', () => {
    it('sends free liquidity to the tokens receiver of the RV', async () => {
      const { fullRedemptionVault, owner, stableCoins } = await loadFixture(
        fullRedemptionVaultFixture,
      );

      await mintToken(stableCoins.usdc, fullRedemptionVault, 5000);

      await withdrawFullRedemptionTokenTest(
        { fullRedemptionVault, owner },
        stableCoins.usdc,
        parseUnits('5000', 8),
      );
    });

    it('should fail: an admin cannot withdraw reserved liquidity, a deposit or a service fee', async () => {
      const { fullRedemptionVault, owner, stableCoins, user } =
        await loadFixture(fullRedemptionVaultFixture);
      const params = { fullRedemptionVault, owner };

      await createFullRedemptionRequestTest(
        params,
        stableCoins.usdc,
        stableCoins.usdc,
        mTokens(1000),
        { from: user },
      );

      // FRV holds 4,100 USDC of deposit and service fee, and no free liquidity
      await withdrawFullRedemptionTokenTest(params, stableCoins.usdc, 1, {
        revertCustomError: {
          customErrorName: 'InsufficientFreeLiquidity',
          args: [stableCoins.usdc.address, 0, parseUnits('1', 10)],
        },
      });

      // Midas sends 5,000 USDC for the request and 7 USDC too much
      await mintToken(stableCoins.usdc, fullRedemptionVault, 5007);
      await processFullRedemptionRequestTest(params, 0, RATE_5);

      await withdrawFullRedemptionTokenTest(
        params,
        stableCoins.usdc,
        parseUnits('7', 8).add(1),
        {
          revertCustomError: { customErrorName: 'InsufficientFreeLiquidity' },
        },
      );

      await withdrawFullRedemptionTokenTest(
        params,
        stableCoins.usdc,
        parseUnits('7', 8),
      );

      expect(await stableCoins.usdc.balanceOf(fullRedemptionVault.address)).eq(
        parseUnits('9100', 8),
      );
    });

    it('should fail: one unit more than the free liquidity of a token with 18 decimals', async () => {
      const { fullRedemptionVault, owner, mTBILL } = await loadFixture(
        fullRedemptionVaultFixture,
      );
      const params = { fullRedemptionVault, owner };

      await mintToken(mTBILL, fullRedemptionVault, 5);

      await withdrawFullRedemptionTokenTest(params, mTBILL, mTokens(5).add(1), {
        revertCustomError: {
          customErrorName: 'InsufficientFreeLiquidity',
          args: [mTBILL.address, mTokens(5), mTokens(5).add(1)],
        },
      });

      await withdrawFullRedemptionTokenTest(params, mTBILL, mTokens(5));
    });

    it('should fail: the caller is not an admin', async () => {
      const { fullRedemptionVault, owner, stableCoins, user } =
        await loadFixture(fullRedemptionVaultFixture);

      await mintToken(stableCoins.usdc, fullRedemptionVault, 5000);

      await withdrawFullRedemptionTokenTest(
        { fullRedemptionVault, owner },
        stableCoins.usdc,
        1,
        { from: user, revertCustomError: acErrors.WMAC_HASNT_PERMISSION },
      );
    });
  });

  describe('invariants over the life of several requests', () => {
    it('the balance covers what requests hold, and `held` is the sum over the requests', async () => {
      const { fullRedemptionVault, owner, stableCoins, user, otherUser } =
        await loadFixture(fullRedemptionVaultFixture);
      const params = { fullRedemptionVault, owner };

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
        stableCoins.dai,
        mTokens('777.777'),
        { from: otherUser },
      );
      await createFullRedemptionRequestTest(
        params,
        stableCoins.dai,
        stableCoins.usdc,
        mTokens(2500),
        { from: user },
      );

      await mintToken(stableCoins.usdc, fullRedemptionVault, 20_000);
      await mintToken(stableCoins.dai, fullRedemptionVault, 20_000);

      await processFullRedemptionRequestTest(params, 0, RATE_5);
      await processFullRedemptionRequestTest(params, 2, parseUnits('5.01'));
      await claimFullRedemptionTest(params, 0, mTokens(300), { from: user });
      await processFullRedemptionRequestTest(params, 1, parseUnits('4.99'));
      await claimFullRedemptionTest(params, 1, mTokens('777.777'), {
        from: otherUser,
      });
      await claimFullRedemptionTest(params, 2, mTokens('0.5'), { from: user });

      await increase(days(31));

      await reallocateFullRedemptionTest(params, 2);
      await claimFullRedemptionTest(params, 0, mTokens(700), { from: user });

      // all three requests are final: nothing is held, the rest is free liquidity
      for (const token of [stableCoins.usdc, stableCoins.dai]) {
        expect(await fullRedemptionVault.held(token.address)).eq(0);
      }
    });

    it('two requests in one token: each wallet gets only the liquidity of its own request', async () => {
      const { fullRedemptionVault, owner, stableCoins, user, otherUser } =
        await loadFixture(fullRedemptionVaultFixture);
      const params = { fullRedemptionVault, owner };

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
        mTokens(2000),
        { from: otherUser },
      );
      await mintToken(stableCoins.usdc, fullRedemptionVault, 15_000);
      await processFullRedemptionRequestTest(params, 0, RATE_5);
      await processFullRedemptionRequestTest(params, 1, RATE_5);

      const first = await claimFullRedemptionTest(params, 0, mTokens(1000), {
        from: user,
      });
      expect(first?.payout).eq(usd(5000));

      // request 0 is paid in full. Request 1 still has all of its liquidity
      expect((await fullRedemptionVault.getRequest(1)).reserved).eq(
        usd(10_000),
      );

      const second = await claimFullRedemptionTest(params, 1, mTokens(2000), {
        from: otherUser,
      });
      expect(second?.payout).eq(usd(10_000));
    });

    it('a final request accepts no call', async () => {
      const { fullRedemptionVault, owner, stableCoins, user, otherUser } =
        await loadFixture(fullRedemptionVaultFixture);
      const params = { fullRedemptionVault, owner };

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
        mTokens(1000),
        { from: otherUser },
      );
      await mintToken(stableCoins.usdc, fullRedemptionVault, 20_000);
      await processFullRedemptionRequestTest(params, 0, RATE_5);
      await processFullRedemptionRequestTest(params, 1, RATE_5);

      await createFullRedemptionRequestTest(
        params,
        stableCoins.usdc,
        stableCoins.usdc,
        mTokens(1000),
        { from: user },
      );
      await cancelFullRedemptionRequestTest(params, 2);

      await claimFullRedemptionTest(params, 0, mTokens(1000), { from: user });
      await increase(days(31));
      await reallocateFullRedemptionTest(params, 1);

      const cases = [
        { id: 0, wallet: user, status: FrvStatus.Completed },
        { id: 1, wallet: otherUser, status: FrvStatus.Reallocated },
        { id: 2, wallet: user, status: FrvStatus.Canceled },
      ];

      for (const { id, wallet, status } of cases) {
        const revertCustomError = {
          customErrorName: 'UnexpectedRequestStatus',
          args: [id, status],
        };

        await claimFullRedemptionTest(params, id, 1, {
          from: wallet,
          revertCustomError,
        });
        await claimFullRedemptionTest(params, id, 1, {
          from: wallet,
          recipient: owner,
          revertCustomError,
        });
        await processFullRedemptionRequestTest(params, id, RATE_5, {
          revertCustomError,
        });
        await safeProcessFullRedemptionRequestsTest(params, [id], 'saved', {
          revertCustomError,
        });
        await safeProcessFullRedemptionRequestsTest(params, [id], RATE_5, {
          revertCustomError,
        });
        await safeAdjustFullRedemptionRateTest(params, id, RATE_5, {
          revertCustomError,
        });
        await reallocateFullRedemptionTest(params, id, { revertCustomError });
        await cancelFullRedemptionRequestTest(params, id, {
          revertCustomError,
        });
        await pauseFullRedemptionRequestTest(params, id, {
          revertCustomError,
        });
        await extendFullRedemptionDeadlineTest(
          params,
          id,
          constants.MaxUint256,
          { revertCustomError },
        );

        expect((await fullRedemptionVault.getRequest(id)).status).eq(status);
      }
    });

    it('the balance covers what requests hold, with a deposit in mTokens, a rate change, a cancel and a pause', async () => {
      const {
        fullRedemptionVault,
        owner,
        stableCoins,
        mTBILL,
        user,
        otherUser,
        customRecipient,
      } = await loadFixture(fullRedemptionVaultFixture);
      const params = { fullRedemptionVault, owner };

      await createFullRedemptionRequestTest(
        params,
        stableCoins.usdc,
        mTBILL,
        mTokens(1000),
        { from: user },
      );
      await createFullRedemptionRequestTest(
        params,
        stableCoins.dai,
        stableCoins.usdc,
        mTokens(500),
        { from: otherUser },
      );
      await createFullRedemptionRequestTest(
        params,
        stableCoins.usdc,
        mTBILL,
        mTokens('2000.5'),
        { from: otherUser },
      );

      await mintToken(stableCoins.usdc, fullRedemptionVault, 6000);
      await mintToken(stableCoins.dai, fullRedemptionVault, 3000);

      await safeProcessFullRedemptionRequestsTest(params, [0, 1], 'saved');
      await cancelFullRedemptionRequestTest(params, 2);

      await claimFullRedemptionTest(params, 0, mTokens(300), { from: user });
      await safeAdjustFullRedemptionRateTest(params, 0, parseUnits('5.04'));
      await claimFullRedemptionTest(params, 1, mTokens(500), {
        from: otherUser,
        recipient: customRecipient,
      });
      await claimFullRedemptionTest(params, 0, mTokens('0.5'), { from: user });
      await safeAdjustFullRedemptionRateTest(params, 0, parseUnits('4.96'));

      await pauseFullRedemptionRequestTest(params, 0);
      await increase(days(30) + 1);
      await reallocateFullRedemptionTest(params, 0);

      // all three requests are final: nothing is held
      for (const token of [stableCoins.usdc, stableCoins.dai, mTBILL]) {
        expect(await fullRedemptionVault.held(token.address)).eq(0);
      }
    });
  });

  describe('createRequest() with a deposit in mTokens', () => {
    it('the deposit is a share of the requested mTokens, the service fee is converted at the mToken rate', async () => {
      const { fullRedemptionVault, owner, stableCoins, mTBILL, user } =
        await loadFixture(fullRedemptionVaultFixture);

      await createFullRedemptionRequestTest(
        { fullRedemptionVault, owner },
        stableCoins.usdc,
        mTBILL,
        mTokens(1000),
        { from: user },
      );

      // deposit: 2% of 1,000 mTokens. Service fee: 4,000 USD / 5 USD
      const request = await fullRedemptionVault.getRequest(0);
      expect(request.depositLeft).eq(mTokens(20));
      expect(request.serviceFee).eq(mTokens(800));
      expect(await mTBILL.balanceOf(fullRedemptionVault.address)).eq(
        mTokens(820),
      );
    });

    it('should fail: the mToken price went down, the service fee in mTokens is more than the maximum to pay', async () => {
      const {
        fullRedemptionVault,
        owner,
        stableCoins,
        mTBILL,
        user,
        mockedAggregatorMToken,
      } = await loadFixture(fullRedemptionVaultFixture);

      await setRoundData({ mockedAggregator: mockedAggregatorMToken }, 4.9);

      await createFullRedemptionRequestTest(
        { fullRedemptionVault, owner },
        stableCoins.usdc,
        mTBILL,
        mTokens(1000),
        {
          from: user,
          maxPayAmount: mTokens(820),
          revertCustomError: {
            customErrorName: 'MaxPayAmountExceeded',
            args: [
              mTokens(820),
              mTokens(20).add(
                usd(4000).mul(parseUnits('1')).div(parseUnits('4.9')),
              ),
            ],
          },
        },
      );
    });

    it('should fail: the wallet did not approve mTokens', async () => {
      const {
        fullRedemptionVault,
        owner,
        stableCoins,
        mTBILL,
        regularAccounts,
      } = await loadFixture(fullRedemptionVaultFixture);

      await mintToken(mTBILL, regularAccounts[2], 10_000);

      await createFullRedemptionRequestTest(
        { fullRedemptionVault, owner },
        stableCoins.usdc,
        mTBILL,
        mTokens(1000),
        {
          from: regularAccounts[2],
          revertMessage: 'ERC20: insufficient allowance',
        },
      );
    });
  });

  describe('safe process functions', () => {
    // requests 0 and 1: 1,000 mTokens each, paid in USDC. FRV has 20,000 USDC of free liquidity
    const loadTwoRequests = async (secondSavedRate = 5) => {
      const fixture = await loadFixture(fullRedemptionVaultFixture);
      const {
        fullRedemptionVault,
        owner,
        stableCoins,
        user,
        otherUser,
        mockedAggregatorMToken,
      } = fixture;
      const params = { fullRedemptionVault, owner };

      await createFullRedemptionRequestTest(
        params,
        stableCoins.usdc,
        stableCoins.dai,
        mTokens(1000),
        { from: user },
      );
      await setRoundData(
        { mockedAggregator: mockedAggregatorMToken },
        secondSavedRate,
      );
      await createFullRedemptionRequestTest(
        params,
        stableCoins.usdc,
        stableCoins.dai,
        mTokens(1000),
        { from: otherUser },
      );
      await mintToken(stableCoins.usdc, fullRedemptionVault, 20_000);

      return { ...fixture, params };
    };

    it('safeProcessAtSavedRateBulk uses the rate of each request at its creation', async () => {
      const { params, fullRedemptionVault, mockedAggregatorMToken } =
        await loadTwoRequests(5.1);

      // the price now does not matter
      await setRoundData({ mockedAggregator: mockedAggregatorMToken }, 7);

      await safeProcessFullRedemptionRequestsTest(params, [0, 1], 'saved');

      expect((await fullRedemptionVault.getRequest(0)).reserved).eq(usd(5000));
      expect((await fullRedemptionVault.getRequest(1)).reserved).eq(usd(5100));
    });

    it('safeProcessAtCurrentRateBulk uses the rate of the data feed', async () => {
      const { params, fullRedemptionVault, mockedAggregatorMToken } =
        await loadTwoRequests();

      // 4% more than the saved rate. The tolerance of the tests is 5%
      await setRoundData({ mockedAggregator: mockedAggregatorMToken }, 5.2);

      await safeProcessFullRedemptionRequestsTest(params, [0, 1], 'current');

      expect((await fullRedemptionVault.getRequest(0)).reserved).eq(usd(5200));
      expect((await fullRedemptionVault.getRequest(1)).reserved).eq(usd(5200));
    });

    it('safeProcessAtCustomRateBulk processes every request of the list at the given rate', async () => {
      const { params, fullRedemptionVault } = await loadTwoRequests();

      // 5% more than the saved rate, the edge of the tolerance
      await safeProcessFullRedemptionRequestsTest(
        params,
        [1, 0],
        parseUnits('5.25'),
      );

      expect((await fullRedemptionVault.getRequest(1)).reserved).eq(usd(5250));
      expect((await fullRedemptionVault.getRequest(0)).reserved).eq(usd(5250));
    });

    it('processAtCustomRate has no tolerance check', async () => {
      const { params, fullRedemptionVault } = await loadTwoRequests();

      await processFullRedemptionRequestTest(params, 0, parseUnits('10'));

      expect((await fullRedemptionVault.getRequest(0)).reserved).eq(
        usd(10_000),
      );
    });

    it('a request with a deposit in mTokens reserves payment tokens for the deposit too', async () => {
      const { fullRedemptionVault, owner, stableCoins, mTBILL, user } =
        await loadFixture(fullRedemptionVaultFixture);
      const params = { fullRedemptionVault, owner };

      await createFullRedemptionRequestTest(
        params,
        stableCoins.usdc,
        mTBILL,
        mTokens(1000),
        { from: user },
      );
      await mintToken(stableCoins.usdc, fullRedemptionVault, 5100);

      await safeProcessFullRedemptionRequestsTest(params, [0], 'saved');

      // (1,000 requested + 20 of deposit) x 5
      expect((await fullRedemptionVault.getRequest(0)).reserved).eq(usd(5100));
      expect(
        await fullRedemptionVault.freeLiquidity(stableCoins.usdc.address),
      ).eq(0);
    });

    it('should fail: a custom rate is outside the tolerance', async () => {
      const { params } = await loadTwoRequests();

      await safeProcessFullRedemptionRequestsTest(
        params,
        [0, 1],
        parseUnits('5.26'),
        {
          revertCustomError: {
            customErrorName: 'PriceVariationExceeded',
            args: [520, 500],
          },
        },
      );
      await safeProcessFullRedemptionRequestsTest(
        params,
        [0],
        parseUnits('4.7'),
        {
          revertCustomError: {
            customErrorName: 'PriceVariationExceeded',
            args: [600, 500],
          },
        },
      );
    });

    it('should fail: the current rate is outside the tolerance', async () => {
      const { params, mockedAggregatorMToken } = await loadTwoRequests();

      await setRoundData({ mockedAggregator: mockedAggregatorMToken }, 5.3);

      await safeProcessFullRedemptionRequestsTest(params, [0, 1], 'current', {
        revertCustomError: {
          customErrorName: 'PriceVariationExceeded',
          args: [600, 500],
        },
      });
    });

    it('should fail: one request of the list has no liquidity, so no request is processed', async () => {
      const { params, fullRedemptionVault, stableCoins } =
        await loadTwoRequests();

      // 5,000 USDC stay: enough for one request, not for two
      await withdrawFullRedemptionTokenTest(
        params,
        stableCoins.usdc,
        parseUnits('15000', 8),
      );

      await safeProcessFullRedemptionRequestsTest(params, [0, 1], 'saved', {
        revertCustomError: {
          customErrorName: 'InsufficientFreeLiquidity',
          args: [stableCoins.usdc.address, 0, usd(5000)],
        },
      });

      expect((await fullRedemptionVault.getRequest(0)).status).eq(
        FrvStatus.Submitted,
      );
      expect((await fullRedemptionVault.getRequest(1)).status).eq(
        FrvStatus.Submitted,
      );
    });

    it('should fail: the same request two times in one list', async () => {
      const { params } = await loadTwoRequests();

      await safeProcessFullRedemptionRequestsTest(params, [0, 0], 'saved', {
        revertCustomError: {
          customErrorName: 'UnexpectedRequestStatus',
          args: [0, FrvStatus.ReadyToClaim],
        },
      });
    });

    it('should fail: a request of the list does not exist', async () => {
      const { params } = await loadTwoRequests();

      for (const mode of ['saved', 'current'] as const) {
        await safeProcessFullRedemptionRequestsTest(params, [0, 2], mode, {
          revertCustomError: {
            customErrorName: 'RequestNotExists',
            args: [2],
          },
        });
      }
    });

    it('should fail: a rate is zero', async () => {
      const { params } = await loadTwoRequests();

      await safeProcessFullRedemptionRequestsTest(params, [0], 0, {
        revertCustomError: { customErrorName: 'InvalidNewMTokenRate' },
      });
    });

    it('should fail: the caller is not an admin', async () => {
      const { params, user } = await loadTwoRequests();

      await safeProcessFullRedemptionRequestsTest(params, [0], 'saved', {
        from: user,
        revertCustomError: acErrors.WMAC_HASNT_PERMISSION,
      });
      await safeProcessFullRedemptionRequestsTest(params, [0], 'current', {
        from: user,
        revertCustomError: acErrors.WMAC_HASNT_PERMISSION,
      });
      await safeProcessFullRedemptionRequestsTest(params, [0], RATE_5, {
        from: user,
        revertCustomError: acErrors.WMAC_HASNT_PERMISSION,
      });
    });

    it('should fail: the function is paused', async () => {
      const { params, fullRedemptionVault, pauseManager, owner } =
        await loadTwoRequests();

      await pauseVaultFn({ pauseManager, owner }, fullRedemptionVault, [
        encodeFnSelector('safeProcessAtSavedRateBulk(uint256[])'),
        encodeFnSelector('safeProcessAtCurrentRateBulk(uint256[])'),
        encodeFnSelector('safeProcessAtCustomRateBulk(uint256[],uint256)'),
      ]);

      for (const mode of ['saved', 'current'] as const) {
        await safeProcessFullRedemptionRequestsTest(params, [0], mode, {
          revertCustomError: { customErrorName: 'Paused' },
        });
      }
      await safeProcessFullRedemptionRequestsTest(params, [0], RATE_5, {
        revertCustomError: { customErrorName: 'Paused' },
      });

      // the function for one request is not paused
      await processFullRedemptionRequestTest(params, 0, RATE_5);
    });
  });

  describe('claim() with a deposit in mTokens', () => {
    it('requested 1,000,000, deposit 20,000 mTokens, rate 1.00: a claim of 500,000 pays 510,000 USDC and burns 10,000 mTokens of the deposit', async () => {
      const {
        fullRedemptionVault,
        owner,
        stableCoins,
        mTBILL,
        user,
        serviceFeeReceiver,
        mockedAggregatorMToken,
      } = await loadFixture(fullRedemptionVaultFixture);
      const params = { fullRedemptionVault, owner };

      await setRoundData({ mockedAggregator: mockedAggregatorMToken }, 1);
      // the wallet needs the deposit and the service fee on top of the 1,000,000 it redeems
      await mintToken(mTBILL, user, 24_000);
      await createFullRedemptionRequestTest(
        params,
        stableCoins.usdc,
        mTBILL,
        mTokens(1_000_000),
        { from: user },
      );
      await mintToken(stableCoins.usdc, fullRedemptionVault, 1_020_000);
      await processFullRedemptionRequestTest(params, 0, parseUnits('1'));

      const request = await fullRedemptionVault.getRequest(0);
      expect(request.depositLeft).eq(mTokens(20_000));
      expect(request.reserved).eq(usd(1_020_000));

      // FRV burns 500,000 mTokens of the wallet and 10,000 mTokens of the deposit
      const first = await claimFullRedemptionTest(params, 0, mTokens(500_000), {
        from: user,
      });
      expect(first?.payout).eq(usd(510_000));
      expect(first?.depositShare).eq(mTokens(10_000));

      const last = await claimFullRedemptionTest(params, 0, mTokens(500_000), {
        from: user,
      });
      expect(last?.payout).eq(usd(510_000));

      // the wallet got all of its position in USDC and no mTokens back
      expect(await mTBILL.balanceOf(user.address)).eq(0);
      // the service fee: 4,000 USD at rate 1.00, in mTokens
      expect(await mTBILL.balanceOf(serviceFeeReceiver.address)).eq(
        mTokens(4000),
      );
      expect(await mTBILL.balanceOf(fullRedemptionVault.address)).eq(0);
      expect(await stableCoins.usdc.balanceOf(fullRedemptionVault.address)).eq(
        0,
      );
    });

    it('the token fee applies to the deposit share too', async () => {
      const { fullRedemptionVault, owner, stableCoins, mTBILL, user } =
        await loadFixture(fullRedemptionVaultFixture);
      const params = { fullRedemptionVault, owner };

      await createFullRedemptionRequestTest(
        params,
        stableCoins.dai,
        mTBILL,
        mTokens(1000),
        { from: user },
      );
      await mintToken(stableCoins.dai, fullRedemptionVault, 5049);
      await processFullRedemptionRequestTest(params, 0, RATE_5);

      // (1,000 + 20) x 5 = 5,100, minus the token fee of 1%
      const result = await claimFullRedemptionTest(params, 0, mTokens(1000), {
        from: user,
      });
      expect(result?.payout).eq(usd(5049));
    });

    it('reallocation sends the remaining deposit in mTokens to the tokens receiver and does not burn it', async () => {
      const {
        fullRedemptionVault,
        owner,
        stableCoins,
        mTBILL,
        user,
        tokensReceiver,
        serviceFeeReceiver,
      } = await loadFixture(fullRedemptionVaultFixture);
      const params = { fullRedemptionVault, owner };

      await createFullRedemptionRequestTest(
        params,
        stableCoins.usdc,
        mTBILL,
        mTokens(1000),
        { from: user },
      );
      await mintToken(stableCoins.usdc, fullRedemptionVault, 5100);
      await processFullRedemptionRequestTest(params, 0, RATE_5);
      await claimFullRedemptionTest(params, 0, mTokens(400), { from: user });

      const supplyBefore = await mTBILL.totalSupply();

      await increase(days(31));
      await reallocateFullRedemptionTest(params, 0);

      expect(await mTBILL.totalSupply()).eq(supplyBefore);
      // 60% is left: 12 mTokens of deposit and 3,060 USDC
      expect(await mTBILL.balanceOf(tokensReceiver.address)).eq(mTokens(12));
      expect(await stableCoins.usdc.balanceOf(tokensReceiver.address)).eq(
        parseUnits('3060', 8),
      );
      expect(await mTBILL.balanceOf(serviceFeeReceiver.address)).eq(
        mTokens(800),
      );
    });
  });

  describe('claim() to a recipient', () => {
    const CLAIM_TO_RECIPIENT_FN = encodeFnSelector(
      'claim(uint256,uint256,uint256,address)',
    );

    // request 0 of `user`: 1,000 mTokens, 5,000 USDC reserved, deposit 100 DAI, service fee 4,000 DAI
    const loadProcessedRequest = () => loadProcessedRequestOf('usdc', 'dai');

    it('the wallet burns its mTokens, the recipient gets the payout and the deposit share', async () => {
      const { params, user, customRecipient, regularAccounts, stableCoins } =
        await loadProcessedRequest();

      await claimFullRedemptionTest(params, 0, mTokens(250), {
        from: user,
        recipient: customRecipient,
      });

      expect(await stableCoins.usdc.balanceOf(customRecipient.address)).eq(
        parseUnits('1250', 8),
      );
      expect(await stableCoins.dai.balanceOf(customRecipient.address)).eq(
        parseUnits('25', 9),
      );

      // the recipient is a parameter of each call, so the next claim can name another one
      await claimFullRedemptionTest(params, 0, mTokens(750), {
        from: user,
        recipient: regularAccounts[3],
      });
    });

    it('the recipient of a claim can be the vault itself: the payout and the deposit share become free liquidity', async () => {
      const ctx = await loadVault();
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

    it('should fail: the recipient cannot claim', async () => {
      const { params, customRecipient } = await loadProcessedRequest();

      await claimFullRedemptionTest(params, 0, mTokens(250), {
        from: customRecipient,
        recipient: customRecipient,
        revertCustomError: { customErrorName: 'NotRequestWallet' },
      });
    });

    it('should fail: the recipient is on the blacklist', async () => {
      const {
        params,
        user,
        customRecipient,
        fullRedemptionVault,
        accessControl,
        owner,
      } = await loadProcessedRequest();

      await blackList(
        { blacklistable: fullRedemptionVault, accessControl, owner },
        customRecipient,
      );

      await claimFullRedemptionTest(params, 0, mTokens(250), {
        from: user,
        recipient: customRecipient,
        revertCustomError: acErrors.WMAC_BLACKLISTED,
      });
    });

    it('should fail: the recipient is on the sanctions list', async () => {
      const { params, user, customRecipient, mockedSanctionsList } =
        await loadProcessedRequest();

      await sanctionUser(
        { sanctionsList: mockedSanctionsList },
        customRecipient,
      );

      await claimFullRedemptionTest(params, 0, mTokens(250), {
        from: user,
        recipient: customRecipient,
        revertCustomError: { customErrorName: 'Sanctioned' },
      });
    });

    it('greenlist on: the wallet is on the greenlist, the recipient is not', async () => {
      const {
        params,
        user,
        customRecipient,
        fullRedemptionVault,
        accessControl,
        owner,
      } = await loadProcessedRequest();

      await fullRedemptionVault.setGreenlistEnable(true);

      await claimFullRedemptionTest(params, 0, mTokens(250), {
        from: user,
        recipient: customRecipient,
        revertCustomError: { customErrorName: 'NotGreenlisted' },
      });

      // the greenlist is checked for the wallet of the request only
      await greenList(
        { greenlistable: fullRedemptionVault, accessControl, owner },
        user,
      );
      await claimFullRedemptionTest(params, 0, mTokens(250), {
        from: user,
        recipient: customRecipient,
      });
    });

    it('should fail: the recipient is the zero address', async () => {
      const { params, user, fullRedemptionVault } =
        await loadProcessedRequest();

      await expect(
        fullRedemptionVault
          .connect(user)
          ['claim(uint256,uint256,uint256,address)'](
            0,
            mTokens(250),
            0,
            constants.AddressZero,
          ),
      ).revertedWithCustomError(fullRedemptionVault, 'InvalidAddress');

      // the helper with no recipient calls the function with three parameters
      await claimFullRedemptionTest(params, 0, mTokens(250), { from: user });
    });

    it('should fail: claims to a recipient are paused', async () => {
      const {
        params,
        user,
        customRecipient,
        fullRedemptionVault,
        owner,
        pauseManager,
      } = await loadProcessedRequest();

      await pauseVaultFn(
        { pauseManager, owner },
        fullRedemptionVault,
        CLAIM_TO_RECIPIENT_FN,
      );

      await claimFullRedemptionTest(params, 0, mTokens(250), {
        from: user,
        recipient: customRecipient,
        revertCustomError: { customErrorName: 'Paused' },
      });
    });
  });

  describe('safeAdjustRate()', () => {
    // request 0 of `user`: 1,000 mTokens, processed at 5.00, 5,000 USDC reserved.
    // The largest rate change of the tests is 1% of the rate set at processing
    const loadProcessedRequest = () => loadProcessedRequestOf('usdc', 'dai');

    it('a higher rate reserves the difference from free liquidity', async () => {
      const { params, fullRedemptionVault, stableCoins } =
        await loadProcessedRequest();

      await mintToken(stableCoins.usdc, fullRedemptionVault, 50);
      await safeAdjustFullRedemptionRateTest(params, 0, parseUnits('5.05'));

      expect((await fullRedemptionVault.getRequest(0)).reserved).eq(usd(5050));
      expect(
        await fullRedemptionVault.freeLiquidity(stableCoins.usdc.address),
      ).eq(0);
    });

    it('a lower rate makes the difference free liquidity', async () => {
      const { params, fullRedemptionVault, stableCoins } =
        await loadProcessedRequest();

      await safeAdjustFullRedemptionRateTest(params, 0, parseUnits('4.95'));

      expect((await fullRedemptionVault.getRequest(0)).reserved).eq(usd(4950));
      await withdrawFullRedemptionTokenTest(
        params,
        stableCoins.usdc,
        parseUnits('50', 8),
      );
    });

    it('the new rate applies only to what is not claimed yet', async () => {
      const { params, fullRedemptionVault, stableCoins, user } =
        await loadProcessedRequest();

      const first = await claimFullRedemptionTest(params, 0, mTokens(400), {
        from: user,
      });
      expect(first?.payout).eq(usd(2000));

      await mintToken(stableCoins.usdc, fullRedemptionVault, 30);
      await safeAdjustFullRedemptionRateTest(params, 0, parseUnits('5.05'));

      // 600 mTokens are left: 600 x 5.05
      expect((await fullRedemptionVault.getRequest(0)).reserved).eq(usd(3030));

      const last = await claimFullRedemptionTest(params, 0, mTokens(600), {
        from: user,
      });
      expect(last?.payout).eq(usd(3030));
    });

    it('with a deposit in mTokens the new rate applies to the deposit that is left too', async () => {
      const { fullRedemptionVault, owner, stableCoins, mTBILL, user } =
        await loadFixture(fullRedemptionVaultFixture);
      const params = { fullRedemptionVault, owner };

      await createFullRedemptionRequestTest(
        params,
        stableCoins.usdc,
        mTBILL,
        mTokens(1000),
        { from: user },
      );
      await mintToken(stableCoins.usdc, fullRedemptionVault, 5151);
      await processFullRedemptionRequestTest(params, 0, RATE_5);
      await safeAdjustFullRedemptionRateTest(params, 0, parseUnits('5.05'));

      // (1,000 + 20) x 5.05
      expect((await fullRedemptionVault.getRequest(0)).reserved).eq(usd(5151));
    });

    it('the limit is measured from the rate set at processing, so small changes cannot add up', async () => {
      const { params, fullRedemptionVault, stableCoins } =
        await loadProcessedRequest();

      await mintToken(stableCoins.usdc, fullRedemptionVault, 1000);

      await safeAdjustFullRedemptionRateTest(params, 0, parseUnits('5.05'));

      // 1% more than the rate now, but 2.01% more than the rate set at processing
      await safeAdjustFullRedemptionRateTest(params, 0, parseUnits('5.1005'), {
        revertCustomError: {
          customErrorName: 'PriceVariationExceeded',
          args: [201, 100],
        },
      });

      // 2% less than the rate now, 1% less than the rate set at processing
      await safeAdjustFullRedemptionRateTest(params, 0, parseUnits('4.95'));
    });

    it('the limit is rounded down to a whole basis point: with a limit of 1% a change of 1.0099% passes and a change of 1.01% fails', async () => {
      const { params, fullRedemptionVault, stableCoins } =
        await loadProcessedRequest();

      await mintToken(stableCoins.usdc, fullRedemptionVault, 1000);

      // 5.050495 is 1.0099% above 5.00
      await safeAdjustFullRedemptionRateTest(params, 0, parseUnits('5.050495'));

      expect((await fullRedemptionVault.getRequest(0)).reserved).eq(
        usd('5050.495'),
      );

      await safeAdjustFullRedemptionRateTest(params, 0, parseUnits('5.0505'), {
        revertCustomError: {
          customErrorName: 'PriceVariationExceeded',
          args: [101, 100],
        },
      });
    });

    it('a change to the same rate after a claim takes 0.000001 USDC from the request: the wallet receives 4,999.999999 USDC, not 5,000', async () => {
      const { fullRedemptionVault, owner, stableCoins, user } =
        await loadFixture(fullRedemptionVaultFixture);
      const params = { fullRedemptionVault, owner };
      const usdc6 = stableCoins.usdc6;

      await createFullRedemptionRequestTest(
        params,
        usdc6,
        usdc6,
        mTokens(1000),
        { from: user },
      );
      await mintToken(usdc6, fullRedemptionVault, 5000);
      await processFullRedemptionRequestTest(params, 0, RATE_5);

      // one third: 1,666.666666 USDC paid, 3,333.333334 USDC stay reserved
      const first = await claimFullRedemptionTest(
        params,
        0,
        mTokens('333.333333333333333333'),
        { from: user },
      );

      expect(first!.payout).eq(usd('1666.666666'));
      expect((await fullRedemptionVault.getRequest(0)).reserved).eq(
        usd('3333.333334'),
      );

      // the same rate again. Reserved is calculated again from what is left
      await safeAdjustFullRedemptionRateTest(params, 0, RATE_5);

      expect((await fullRedemptionVault.getRequest(0)).reserved).eq(
        usd('3333.333333'),
      );
      expect(await fullRedemptionVault.freeLiquidity(usdc6.address)).eq(
        usd('0.000001'),
      );

      const last = await claimFullRedemptionTest(
        params,
        0,
        mTokens('666.666666666666666667'),
        { from: user },
      );

      expect(first!.payout.add(last!.payout)).eq(usd('4999.999999'));
    });

    it('after random claims, reserved is never below what the same rate gives again, and above it by one unit of the payment token for each claim at most', async () => {
      const { fullRedemptionVault, stableCoins, mTBILL, user } =
        await loadFixture(fullRedemptionVaultFixture);
      const vault = fullRedemptionVault.connect(user);
      const tokens = [
        { token: stableCoins.usdc, decimals: 8 },
        { token: stableCoins.dai, decimals: 9 },
        { token: stableCoins.usdc6, decimals: 6 },
      ];

      // a fixed seed, so a failure can be repeated
      let seed = 20261127;
      const random = (max: number) => {
        seed = (seed * 1103515245 + 12345) % 2147483648;
        return seed % max;
      };
      // a number with digits in all 18 decimals
      const ragged = (from: number, to: number) =>
        parseUnits(
          `${from + random(to - from)}.${random(1e9)
            .toString()
            .padStart(9, '0')}${random(1e9).toString().padStart(9, '0')}`,
        );

      for (const { token } of tokens) {
        await mintToken(token, fullRedemptionVault, 10_000_000);
      }

      for (let i = 0; i < 18; i++) {
        const { token, decimals } = tokens[i % 3];
        const depositInMToken = i % 2 === 1;
        const unit = parseUnits('1', 18 - decimals);
        const rate = ragged(3, 8);
        const id = await fullRedemptionVault.currentRequestId();

        await vault.createRequest(
          token.address,
          depositInMToken ? mTBILL.address : token.address,
          ragged(1000, 30_000),
          constants.MaxUint256,
        );
        await fullRedemptionVault.processAtCustomRate(id, rate);

        for (let claim = 0; claim < 3; claim++) {
          const before = await fullRedemptionVault.getRequest(id);

          // between 1 and 60 percent of what is left, with digits in all decimals
          await vault['claim(uint256,uint256,uint256)'](
            id,
            before.remaining.mul(ragged(1, 60)).div(parseUnits('100')),
            0,
          );

          const request = await fullRedemptionVault.getRequest(id);
          const again = request.remaining
            .add(depositInMToken ? request.depositLeft : 0)
            .mul(rate)
            .mul(BigNumber.from(10_000).sub(request.feePercent))
            .div(parseUnits('1').mul(10_000))
            .div(unit)
            .mul(unit);
          const label = `request ${id}, claim ${claim}`;

          expect(request.reserved.gte(again), label).eq(true);
          // each claim can leave one unit of rounding in the request
          expect(
            request.reserved.sub(again).lte(unit.mul(claim + 1)),
            label,
          ).eq(true);
        }
      }
    });

    it('should fail: the change is larger than maxRateAdjustmentBps', async () => {
      const { params, fullRedemptionVault, stableCoins } =
        await loadProcessedRequest();

      await mintToken(stableCoins.usdc, fullRedemptionVault, 1000);

      await safeAdjustFullRedemptionRateTest(params, 0, parseUnits('5.06'), {
        revertCustomError: {
          customErrorName: 'PriceVariationExceeded',
          args: [120, 100],
        },
      });
      await safeAdjustFullRedemptionRateTest(params, 0, parseUnits('4.94'), {
        revertCustomError: {
          customErrorName: 'PriceVariationExceeded',
          args: [120, 100],
        },
      });
    });

    it('should fail: free liquidity does not cover a higher rate', async () => {
      const { params, stableCoins } = await loadProcessedRequest();

      await safeAdjustFullRedemptionRateTest(params, 0, parseUnits('5.05'), {
        revertCustomError: {
          customErrorName: 'InsufficientFreeLiquidity',
          args: [stableCoins.usdc.address, 0, usd(50)],
        },
      });
    });

    it('should fail: the payment token has lost its peg', async () => {
      const { fullRedemptionVault, owner, stableCoins, user, daiAggregator } =
        await loadFixture(fullRedemptionVaultFixture);
      const params = { fullRedemptionVault, owner };

      await createFullRedemptionRequestTest(
        params,
        stableCoins.dai,
        stableCoins.usdc,
        mTokens(1000),
        { from: user },
      );
      await mintToken(stableCoins.dai, fullRedemptionVault, 5000);
      await processFullRedemptionRequestTest(params, 0, RATE_5);
      await setRoundData({ mockedAggregator: daiAggregator }, 0.95);

      await safeAdjustFullRedemptionRateTest(params, 0, parseUnits('4.95'), {
        revertMessage: 'DF: feed is unhealthy',
      });
    });

    it('should fail: the request is not processed', async () => {
      const { fullRedemptionVault, owner, stableCoins, user } =
        await loadFixture(fullRedemptionVaultFixture);
      const params = { fullRedemptionVault, owner };

      await createFullRedemptionRequestTest(
        params,
        stableCoins.usdc,
        stableCoins.usdc,
        mTokens(1000),
        { from: user },
      );

      await safeAdjustFullRedemptionRateTest(params, 0, RATE_5, {
        revertCustomError: {
          customErrorName: 'UnexpectedRequestStatus',
          args: [0, FrvStatus.Submitted],
        },
      });
    });

    it('should fail: the request does not exist, the rate is zero, the caller is not an admin', async () => {
      const { params, user } = await loadProcessedRequest();

      await safeAdjustFullRedemptionRateTest(params, 1, RATE_5, {
        revertCustomError: { customErrorName: 'RequestNotExists', args: [1] },
      });
      await safeAdjustFullRedemptionRateTest(params, 0, 0, {
        revertCustomError: { customErrorName: 'InvalidNewMTokenRate' },
      });
      await safeAdjustFullRedemptionRateTest(params, 0, RATE_5, {
        from: user,
        revertCustomError: acErrors.WMAC_HASNT_PERMISSION,
      });
    });
  });

  describe('cancelRequest()', () => {
    // request 0 of `user`: 1,000 mTokens, deposit 100 USDC, service fee 4,000 USDC, not processed
    const loadSubmittedRequest = async () => {
      const ctx = await loadVault();
      const { params, stableCoins, user } = ctx;

      await createFullRedemptionRequestTest(
        params,
        stableCoins.dai,
        stableCoins.usdc,
        mTokens(1000),
        { from: user },
      );

      return ctx;
    };

    // the tests below call the form with a refund address, through the timelock
    it('returns the full deposit and the full service fee', async () => {
      const { timelockParams, user, stableCoins, fullRedemptionVault } =
        await loadSubmittedRequest();

      const balanceBefore = await stableCoins.usdc.balanceOf(user.address);

      await cancelFullRedemptionRequestToAddressTest(timelockParams, 0, user);

      expect(await stableCoins.usdc.balanceOf(user.address)).eq(
        balanceBefore.add(parseUnits('4100', 8)),
      );
      expect(await stableCoins.usdc.balanceOf(fullRedemptionVault.address)).eq(
        0,
      );
    });

    it('the refund address can differ from the wallet of the request', async () => {
      const { timelockParams, regularAccounts, stableCoins } =
        await loadSubmittedRequest();

      await cancelFullRedemptionRequestToAddressTest(
        timelockParams,
        0,
        regularAccounts[3],
      );

      expect(await stableCoins.usdc.balanceOf(regularAccounts[3].address)).eq(
        parseUnits('4100', 8),
      );
    });

    it('should fail: with no timelock', async () => {
      const { timelockParams, regularAccounts } = await loadSubmittedRequest();

      await cancelFullRedemptionRequestToAddressTest(
        timelockParams,
        0,
        regularAccounts[3],
        {
          withoutTimelock: true,
          revertCustomError: { customErrorName: 'SenderIsNotTimelock' },
        },
      );
    });

    it('should fail: the refund address is on the blacklist', async () => {
      const {
        timelockParams,
        regularAccounts,
        fullRedemptionVault,
        accessControl,
        owner,
      } = await loadSubmittedRequest();

      await blackList(
        { blacklistable: fullRedemptionVault, accessControl, owner },
        regularAccounts[3],
      );

      await cancelFullRedemptionRequestToAddressTest(
        timelockParams,
        0,
        regularAccounts[3],
        { underlyingError: { customErrorName: 'Blacklisted' } },
      );
    });

    it('should fail: the refund address is on the sanctions list', async () => {
      const { timelockParams, regularAccounts, mockedSanctionsList } =
        await loadSubmittedRequest();

      await sanctionUser(
        { sanctionsList: mockedSanctionsList },
        regularAccounts[3],
      );

      await cancelFullRedemptionRequestToAddressTest(
        timelockParams,
        0,
        regularAccounts[3],
        { underlyingError: { customErrorName: 'Sanctioned' } },
      );
    });

    it('greenlist on: the refund address needs no greenlist role', async () => {
      const {
        timelockParams,
        regularAccounts,
        stableCoins,
        fullRedemptionVault,
      } = await loadSubmittedRequest();

      await fullRedemptionVault.setGreenlistEnable(true);

      await cancelFullRedemptionRequestToAddressTest(
        timelockParams,
        0,
        regularAccounts[3],
      );

      expect(await stableCoins.usdc.balanceOf(regularAccounts[3].address)).eq(
        parseUnits('4100', 8),
      );
    });

    it('a deposit in mTokens returns in mTokens', async () => {
      const {
        timelockParams,
        params,
        fullRedemptionVault,
        stableCoins,
        mTBILL,
        user,
      } = await loadSubmittedRequest();

      const balanceBefore = await mTBILL.balanceOf(user.address);

      // request 1 of `user`, with a deposit in mTokens
      await createFullRedemptionRequestTest(
        params,
        stableCoins.usdc,
        mTBILL,
        mTokens(1000),
        { from: user },
      );
      await cancelFullRedemptionRequestToAddressTest(timelockParams, 1, user);

      expect(await mTBILL.balanceOf(user.address)).eq(balanceBefore);
      expect(await mTBILL.balanceOf(fullRedemptionVault.address)).eq(0);
    });

    it('should fail: the request is processed', async () => {
      const { params, timelockParams, user, stableCoins, fullRedemptionVault } =
        await loadSubmittedRequest();

      await mintToken(stableCoins.dai, fullRedemptionVault, 4950);
      await processFullRedemptionRequestTest(params, 0, RATE_5);

      await cancelFullRedemptionRequestToAddressTest(timelockParams, 0, user, {
        underlyingError: {
          customErrorName: 'UnexpectedRequestStatus',
          args: [0, FrvStatus.ReadyToClaim],
        },
      });
    });

    it('should fail: the wallet of the request cannot cancel', async () => {
      const { timelockParams, user } = await loadSubmittedRequest();

      await cancelFullRedemptionRequestToAddressTest(timelockParams, 0, user, {
        withoutTimelock: true,
        from: user,
        revertCustomError: acErrors.WMAC_HASNT_PERMISSION,
      });
    });

    it('should fail: the refund address is the zero address, the request does not exist', async () => {
      const { timelockParams, user } = await loadSubmittedRequest();

      await cancelFullRedemptionRequestToAddressTest(
        timelockParams,
        0,
        constants.AddressZero,
        { underlyingError: { customErrorName: 'InvalidAddress' } },
      );
      await cancelFullRedemptionRequestToAddressTest(timelockParams, 1, user, {
        underlyingError: { customErrorName: 'RequestNotExists', args: [1] },
      });
    });

    it('an account with only the permission for the form with no address refunds the wallet of the request, and cannot give another address', async () => {
      const ctx = await loadVault();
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
      const ctx = await loadVault();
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
      const ctx = await loadVault();
      const {
        params,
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
          timelockParams,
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
        timelockParams,
        fullRedemptionVault.address,
        refundToOperator(0),
        operator.address,
        { revertMessage: TIMELOCK_REVERT },
      );
      expect(await stableCoins.usdc.balanceOf(operator.address)).eq(0);

      // nobody stopped the call for request 1. The account cannot execute it.
      // If the executor of the timelock executes it, the refund goes to the account
      await executeTimelockOperationTester(
        timelockParams,
        fullRedemptionVault.address,
        refundToOperator(1),
        operator.address,
        {
          from: operator,
          revertCustomError: acErrors.WMAC_HASNT_PERMISSION,
        },
      );
      await executeTimelockOperationTester(
        timelockParams,
        fullRedemptionVault.address,
        refundToOperator(1),
        operator.address,
      );
      expect(await stableCoins.usdc.balanceOf(operator.address)).eq(
        parseUnits('4100', usdcDecimals),
      );
    });

    it('the refund address can be the vault itself: the refund becomes free liquidity, and the only way out is the tokens receiver', async () => {
      const ctx = await loadVault();
      const {
        params,
        timelockParams,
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
        timelockParams,
        fullRedemptionVault.address,
        data,
      );
      await increase(days(2));
      await executeTimelockOperationTester(
        timelockParams,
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

    describe('the form with no refund address', () => {
      it('returns the full deposit and the full service fee to the wallet of the request', async () => {
        const { params, user, stableCoins, fullRedemptionVault } =
          await loadSubmittedRequest();

        const balanceBefore = await stableCoins.usdc.balanceOf(user.address);

        await cancelFullRedemptionRequestTest(params, 0);

        expect(await stableCoins.usdc.balanceOf(user.address)).eq(
          balanceBefore.add(parseUnits('4100', 8)),
        );
        expect(
          await stableCoins.usdc.balanceOf(fullRedemptionVault.address),
        ).eq(0);
      });

      it('should fail: the wallet of the request is on the blacklist. The form with an address refunds another wallet', async () => {
        const {
          params,
          timelockParams,
          user,
          regularAccounts,
          stableCoins,
          fullRedemptionVault,
          accessControl,
          owner,
        } = await loadSubmittedRequest();

        await blackList(
          { blacklistable: fullRedemptionVault, accessControl, owner },
          user,
        );

        await cancelFullRedemptionRequestTest(params, 0, {
          revertCustomError: acErrors.WMAC_BLACKLISTED,
        });

        await cancelFullRedemptionRequestToAddressTest(
          timelockParams,
          0,
          regularAccounts[3],
        );

        expect(await stableCoins.usdc.balanceOf(regularAccounts[3].address)).eq(
          parseUnits('4100', 8),
        );
      });

      it('should fail: the wallet of the request is on the sanctions list', async () => {
        const { params, user, mockedSanctionsList } =
          await loadSubmittedRequest();

        await sanctionUser({ sanctionsList: mockedSanctionsList }, user);

        await cancelFullRedemptionRequestTest(params, 0, {
          revertCustomError: { customErrorName: 'Sanctioned' },
        });
      });

      it('a deposit in mTokens returns to the wallet in mTokens', async () => {
        const { fullRedemptionVault, owner, stableCoins, mTBILL, user } =
          await loadFixture(fullRedemptionVaultFixture);
        const params = { fullRedemptionVault, owner };

        const balanceBefore = await mTBILL.balanceOf(user.address);

        await createFullRedemptionRequestTest(
          params,
          stableCoins.usdc,
          mTBILL,
          mTokens(1000),
          { from: user },
        );
        await cancelFullRedemptionRequestTest(params, 0);

        expect(await mTBILL.balanceOf(user.address)).eq(balanceBefore);
        expect(await mTBILL.balanceOf(fullRedemptionVault.address)).eq(0);
      });

      it('should fail: the request is processed', async () => {
        const { params, stableCoins, fullRedemptionVault } =
          await loadSubmittedRequest();

        await mintToken(stableCoins.dai, fullRedemptionVault, 4950);
        await processFullRedemptionRequestTest(params, 0, RATE_5);

        await cancelFullRedemptionRequestTest(params, 0, {
          revertCustomError: {
            customErrorName: 'UnexpectedRequestStatus',
            args: [0, FrvStatus.ReadyToClaim],
          },
        });
      });

      it('should fail: the request does not exist, the request is already cancelled', async () => {
        const { params } = await loadSubmittedRequest();

        await cancelFullRedemptionRequestTest(params, 1, {
          revertCustomError: { customErrorName: 'RequestNotExists', args: [1] },
        });

        await cancelFullRedemptionRequestTest(params, 0);
        await cancelFullRedemptionRequestTest(params, 0, {
          revertCustomError: {
            customErrorName: 'UnexpectedRequestStatus',
            args: [0, FrvStatus.Canceled],
          },
        });
      });

      it('should fail: the wallet of the request cannot cancel', async () => {
        const { params, user } = await loadSubmittedRequest();

        await cancelFullRedemptionRequestTest(params, 0, {
          from: user,
          revertCustomError: acErrors.WMAC_HASNT_PERMISSION,
        });
      });
    });
  });

  describe('pauseRequest() and unpauseRequest()', () => {
    // request 0 of `user`: 1,000 mTokens, processed, 5,000 USDC reserved.
    // In the fixture the pause manager has no delay for a pause and one day for an unpause
    const loadProcessedRequest = () => loadProcessedRequestOf('usdc', 'dai');

    const unpauseThroughTimelock = async (
      { fullRedemptionVault, timelockParams, owner }: Ctx,
      requestId: number,
      executeOpt?: Parameters<typeof executeTimelockOperationTester>[4],
    ) => {
      const data = fullRedemptionVault.interface.encodeFunctionData(
        'unpauseRequest',
        [requestId],
      );

      await scheduleTimelockOperationTester(
        timelockParams,
        fullRedemptionVault.address,
        data,
      );

      // one hour before the end of the unpause delay the call is not ready
      await increase(days(1) - 3600);
      await executeTimelockOperationTester(
        timelockParams,
        fullRedemptionVault.address,
        data,
        owner.address,
        { revertCustomError: { customErrorName: 'TimelockOperationNotReady' } },
      );

      await increase(3600);
      await executeTimelockOperationTester(
        timelockParams,
        fullRedemptionVault.address,
        data,
        owner.address,
        executeOpt,
      );
    };

    it('a paused request cannot be claimed and keeps its liquidity', async () => {
      const { params, user, fullRedemptionVault, stableCoins } =
        await loadProcessedRequest();

      await pauseFullRedemptionRequestTest(params, 0);

      await claimFullRedemptionTest(params, 0, mTokens(250), {
        from: user,
        revertCustomError: { customErrorName: 'RequestIsPaused', args: [0] },
      });
      await claimFullRedemptionTest(params, 0, mTokens(250), {
        from: user,
        recipient: user,
        revertCustomError: { customErrorName: 'RequestIsPaused', args: [0] },
      });

      // the liquidity of a paused request is still not free liquidity
      await withdrawFullRedemptionTokenTest(params, stableCoins.usdc, 1, {
        revertCustomError: { customErrorName: 'InsufficientFreeLiquidity' },
      });
      expect((await fullRedemptionVault.getRequest(0)).reserved).eq(usd(5000));
    });

    it('a pause of one request does not stop another request', async () => {
      const { params, fullRedemptionVault, stableCoins, otherUser } =
        await loadProcessedRequest();

      await createFullRedemptionRequestTest(
        params,
        stableCoins.usdc,
        stableCoins.dai,
        mTokens(1000),
        { from: otherUser },
      );
      await mintToken(stableCoins.usdc, fullRedemptionVault, 5000);
      await processFullRedemptionRequestTest(params, 1, RATE_5);

      await pauseFullRedemptionRequestTest(params, 0);

      await claimFullRedemptionTest(params, 1, mTokens(1000), {
        from: otherUser,
      });
    });

    it('unpause through the timelock: the wallet can claim again', async () => {
      const fixture = await loadProcessedRequest();
      const { params, user, fullRedemptionVault } = fixture;

      await pauseFullRedemptionRequestTest(params, 0);
      await unpauseThroughTimelock(fixture, 0);

      expect((await fullRedemptionVault.getRequest(0)).paused).eq(false);

      await claimFullRedemptionTest(params, 0, mTokens(250), { from: user });
    });

    it('a wrong rate of a paused request is corrected beyond the limit: pause, correct, extend the deadline, unpause', async () => {
      const fixture = await loadProcessedRequest();
      const {
        params,
        user,
        fullRedemptionVault,
        stableCoins,
        timelockManager,
        timelock,
        accessControl,
      } = fixture;

      await pauseFullRedemptionRequestTest(params, 0);

      // from 5.00 to 10.00 the request needs 5,000 USDC more
      await mintToken(stableCoins.usdc, fullRedemptionVault, 5000);
      await adjustFullRedemptionRateTest(
        { ...params, timelockManager, timelock, accessControl },
        0,
        parseUnits('10'),
      );

      // the correction took two days of the claim period
      const { deadline } = await fullRedemptionVault.getRequest(0);
      await extendFullRedemptionDeadlineTest(params, 0, deadline.add(days(2)));

      await unpauseThroughTimelock(fixture, 0);

      const claimed = await claimFullRedemptionTest(params, 0, mTokens(1000), {
        from: user,
      });
      expect(claimed?.payout).eq(usd(10_000));
    });

    it('a paused request cannot be reallocated before the deadline, and can be after it', async () => {
      const { params, fullRedemptionVault } = await loadProcessedRequest();

      await pauseFullRedemptionRequestTest(params, 0);

      const { deadline } = await fullRedemptionVault.getRequest(0);

      await reallocateFullRedemptionTest(params, 0, {
        revertCustomError: {
          customErrorName: 'DeadlineNotPassed',
          args: [0, deadline],
        },
      });

      await increase(days(30) + 1);
      await reallocateFullRedemptionTest(params, 0);
    });

    it('while unpauseRequest is paused as a function, an unpause cannot be scheduled', async () => {
      const ctx = await loadVault();
      const { params, timelockParams, pauseParams, fullRedemptionVault } = ctx;
      const id = await createProcessedRequest(ctx);

      await pauseFullRedemptionRequestTest(params, id);
      await pauseVaultFn(
        pauseParams,
        fullRedemptionVault,
        encodeFnSelector('unpauseRequest(uint256)'),
      );

      await scheduleTimelockOperationTester(
        timelockParams,
        fullRedemptionVault.address,
        fullRedemptionVault.interface.encodeFunctionData('unpauseRequest', [
          id,
        ]),
        {},
        { revertCustomError: { customErrorName: 'InvalidPreflightError' } },
      );
    });

    it('with a pause delay in the pause manager a request pause goes through the timelock too, and the wallet claims while it waits', async () => {
      const ctx = await loadVault();
      const {
        params,
        timelockParams,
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
        timelockParams,
        pauseManager.address,
        setPauseDelay,
      );
      await increase(days(2));
      await executeTimelockOperationTester(
        timelockParams,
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
        timelockParams,
        fullRedemptionVault.address,
        data,
      );
      await claimFullRedemptionTest(params, id, mTokens(250), { from: user });

      await increase(3600);
      await executeTimelockOperationTester(
        timelockParams,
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
        const { params, timelockParams, fullRedemptionVault, owner } = ctx;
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
            timelockParams,
            fullRedemptionVault.address,
            data,
          );
        }

        const execute = (
          data: string,
          opt?: Parameters<typeof executeTimelockOperationTester>[4],
        ) =>
          executeTimelockOperationTester(
            timelockParams,
            fullRedemptionVault.address,
            data,
            owner.address,
            opt,
          );

        return { id, adjustRate, unpause, execute };
      };

      it('the wallet waits for the longer delay, not for the sum of the two', async () => {
        const ctx = await loadVault();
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
        const ctx = await loadVault();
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

    it('should fail: the request is not processed', async () => {
      const { params, stableCoins, otherUser } = await loadProcessedRequest();

      await createFullRedemptionRequestTest(
        params,
        stableCoins.usdc,
        stableCoins.dai,
        mTokens(1000),
        { from: otherUser },
      );

      await pauseFullRedemptionRequestTest(params, 1, {
        revertCustomError: {
          customErrorName: 'UnexpectedRequestStatus',
          args: [1, FrvStatus.Submitted],
        },
      });

      expect((await params.fullRedemptionVault.getRequest(1)).paused).eq(false);
    });

    it('should fail: the request does not exist, is already paused, or is final', async () => {
      const { params, user } = await loadProcessedRequest();

      await pauseFullRedemptionRequestTest(params, 1, {
        revertCustomError: { customErrorName: 'RequestNotExists', args: [1] },
      });

      await pauseFullRedemptionRequestTest(params, 0);
      await pauseFullRedemptionRequestTest(params, 0, {
        revertCustomError: { customErrorName: 'RequestIsPaused', args: [0] },
      });

      await increase(days(30) + 1);
      await reallocateFullRedemptionTest(params, 0);
      await pauseFullRedemptionRequestTest(params, 0, {
        from: user,
        revertCustomError: acErrors.WMAC_HASNT_PERMISSION,
      });
      await pauseFullRedemptionRequestTest(params, 0, {
        revertCustomError: {
          customErrorName: 'UnexpectedRequestStatus',
          args: [0, FrvStatus.Reallocated],
        },
      });
    });

    it('should fail: unpause of a request that is not paused', async () => {
      const fixture = await loadProcessedRequest();

      // the timelock runs the call and the call fails
      await unpauseThroughTimelock(fixture, 0, {
        revertOnFailure: false,
        expectExecutionSuccess: false,
      });

      expect((await fixture.fullRedemptionVault.getRequest(0)).paused).eq(
        false,
      );
    });

    it('should fail: unpause with no timelock while the pause manager has an unpause delay', async () => {
      const { params } = await loadProcessedRequest();

      await pauseFullRedemptionRequestTest(params, 0);

      await unpauseFullRedemptionRequestTest(params, 0, {
        revertCustomError: { customErrorName: 'SenderIsNotTimelock' },
      });
    });

    it('should fail: the caller is not an admin', async () => {
      const { params, user } = await loadProcessedRequest();

      await pauseFullRedemptionRequestTest(params, 0, {
        from: user,
        revertCustomError: acErrors.WMAC_HASNT_PERMISSION,
      });
      await unpauseFullRedemptionRequestTest(params, 0, {
        from: user,
        revertCustomError: acErrors.WMAC_HASNT_PERMISSION,
      });
    });
  });

  describe('extendDeadline()', () => {
    // request 0 of `user`: 1,000 mTokens, processed, 5,000 USDC reserved
    const loadProcessedRequest = async () => {
      const ctx = await loadProcessedRequestOf('usdc', 'dai');
      const { deadline } = await ctx.fullRedemptionVault.getRequest(0);

      return { ...ctx, deadline };
    };

    it('moves the deadline: an admin cannot reallocate until the new deadline has passed', async () => {
      const { params, user, deadline } = await loadProcessedRequest();
      const newDeadline = deadline.add(days(14));

      await increase(days(15));
      await extendFullRedemptionDeadlineTest(params, 0, newDeadline);

      await setNextBlockTimestamp(newDeadline);
      await reallocateFullRedemptionTest(params, 0, {
        revertCustomError: {
          customErrorName: 'DeadlineNotPassed',
          args: [0, newDeadline],
        },
      });

      // the wallet can still claim, as before
      await claimFullRedemptionTest(params, 0, mTokens(250), { from: user });

      await reallocateFullRedemptionTest(params, 0);
    });

    it('works for a paused request, also after its deadline has passed', async () => {
      const { params, deadline } = await loadProcessedRequest();
      const newDeadline = deadline.add(days(20));

      await pauseFullRedemptionRequestTest(params, 0);
      await increase(days(31));

      await extendFullRedemptionDeadlineTest(params, 0, newDeadline);

      await reallocateFullRedemptionTest(params, 0, {
        revertCustomError: {
          customErrorName: 'DeadlineNotPassed',
          args: [0, newDeadline],
        },
      });
    });

    it('can be extended more than once', async () => {
      const { params, deadline } = await loadProcessedRequest();

      await increase(days(1));
      await extendFullRedemptionDeadlineTest(params, 0, deadline.add(1));
      await extendFullRedemptionDeadlineTest(params, 0, deadline.add(2));
    });

    it('the latest new deadline is the block time plus the claim period', async () => {
      const { params, fullRedemptionVault, deadline } =
        await loadProcessedRequest();
      const claimPeriod = await fullRedemptionVault.claimPeriod();
      // 10 days after processing
      const callTime = deadline.sub(claimPeriod).add(days(10));
      const tooLate = callTime.add(claimPeriod).add(1);

      await setNextBlockTimestamp(callTime);
      await extendFullRedemptionDeadlineTest(params, 0, tooLate, {
        revertCustomError: {
          customErrorName: 'InvalidDeadline',
          args: [0, tooLate],
        },
      });

      expect((await fullRedemptionVault.getRequest(0)).deadline).eq(deadline);

      // one second later, the same deadline is exactly at the limit
      await setNextBlockTimestamp(callTime.add(1));
      await extendFullRedemptionDeadlineTest(params, 0, tooLate);
    });

    it('should fail: the new deadline is not later than the deadline of the request', async () => {
      const { params, fullRedemptionVault, deadline } =
        await loadProcessedRequest();

      for (const newDeadline of [deadline, deadline.sub(1), 0]) {
        await extendFullRedemptionDeadlineTest(params, 0, newDeadline, {
          revertCustomError: {
            customErrorName: 'InvalidDeadline',
            args: [0, newDeadline],
          },
        });
      }

      expect((await fullRedemptionVault.getRequest(0)).deadline).eq(deadline);
    });

    it('should fail: the caller is not an admin', async () => {
      const { params, user, deadline } = await loadProcessedRequest();

      await extendFullRedemptionDeadlineTest(params, 0, deadline.add(1), {
        from: user,
        revertCustomError: acErrors.WMAC_HASNT_PERMISSION,
      });
    });

    it('should fail: the request does not exist or is not processed', async () => {
      const { params, stableCoins, otherUser, deadline } =
        await loadProcessedRequest();

      await extendFullRedemptionDeadlineTest(params, 1, deadline.add(1), {
        revertCustomError: { customErrorName: 'RequestNotExists', args: [1] },
      });

      await createFullRedemptionRequestTest(
        params,
        stableCoins.usdc,
        stableCoins.dai,
        mTokens(1000),
        { from: otherUser },
      );

      await extendFullRedemptionDeadlineTest(params, 1, deadline.add(1), {
        revertCustomError: {
          customErrorName: 'UnexpectedRequestStatus',
          args: [1, FrvStatus.Submitted],
        },
      });
    });
  });

  describe('edge cases', () => {
    // request 0 of `user`: 1,000 mTokens, processed, 5,000 USDC reserved, deposit and service fee in USDC
    const loadProcessedRequest = () => loadProcessedRequestOf('usdc', 'usdc');

    it('a vault with no deposit and no service fee runs requests to the end', async () => {
      const {
        owner,
        accessControl,
        mockedSanctionsList,
        redemptionVault,
        mTBILL,
        stableCoins,
        serviceFeeReceiver,
        user,
        otherUser,
      } = await loadFixture(fullRedemptionVaultFixture);

      const vault = await new FullRedemptionVaultTest__factory(owner).deploy();
      await vault.initialize({
        ac: accessControl.address,
        sanctionsList: mockedSanctionsList.address,
        redemptionVault: redemptionVault.address,
        ...FRV_TEST_SETTINGS,
        serviceFeeReceiver: serviceFeeReceiver.address,
        depositPercentageBps: 0,
        serviceFeeAmount: 0,
      });
      await accessControl['grantRole(bytes32,address)'](
        await mTBILL.burnerRole(),
        vault.address,
      );
      await vault.changeTokenAllowance(
        stableCoins.usdc.address,
        constants.MaxUint256,
      );
      const params = { fullRedemptionVault: vault, owner };

      // no wallet has approved this vault. Nothing is pulled at creation,
      // and a claim burns with the burner role, with no approval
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
        mTBILL,
        mTokens(1000),
        { from: otherUser },
      );
      await mintToken(stableCoins.usdc, vault, 10_000);
      await safeProcessFullRedemptionRequestsTest(params, [0, 1], 'saved');

      await claimFullRedemptionTest(params, 0, mTokens(400), { from: user });
      await claimFullRedemptionTest(params, 0, mTokens(600), { from: user });

      await claimFullRedemptionTest(params, 1, mTokens(250), {
        from: otherUser,
      });
      await increase(days(31));
      await reallocateFullRedemptionTest(params, 1);

      expect(await stableCoins.usdc.balanceOf(vault.address)).eq(0);
      expect(await mTBILL.balanceOf(vault.address)).eq(0);
      expect(await vault.held(stableCoins.usdc.address)).eq(0);
    });

    it('should fail: the request is so small that nothing can be reserved. A cancel still works', async () => {
      const { fullRedemptionVault, owner, stableCoins, user } =
        await loadFixture(fullRedemptionVaultFixture);
      const params = { fullRedemptionVault, owner };

      // 1 wei of mToken x 5 = 5 wei of USD, less than one unit of a token with 6 decimals
      await createFullRedemptionRequestTest(
        params,
        stableCoins.usdc6,
        stableCoins.usdc6,
        1,
        { from: user },
      );
      await mintToken(stableCoins.usdc6, fullRedemptionVault, 1);

      await processFullRedemptionRequestTest(params, 0, RATE_5, {
        revertCustomError: { customErrorName: 'InvalidAmount' },
      });
      await safeProcessFullRedemptionRequestsTest(params, [0], 'saved', {
        revertCustomError: { customErrorName: 'InvalidAmount' },
      });

      await cancelFullRedemptionRequestTest(params, 0);
    });

    it('the token fee of a request is fixed at creation', async () => {
      const { fullRedemptionVault, redemptionVault, owner, stableCoins, user } =
        await loadFixture(fullRedemptionVaultFixture);
      const params = { fullRedemptionVault, owner };
      const rvParams = { vault: redemptionVault, owner };

      // DAI has a token fee of 1%
      await createFullRedemptionRequestTest(
        params,
        stableCoins.dai,
        stableCoins.usdc,
        mTokens(1000),
        { from: user },
      );

      // after creation the RV changes the fee to 5% and gives the wallet a fee waiver
      await changeTokenFeeTest(rvParams, stableCoins.dai.address, 500);
      await setWaivedFeeAccountTest(rvParams, user.address, true);

      await mintToken(stableCoins.dai, fullRedemptionVault, 5000);
      await processFullRedemptionRequestTest(params, 0, RATE_5);

      // 1,000 mTokens x 5 USD, minus 1%
      expect((await fullRedemptionVault.getRequest(0)).reserved).eq(usd(4950));

      await safeAdjustFullRedemptionRateTest(params, 0, parseUnits('5.05'));

      // 1,000 mTokens x 5.05 USD, minus 1%
      expect((await fullRedemptionVault.getRequest(0)).reserved).eq(
        usd('4999.5'),
      );
      expect((await fullRedemptionVault.getRequest(0)).feePercent).eq(100);
    });

    it('a cancel reads nothing from the RV: the payment token and the deposit asset can be removed', async () => {
      const { fullRedemptionVault, redemptionVault, owner, stableCoins, user } =
        await loadFixture(fullRedemptionVaultFixture);
      const params = { fullRedemptionVault, owner };
      const rvParams = { vault: redemptionVault, owner };

      await createFullRedemptionRequestTest(
        params,
        stableCoins.dai,
        stableCoins.usdc,
        mTokens(1000),
        { from: user },
      );

      await removePaymentTokenTest(rvParams, stableCoins.dai);
      await removePaymentTokenTest(rvParams, stableCoins.usdc);

      await cancelFullRedemptionRequestTest(params, 0);
    });

    it('after the RV removed the payment token: no rate change, but a claim and a reallocation work', async () => {
      const { params, redemptionVault, owner, stableCoins, user } =
        await loadProcessedRequest();

      await removePaymentTokenTest(
        { vault: redemptionVault, owner },
        stableCoins.usdc,
      );

      await safeAdjustFullRedemptionRateTest(params, 0, RATE_5, {
        revertCustomError: { customErrorName: 'UnknownPaymentToken' },
      });

      // the overload with a recipient, and the recipient is the wallet itself
      await claimFullRedemptionTest(params, 0, mTokens(250), {
        from: user,
        recipient: user,
      });

      await increase(days(31));
      await reallocateFullRedemptionTest(params, 0);
    });

    it('a pause of the whole contract stops create and claim, not the admin functions', async () => {
      const {
        params,
        fullRedemptionVault,
        pauseManager,
        owner,
        stableCoins,
        user,
        otherUser,
      } = await loadProcessedRequest();
      const revertCustomError = { customErrorName: 'Paused' };

      await createFullRedemptionRequestTest(
        params,
        stableCoins.usdc,
        stableCoins.usdc,
        mTokens(1000),
        { from: otherUser },
      );
      await createFullRedemptionRequestTest(
        params,
        stableCoins.usdc,
        stableCoins.usdc,
        mTokens(1000),
        { from: otherUser },
      );
      await mintToken(stableCoins.usdc, fullRedemptionVault, 5010);

      await pauseVault({ pauseManager, owner }, fullRedemptionVault);

      await createFullRedemptionRequestTest(
        params,
        stableCoins.usdc,
        stableCoins.usdc,
        mTokens(1000),
        { from: user, revertCustomError },
      );
      await claimFullRedemptionTest(params, 0, mTokens(250), {
        from: user,
        revertCustomError,
      });
      await claimFullRedemptionTest(params, 0, mTokens(250), {
        from: user,
        recipient: otherUser,
        revertCustomError,
      });

      await processFullRedemptionRequestTest(params, 1, RATE_5);
      await cancelFullRedemptionRequestTest(params, 2);
      await safeAdjustFullRedemptionRateTest(params, 0, parseUnits('4.95'));
      await extendFullRedemptionDeadlineTest(
        params,
        1,
        (await fullRedemptionVault.getRequest(1)).deadline.add(1),
      );
      await pauseFullRedemptionRequestTest(params, 0);
      await increase(days(30) + 1);
      await reallocateFullRedemptionTest(params, 0);
      await withdrawFullRedemptionTokenTest(
        params,
        stableCoins.usdc,
        parseUnits('10', 8),
      );
    });

    // after this an admin unpauses a request with a direct call
    const removeUnpauseDelay = async ({
      pauseManager,
      timelockParams,
      owner,
    }: Ctx) => {
      const data = pauseManager.interface.encodeFunctionData(
        'setUnpauseDelay',
        [NO_DELAY],
      );
      await scheduleTimelockOperationTester(
        timelockParams,
        pauseManager.address,
        data,
      );
      await increase(days(2));
      await executeTimelockOperationTester(
        timelockParams,
        pauseManager.address,
        data,
        owner.address,
      );
    };

    it('with no unpause delay in the pause manager, an admin unpauses with a direct call', async () => {
      const fixture = await loadProcessedRequest();
      const { params, user } = fixture;

      await removeUnpauseDelay(fixture);

      await unpauseFullRedemptionRequestTest(params, 0, {
        revertCustomError: { customErrorName: 'RequestNotPaused', args: [0] },
      });

      await pauseFullRedemptionRequestTest(params, 0);
      await unpauseFullRedemptionRequestTest(params, 0);

      await claimFullRedemptionTest(params, 0, mTokens(250), { from: user });
    });

    it('should fail: unpause of a request that does not exist', async () => {
      const fixture = await loadProcessedRequest();

      await removeUnpauseDelay(fixture);

      await unpauseFullRedemptionRequestTest(fixture.params, 1, {
        revertCustomError: { customErrorName: 'RequestNotExists', args: [1] },
      });
    });

    it('should fail: unpause of a final request', async () => {
      const fixture = await loadProcessedRequest();
      const { params } = fixture;

      await removeUnpauseDelay(fixture);

      // the request stays paused when it becomes final
      await pauseFullRedemptionRequestTest(params, 0);
      await increase(days(31));
      await reallocateFullRedemptionTest(params, 0);

      await unpauseFullRedemptionRequestTest(params, 0, {
        revertCustomError: {
          customErrorName: 'UnexpectedRequestStatus',
          args: [0, FrvStatus.Reallocated],
        },
      });
    });

    it('should fail: the price feed of the mToken is not healthy: no request can be created and the current-rate path fails. The saved-rate path works', async () => {
      const ctx = await loadVault();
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
      const ctx = await loadVault();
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

    it('a pause of the mToken stops every claim and the seizure of a deposit in mTokens, and no deadline moves', async () => {
      const ctx = await loadVault();
      const { params, pauseParams, mTBILL, user, otherUser } = ctx;
      const revertCustomError = { customErrorName: 'Paused' };

      // request 0: deposit in USDC. Request 1: deposit in mTokens
      const stableDeposit = await createProcessedRequest(ctx);
      const mTokenDeposit = await createProcessedRequest(ctx, {
        wallet: otherUser,
        depositAsset: 'mToken',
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

    it('the service fee receiver cannot receive: the last claim and the reallocation fail, a claim of all but 1 wei works, and a new receiver repairs it after the timelock', async () => {
      const ctx = await loadVault();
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
        depositAsset: 'mToken',
      });
      const notClaimed = await createProcessedRequest(ctx, {
        wallet: otherUser,
        depositAsset: 'mToken',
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
      const ctx = await loadVault();
      const {
        params,
        accessControl,
        owner,
        mTBILL,
        redemptionVault,
        tokensReceiver,
        otherAccount,
      } = ctx;
      const id = await createProcessedRequest(ctx, { depositAsset: 'mToken' });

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

  describe('settings with bounds', () => {
    it('the timelock of the bounds, the service fee receiver, adjustRate and the cancel with a refund address is 2 days', async () => {
      const { fullRedemptionVault } = await loadVault();

      expect(await fullRedemptionVault.TIMELOCK_DELAY()).eq(2 * 24 * 60 * 60);
    });

    for (const setting of FRV_BOUNDED_SETTINGS) {
      describe(setting, () => {
        it('an admin changes the value with no timelock', async () => {
          const { params } = await loadVault();

          await setFrvSettingTest(params, setting, 300);
        });

        it('the setter accepts a value outside the bounds', async () => {
          const { params, timelockParams } = await loadVault();

          await setFrvBoundsTest(timelockParams, setting, 100, 400);

          await setFrvSettingTest(params, setting, 99);
          await setFrvSettingTest(params, setting, 401);
        });

        it('the bounds change through the timelock', async () => {
          const { timelockParams } = await loadVault();

          await setFrvBoundsTest(timelockParams, setting, 100, 400);
          // a minimum equal to the maximum is allowed
          await setFrvBoundsTest(timelockParams, setting, 250, 250);
        });

        it('should fail: new bounds with no timelock', async () => {
          const { timelockParams } = await loadVault();

          await setFrvBoundsTest(timelockParams, setting, 100, 400, {
            withoutTimelock: true,
            revertCustomError: { customErrorName: 'SenderIsNotTimelock' },
          });
        });

        it('should fail: a minimum above the maximum', async () => {
          const { timelockParams } = await loadVault();

          await setFrvBoundsTest(timelockParams, setting, 401, 400, {
            underlyingError: {
              customErrorName: 'InvalidBounds',
              args: [401, 400],
            },
          });
        });

        if (setting.endsWith('Bps')) {
          it('should fail: a value above 100%', async () => {
            const { params } = await loadVault();

            await setFrvSettingTest(params, setting, 10_001, {
              revertCustomError: {
                customErrorName: 'InvalidFee',
                args: [10_001],
              },
            });
          });

          it('should fail: a maximum above 100%', async () => {
            const { timelockParams } = await loadVault();

            await setFrvBoundsTest(timelockParams, setting, 0, 10_001, {
              underlyingError: {
                customErrorName: 'InvalidFee',
                args: [10_001],
              },
            });
          });
        }

        it('should fail: the caller is not an admin', async () => {
          const { params, timelockParams, user } = await loadVault();

          await setFrvSettingTest(params, setting, 300, {
            from: user,
            revertCustomError: acErrors.WMAC_HASNT_PERMISSION,
          });
          await setFrvBoundsTest(timelockParams, setting, 100, 400, {
            withoutTimelock: true,
            from: user,
            revertCustomError: acErrors.WMAC_HASNT_PERMISSION,
          });
        });
      });
    }

    describe('a value outside its bounds stops the functions that use it', () => {
      const outOfBounds = (customErrorName: string, value: unknown) => ({
        revertCustomError: { customErrorName, args: [value] },
      });

      it('depositPercentageBps: no request can be created', async () => {
        const { params, timelockParams, stableCoins, user } = await loadVault();
        const create = (opt?: ReturnType<typeof outOfBounds>) =>
          createFullRedemptionRequestTest(
            params,
            stableCoins.usdc,
            stableCoins.usdc,
            mTokens(1000),
            { from: user, ...opt },
          );

        await setFrvBoundsTest(
          timelockParams,
          'depositPercentageBps',
          100,
          400,
        );

        await setFrvSettingTest(params, 'depositPercentageBps', 401);
        await create(outOfBounds('DepositPercentageBpsOutOfBounds', 401));

        await setFrvSettingTest(params, 'depositPercentageBps', 99);
        await create(outOfBounds('DepositPercentageBpsOutOfBounds', 99));

        // the bounds themselves are allowed values
        await setFrvSettingTest(params, 'depositPercentageBps', 400);
        await create();
        await setFrvSettingTest(params, 'depositPercentageBps', 100);
        await create();
      });

      it('serviceFeeAmount: no request can be created, also by a wallet with a waiver', async () => {
        const { params, timelockParams, stableCoins, user } = await loadVault();
        const create = (opt?: ReturnType<typeof outOfBounds>) =>
          createFullRedemptionRequestTest(
            params,
            stableCoins.usdc,
            stableCoins.usdc,
            mTokens(1000),
            { from: user, ...opt },
          );

        await setFrvBoundsTest(
          timelockParams,
          'serviceFeeAmount',
          usd(1000),
          usd(5000),
        );

        await setFrvSettingTest(params, 'serviceFeeAmount', usd(5000).add(1));
        await create(
          outOfBounds('ServiceFeeAmountOutOfBounds', usd(5000).add(1)),
        );

        await setFrvServiceFeeWaivedTest(params, user, true);
        await create(
          outOfBounds('ServiceFeeAmountOutOfBounds', usd(5000).add(1)),
        );

        await setFrvSettingTest(params, 'serviceFeeAmount', usd(1000).sub(1));
        await create(
          outOfBounds('ServiceFeeAmountOutOfBounds', usd(1000).sub(1)),
        );

        await setFrvSettingTest(params, 'serviceFeeAmount', usd(5000));
        await create();
      });

      it('minRequestAmount: no request can be created, also by a wallet that is free from the minimum', async () => {
        const { params, timelockParams, stableCoins, user } = await loadVault();
        const create = (opt?: ReturnType<typeof outOfBounds>) =>
          createFullRedemptionRequestTest(
            params,
            stableCoins.usdc,
            stableCoins.usdc,
            mTokens(1000),
            { from: user, ...opt },
          );

        await setFrvBoundsTest(
          timelockParams,
          'minRequestAmount',
          usd(100),
          usd(10_000),
        );

        await setFrvSettingTest(params, 'minRequestAmount', usd(10_001));
        await create(outOfBounds('MinRequestAmountOutOfBounds', usd(10_001)));

        await freeFromFrvMinAmountTest(params, user, true);
        await create(outOfBounds('MinRequestAmountOutOfBounds', usd(10_001)));

        await setFrvSettingTest(params, 'minRequestAmount', usd(99));
        await create(outOfBounds('MinRequestAmountOutOfBounds', usd(99)));

        await setFrvSettingTest(params, 'minRequestAmount', usd(100));
        await create();
      });

      it('claimPeriod: no request can be processed and no deadline can be extended', async () => {
        const {
          params,
          timelockParams,
          fullRedemptionVault,
          stableCoins,
          user,
          otherUser,
        } = await loadVault();

        await setFrvBoundsTest(
          timelockParams,
          'claimPeriod',
          days(7),
          days(60),
        );

        for (const from of [user, otherUser]) {
          await createFullRedemptionRequestTest(
            params,
            stableCoins.usdc,
            stableCoins.usdc,
            mTokens(1000),
            { from },
          );
        }
        await mintToken(stableCoins.usdc, fullRedemptionVault, 10_000);
        // request 0 is processed while the claim period of 30 days is allowed
        await processFullRedemptionRequestTest(params, 0, RATE_5);
        const { deadline } = await fullRedemptionVault.getRequest(0);

        for (const period of [days(61), days(7) - 1]) {
          const opt = outOfBounds('ClaimPeriodOutOfBounds', period);

          await setFrvSettingTest(params, 'claimPeriod', period);

          await processFullRedemptionRequestTest(params, 1, RATE_5, opt);
          await safeProcessFullRedemptionRequestsTest(
            params,
            [1],
            'saved',
            opt,
          );
          await extendFullRedemptionDeadlineTest(
            params,
            0,
            deadline.add(1),
            opt,
          );
        }

        await setFrvSettingTest(params, 'claimPeriod', days(60));
        await processFullRedemptionRequestTest(params, 1, RATE_5);
        await extendFullRedemptionDeadlineTest(params, 0, deadline.add(1));
      });

      it('rateToleranceBps: the safe functions fail, processAtCustomRate works', async () => {
        const {
          params,
          timelockParams,
          fullRedemptionVault,
          stableCoins,
          user,
        } = await loadVault();

        await setFrvBoundsTest(timelockParams, 'rateToleranceBps', 100, 600);

        await createFullRedemptionRequestTest(
          params,
          stableCoins.usdc,
          stableCoins.usdc,
          mTokens(1000),
          { from: user },
        );
        await mintToken(stableCoins.usdc, fullRedemptionVault, 5000);

        for (const tolerance of [601, 99]) {
          const opt = outOfBounds('RateToleranceBpsOutOfBounds', tolerance);

          await setFrvSettingTest(params, 'rateToleranceBps', tolerance);

          await safeProcessFullRedemptionRequestsTest(
            params,
            [0],
            'saved',
            opt,
          );
          await safeProcessFullRedemptionRequestsTest(
            params,
            [0],
            'current',
            opt,
          );
          await safeProcessFullRedemptionRequestsTest(params, [0], RATE_5, opt);
        }

        // this function does not use the tolerance
        await processFullRedemptionRequestTest(params, 0, RATE_5);
      });

      it('maxRateAdjustmentBps: no rate can be changed', async () => {
        const {
          params,
          timelockParams,
          fullRedemptionVault,
          stableCoins,
          user,
        } = await loadVault();

        await setFrvBoundsTest(timelockParams, 'maxRateAdjustmentBps', 50, 200);

        await createFullRedemptionRequestTest(
          params,
          stableCoins.usdc,
          stableCoins.usdc,
          mTokens(1000),
          { from: user },
        );
        await mintToken(stableCoins.usdc, fullRedemptionVault, 5100);
        await processFullRedemptionRequestTest(params, 0, RATE_5);

        for (const limit of [201, 49]) {
          await setFrvSettingTest(params, 'maxRateAdjustmentBps', limit);
          await safeAdjustFullRedemptionRateTest(
            params,
            0,
            RATE_5,
            outOfBounds('MaxRateAdjustmentBpsOutOfBounds', limit),
          );
        }

        // 5.00 to 5.10 is a change of 2%
        await setFrvSettingTest(params, 'maxRateAdjustmentBps', 200);
        await safeAdjustFullRedemptionRateTest(params, 0, parseUnits('5.1'));
      });
    });

    it('the service fee is rounded down to the decimals of the deposit asset', async () => {
      const { params, fullRedemptionVault, stableCoins, user } =
        await loadVault();

      await setFrvSettingTest(
        params,
        'serviceFeeAmount',
        parseUnits('4000.1234567'),
      );

      // usdc6 has 6 decimals
      await createFullRedemptionRequestTest(
        params,
        stableCoins.usdc,
        stableCoins.usdc6,
        mTokens(1000),
        { from: user },
      );

      expect((await fullRedemptionVault.getRequest(0)).serviceFee).eq(
        usd('4000.123456'),
      );
    });
  });

  describe('setServiceFeeReceiver()', () => {
    it('changes the receiver through the timelock, and a request that exists pays its service fee to the new receiver', async () => {
      const {
        params,
        timelockParams,
        fullRedemptionVault,
        stableCoins,
        user,
        regularAccounts,
        serviceFeeReceiver,
      } = await loadVault();
      const newReceiver = regularAccounts[5];

      await createFullRedemptionRequestTest(
        params,
        stableCoins.usdc,
        stableCoins.dai,
        mTokens(1000),
        { from: user },
      );
      await mintToken(stableCoins.usdc, fullRedemptionVault, 5000);
      await processFullRedemptionRequestTest(params, 0, RATE_5);

      await setFrvServiceFeeReceiverTest(timelockParams, newReceiver);

      await claimFullRedemptionTest(params, 0, mTokens(1000), { from: user });

      expect(await stableCoins.dai.balanceOf(newReceiver.address)).eq(
        parseUnits('4000', 9),
      );
      expect(await stableCoins.dai.balanceOf(serviceFeeReceiver.address)).eq(0);
    });

    it('should fail: the zero address', async () => {
      const { timelockParams, fullRedemptionVault, serviceFeeReceiver } =
        await loadVault();

      await setFrvServiceFeeReceiverTest(
        timelockParams,
        constants.AddressZero,
        {
          underlyingError: {
            customErrorName: 'InvalidAddress',
            args: [constants.AddressZero],
          },
        },
      );

      expect(await fullRedemptionVault.serviceFeeReceiver()).eq(
        serviceFeeReceiver.address,
      );
    });

    it('should fail: the vault itself', async () => {
      const { timelockParams, fullRedemptionVault } = await loadVault();

      await setFrvServiceFeeReceiverTest(timelockParams, fullRedemptionVault, {
        underlyingError: {
          customErrorName: 'InvalidAddress',
          args: [fullRedemptionVault.address],
        },
      });
    });

    it('should fail: a call with no timelock', async () => {
      const { fullRedemptionVault, user } = await loadVault();

      await expect(
        fullRedemptionVault.setServiceFeeReceiver(user.address),
      ).revertedWithCustomError(fullRedemptionVault, 'SenderIsNotTimelock');
    });

    it('should fail: the caller is not an admin', async () => {
      const { fullRedemptionVault, user } = await loadVault();

      await expect(
        fullRedemptionVault.connect(user).setServiceFeeReceiver(user.address),
      ).revertedWithCustomError(fullRedemptionVault, 'NoFunctionPermission');
    });
  });

  describe('adjustRate()', () => {
    // request 0 of `user`: 1,000 mTokens, processed at 5.00, 5,000 USDC reserved.
    // The limit of `safeAdjustRate` is 1% in the fixture
    const loadProcessedRequest = () => loadProcessedRequestOf('usdc', 'dai');

    it('sets a rate above the limit through the timelock and reserves the difference from free liquidity', async () => {
      const { timelockParams, fullRedemptionVault, stableCoins } =
        await loadProcessedRequest();

      await mintToken(stableCoins.usdc, fullRedemptionVault, 5000);
      await adjustFullRedemptionRateTest(timelockParams, 0, parseUnits('10'));

      expect((await fullRedemptionVault.getRequest(0)).reserved).eq(
        usd(10_000),
      );
      expect(
        await fullRedemptionVault.freeLiquidity(stableCoins.usdc.address),
      ).eq(0);
    });

    it('sets a rate below the limit, and the difference becomes free liquidity', async () => {
      const { params, timelockParams, fullRedemptionVault, stableCoins } =
        await loadProcessedRequest();

      await adjustFullRedemptionRateTest(timelockParams, 0, parseUnits('2.5'));

      expect((await fullRedemptionVault.getRequest(0)).reserved).eq(usd(2500));
      await withdrawFullRedemptionTokenTest(
        params,
        stableCoins.usdc,
        parseUnits('2500', 8),
      );
    });

    it('the new rate applies only to what is not claimed yet', async () => {
      const { params, timelockParams, fullRedemptionVault, stableCoins, user } =
        await loadProcessedRequest();

      const first = await claimFullRedemptionTest(params, 0, mTokens(400), {
        from: user,
      });
      expect(first?.payout).eq(usd(2000));

      await mintToken(stableCoins.usdc, fullRedemptionVault, 3000);
      await adjustFullRedemptionRateTest(timelockParams, 0, parseUnits('10'));

      // 600 mTokens are left: 600 x 10
      expect((await fullRedemptionVault.getRequest(0)).reserved).eq(usd(6000));

      const last = await claimFullRedemptionTest(params, 0, mTokens(600), {
        from: user,
      });
      expect(last?.payout).eq(usd(6000));
    });

    it('after it the limit of safeAdjustRate is measured from the new rate', async () => {
      const { params, timelockParams, fullRedemptionVault, stableCoins } =
        await loadProcessedRequest();

      await mintToken(stableCoins.usdc, fullRedemptionVault, 5100);
      await adjustFullRedemptionRateTest(timelockParams, 0, parseUnits('10'));

      // 1% of 5.00, the rate set at processing. Now it is 49.5% less than the new rate
      await safeAdjustFullRedemptionRateTest(params, 0, parseUnits('5.05'), {
        revertCustomError: {
          customErrorName: 'PriceVariationExceeded',
          args: [4950, 100],
        },
      });

      // 1% of the new rate
      await safeAdjustFullRedemptionRateTest(params, 0, parseUnits('10.1'));
      await safeAdjustFullRedemptionRateTest(params, 0, parseUnits('9.9'));
    });

    it('does not use maxRateAdjustmentBps: it works while the setting is outside its bounds', async () => {
      const { params, timelockParams } = await loadProcessedRequest();

      await setFrvBoundsTest(timelockParams, 'maxRateAdjustmentBps', 50, 200);
      await setFrvSettingTest(params, 'maxRateAdjustmentBps', 201);

      await adjustFullRedemptionRateTest(timelockParams, 0, parseUnits('2.5'));
    });

    it('a higher rate decreases the allowance of the payment token by the difference', async () => {
      const { params, timelockParams, fullRedemptionVault, stableCoins } =
        await loadProcessedRequest();

      await changeFrvTokenAllowanceTest(params, stableCoins.usdc, usd(5000));
      await mintToken(stableCoins.usdc, fullRedemptionVault, 5000);
      await adjustFullRedemptionRateTest(timelockParams, 0, parseUnits('10'));

      expect(
        await fullRedemptionVault.tokenAllowance(stableCoins.usdc.address),
      ).eq(0);
    });

    it('should fail: free liquidity does not cover a higher rate', async () => {
      const { timelockParams, fullRedemptionVault, stableCoins } =
        await loadProcessedRequest();

      // the new rate needs 5,000 USDC more
      await mintToken(stableCoins.usdc, fullRedemptionVault, 4999);

      await adjustFullRedemptionRateTest(timelockParams, 0, parseUnits('10'), {
        underlyingError: {
          customErrorName: 'InsufficientFreeLiquidity',
          args: [stableCoins.usdc.address, usd(4999), usd(5000)],
        },
      });

      const request = await fullRedemptionVault.getRequest(0);

      expect(request.rate).eq(RATE_5);
      expect(request.processedRate).eq(RATE_5);
      expect(request.reserved).eq(usd(5000));
    });

    it('should fail: a higher rate needs more than the allowance left', async () => {
      const { params, timelockParams, fullRedemptionVault, stableCoins } =
        await loadProcessedRequest();

      await changeFrvTokenAllowanceTest(params, stableCoins.usdc, usd(4999));
      await mintToken(stableCoins.usdc, fullRedemptionVault, 5000);

      await adjustFullRedemptionRateTest(timelockParams, 0, parseUnits('10'), {
        underlyingError: {
          customErrorName: 'AllowanceExceeded',
          args: [usd(4999), usd(5000)],
        },
      });
    });

    it('should fail: the request is not processed', async () => {
      const { params, timelockParams, stableCoins, otherUser } =
        await loadProcessedRequest();

      await createFullRedemptionRequestTest(
        params,
        stableCoins.usdc,
        stableCoins.dai,
        mTokens(1000),
        { from: otherUser },
      );

      await adjustFullRedemptionRateTest(timelockParams, 1, RATE_5, {
        underlyingError: {
          customErrorName: 'UnexpectedRequestStatus',
          args: [1, FrvStatus.Submitted],
        },
      });
    });

    it('should fail: the request does not exist', async () => {
      const { timelockParams } = await loadProcessedRequest();

      await adjustFullRedemptionRateTest(timelockParams, 1, RATE_5, {
        underlyingError: { customErrorName: 'RequestNotExists', args: [1] },
      });
    });

    it('should fail: a rate so small that nothing can be reserved', async () => {
      const { timelockParams } = await loadProcessedRequest();

      await adjustFullRedemptionRateTest(timelockParams, 0, 1, {
        underlyingError: { customErrorName: 'InvalidAmount' },
      });
    });

    it('should fail: the rate is zero', async () => {
      const { timelockParams } = await loadProcessedRequest();

      await adjustFullRedemptionRateTest(timelockParams, 0, 0, {
        underlyingError: { customErrorName: 'InvalidNewMTokenRate' },
      });
    });

    it('should fail: a call with no timelock', async () => {
      const { timelockParams } = await loadProcessedRequest();

      await adjustFullRedemptionRateTest(timelockParams, 0, parseUnits('10'), {
        withoutTimelock: true,
        revertCustomError: { customErrorName: 'SenderIsNotTimelock' },
      });
    });

    it('should fail: the caller is not an admin', async () => {
      const { timelockParams, user } = await loadProcessedRequest();

      await adjustFullRedemptionRateTest(timelockParams, 0, parseUnits('10'), {
        withoutTimelock: true,
        from: user,
        revertCustomError: acErrors.WMAC_HASNT_PERMISSION,
      });
    });
  });

  describe('allowance of a payment token', () => {
    const load = async () => {
      const fixture = await loadVault();
      const { params, stableCoins, user } = fixture;

      return {
        ...fixture,
        // a request of `user` for 1,000 mTokens, 5,000 USD, paid in USDC
        createRequest: (
          opt?: Parameters<typeof createFullRedemptionRequestTest>[4],
        ) =>
          createFullRedemptionRequestTest(
            params,
            stableCoins.usdc,
            stableCoins.usdc,
            mTokens(1000),
            { from: user, ...opt },
          ),
      };
    };

    it('an admin sets the allowance', async () => {
      const { params, stableCoins } = await load();

      await changeFrvTokenAllowanceTest(params, stableCoins.usdc, usd(10_000));
      await changeFrvTokenAllowanceTest(params, stableCoins.usdc, 0);
    });

    it('creation checks the allowance and does not decrease it', async () => {
      const { params, fullRedemptionVault, stableCoins, user, createRequest } =
        await load();

      await changeFrvTokenAllowanceTest(params, stableCoins.usdc, usd(5000));

      // exactly the allowance
      await createRequest();

      // 1,001 mTokens need 5,005 USDC
      await createFullRedemptionRequestTest(
        params,
        stableCoins.usdc,
        stableCoins.usdc,
        mTokens(1001),
        {
          from: user,
          revertCustomError: {
            customErrorName: 'AllowanceExceeded',
            args: [usd(5000), usd(5005)],
          },
        },
      );

      expect(
        await fullRedemptionVault.tokenAllowance(stableCoins.usdc.address),
      ).eq(usd(5000));
    });

    it('an allowance of zero means that the vault does not accept the token', async () => {
      const { params, stableCoins, user, createRequest } = await load();

      await changeFrvTokenAllowanceTest(params, stableCoins.usdc, 0);

      await createRequest({
        revertCustomError: {
          customErrorName: 'AllowanceExceeded',
          args: [0, usd(5000)],
        },
      });

      // another payment token still works
      await createFullRedemptionRequestTest(
        params,
        stableCoins.dai,
        stableCoins.usdc,
        mTokens(1000),
        { from: user },
      );
    });

    it('the check at creation is after the token fee', async () => {
      const { params, stableCoins, user } = await load();
      const create = (
        opt?: Parameters<typeof createFullRedemptionRequestTest>[4],
      ) =>
        createFullRedemptionRequestTest(
          params,
          stableCoins.dai,
          stableCoins.usdc,
          mTokens(1000),
          { from: user, ...opt },
        );

      // dai has a token fee of 1%, so 5,000 USD need 4,950 DAI
      await changeFrvTokenAllowanceTest(
        params,
        stableCoins.dai,
        usd('4949.99'),
      );
      await create({
        revertCustomError: {
          customErrorName: 'AllowanceExceeded',
          args: [usd('4949.99'), usd(4950)],
        },
      });

      await changeFrvTokenAllowanceTest(params, stableCoins.dai, usd(4950));
      await create();
    });

    it('the check at creation counts a deposit in mTokens', async () => {
      const { params, stableCoins, mTBILL, user } = await load();
      const create = (
        opt?: Parameters<typeof createFullRedemptionRequestTest>[4],
      ) =>
        createFullRedemptionRequestTest(
          params,
          stableCoins.usdc,
          mTBILL,
          mTokens(1000),
          { from: user, ...opt },
        );

      // 1,000 mTokens and a deposit of 20 mTokens need 5,100 USDC
      await changeFrvTokenAllowanceTest(params, stableCoins.usdc, usd(5099));
      await create({
        revertCustomError: {
          customErrorName: 'AllowanceExceeded',
          args: [usd(5099), usd(5100)],
        },
      });

      await changeFrvTokenAllowanceTest(params, stableCoins.usdc, usd(5100));
      await create();
    });

    it('processing decreases the allowance by the reserved amount', async () => {
      const { params, fullRedemptionVault, stableCoins, createRequest } =
        await load();

      await changeFrvTokenAllowanceTest(params, stableCoins.usdc, usd(12_000));
      await createRequest();
      await mintToken(stableCoins.usdc, fullRedemptionVault, 5000);

      await processFullRedemptionRequestTest(params, 0, RATE_5);

      expect(
        await fullRedemptionVault.tokenAllowance(stableCoins.usdc.address),
      ).eq(usd(7000));
    });

    it('should fail: processing needs more than the allowance left', async () => {
      const { params, fullRedemptionVault, stableCoins, createRequest } =
        await load();
      const revertCustomError = {
        customErrorName: 'AllowanceExceeded',
        args: [usd(4999), usd(5000)],
      };

      await changeFrvTokenAllowanceTest(params, stableCoins.usdc, usd(5000));
      await createRequest();
      await mintToken(stableCoins.usdc, fullRedemptionVault, 5000);

      // the allowance goes down after the request is created
      await changeFrvTokenAllowanceTest(params, stableCoins.usdc, usd(4999));

      await processFullRedemptionRequestTest(params, 0, RATE_5, {
        revertCustomError,
      });
      await safeProcessFullRedemptionRequestsTest(params, [0], 'saved', {
        revertCustomError,
      });
    });

    it('a higher rate decreases the allowance by the difference, a lower rate does not give it back', async () => {
      const { params, fullRedemptionVault, stableCoins, createRequest } =
        await load();
      const allowance = () =>
        fullRedemptionVault.tokenAllowance(stableCoins.usdc.address);

      await changeFrvTokenAllowanceTest(params, stableCoins.usdc, usd(6000));
      await createRequest();
      await mintToken(stableCoins.usdc, fullRedemptionVault, 5050);
      await processFullRedemptionRequestTest(params, 0, RATE_5);
      expect(await allowance()).eq(usd(1000));

      // reserved 5,000 to 5,050
      await safeAdjustFullRedemptionRateTest(params, 0, parseUnits('5.05'));
      expect(await allowance()).eq(usd(950));

      // reserved 5,050 to 4,950
      await safeAdjustFullRedemptionRateTest(params, 0, parseUnits('4.95'));
      expect(await allowance()).eq(usd(950));
    });

    it('should fail: a higher rate needs more than the allowance left', async () => {
      const { params, fullRedemptionVault, stableCoins, createRequest } =
        await load();

      await changeFrvTokenAllowanceTest(params, stableCoins.usdc, usd(5010));
      await createRequest();
      await mintToken(stableCoins.usdc, fullRedemptionVault, 5050);
      await processFullRedemptionRequestTest(params, 0, RATE_5);

      // 10 USDC of allowance are left. The new rate needs 50 USDC more
      await safeAdjustFullRedemptionRateTest(params, 0, parseUnits('5.05'), {
        revertCustomError: {
          customErrorName: 'AllowanceExceeded',
          args: [usd(10), usd(50)],
        },
      });
    });

    it('a cancelled request uses no allowance', async () => {
      const { params, fullRedemptionVault, stableCoins, createRequest } =
        await load();

      await changeFrvTokenAllowanceTest(params, stableCoins.usdc, usd(5000));
      await createRequest();
      await cancelFullRedemptionRequestTest(params, 0);

      expect(
        await fullRedemptionVault.tokenAllowance(stableCoins.usdc.address),
      ).eq(usd(5000));
    });

    it('an allowance with no limit is not decreased', async () => {
      const { params, fullRedemptionVault, stableCoins, createRequest } =
        await load();

      // the fixture gives each stable token an allowance with no limit
      await createRequest();
      await mintToken(stableCoins.usdc, fullRedemptionVault, 5050);
      await processFullRedemptionRequestTest(params, 0, RATE_5);
      await safeAdjustFullRedemptionRateTest(params, 0, parseUnits('5.05'));

      expect(
        await fullRedemptionVault.tokenAllowance(stableCoins.usdc.address),
      ).eq(constants.MaxUint256);
    });

    it('should fail: the caller is not an admin', async () => {
      const { params, stableCoins, user } = await load();

      await changeFrvTokenAllowanceTest(params, stableCoins.usdc, 1, {
        from: user,
        revertCustomError: acErrors.WMAC_HASNT_PERMISSION,
      });
    });
  });

  describe('minimum request size', () => {
    // the minimum is 10,000 USD. 1 mToken is 5 USD
    const load = async () => {
      const fixture = await loadVault();

      await setFrvSettingTest(fixture.params, 'minRequestAmount', usd(10_000));

      return fixture;
    };

    it('a request of exactly the minimum can be created, a smaller one cannot', async () => {
      const { params, stableCoins, user } = await load();

      // 1,999 mTokens are 9,995 USD
      await createFullRedemptionRequestTest(
        params,
        stableCoins.usdc,
        stableCoins.usdc,
        mTokens(1999),
        {
          from: user,
          revertCustomError: {
            customErrorName: 'AmountLessThanMin',
            args: [usd(9995), usd(10_000)],
          },
        },
      );

      await createFullRedemptionRequestTest(
        params,
        stableCoins.usdc,
        stableCoins.usdc,
        mTokens(2000),
        { from: user },
      );
    });

    it('a wallet that is free from the minimum creates a small request', async () => {
      const { params, stableCoins, user, otherUser } = await load();

      await freeFromFrvMinAmountTest(params, user, true);

      await createFullRedemptionRequestTest(
        params,
        stableCoins.usdc,
        stableCoins.usdc,
        mTokens(1),
        { from: user },
      );

      // the minimum still holds for another wallet
      await createFullRedemptionRequestTest(
        params,
        stableCoins.usdc,
        stableCoins.usdc,
        mTokens(1),
        {
          from: otherUser,
          revertCustomError: { customErrorName: 'AmountLessThanMin' },
        },
      );

      // and for the same wallet after an admin takes the mark away
      await freeFromFrvMinAmountTest(params, user, false);
      await createFullRedemptionRequestTest(
        params,
        stableCoins.usdc,
        stableCoins.usdc,
        mTokens(1),
        {
          from: user,
          revertCustomError: { customErrorName: 'AmountLessThanMin' },
        },
      );
    });

    it('should fail: the same value twice', async () => {
      const { params, user } = await load();

      await freeFromFrvMinAmountTest(params, user, false, {
        revertCustomError: {
          customErrorName: 'SameAddressValue',
          args: [user.address],
        },
      });

      await freeFromFrvMinAmountTest(params, user, true);
      await freeFromFrvMinAmountTest(params, user, true, {
        revertCustomError: {
          customErrorName: 'SameAddressValue',
          args: [user.address],
        },
      });
    });

    it('should fail: the caller is not an admin', async () => {
      const { params, user } = await load();

      await freeFromFrvMinAmountTest(params, user, true, {
        from: user,
        revertCustomError: acErrors.WMAC_HASNT_PERMISSION,
      });
    });
  });

  describe('service fee waiver', () => {
    it('a wallet with a waiver pays the deposit and the token fee, and no service fee', async () => {
      const { params, fullRedemptionVault, stableCoins, user } =
        await loadVault();

      await setFrvServiceFeeWaivedTest(params, user, true);

      await createFullRedemptionRequestTest(
        params,
        stableCoins.dai,
        stableCoins.usdc,
        mTokens(1000),
        { from: user },
      );

      const request = await fullRedemptionVault.getRequest(0);
      expect(request.serviceFee).eq(0);
      expect(request.depositLeft).eq(usd(100));
      // the token fee of dai in the linked RV
      expect(request.feePercent).eq(100);
      expect(await stableCoins.usdc.balanceOf(fullRedemptionVault.address)).eq(
        parseUnits('100', 8),
      );
    });

    it('a request with no service fee can be completed', async () => {
      const { params, fullRedemptionVault, stableCoins, user } =
        await loadVault();

      await setFrvServiceFeeWaivedTest(params, user, true);
      await createFullRedemptionRequestTest(
        params,
        stableCoins.usdc,
        stableCoins.usdc,
        mTokens(1000),
        { from: user },
      );
      await mintToken(stableCoins.usdc, fullRedemptionVault, 5000);
      await processFullRedemptionRequestTest(params, 0, RATE_5);

      await claimFullRedemptionTest(params, 0, mTokens(1000), { from: user });
    });

    it('a waiver does not change a request that exists', async () => {
      const { params, fullRedemptionVault, stableCoins, user } =
        await loadVault();

      await createFullRedemptionRequestTest(
        params,
        stableCoins.usdc,
        stableCoins.usdc,
        mTokens(1000),
        { from: user },
      );

      await setFrvServiceFeeWaivedTest(params, user, true);

      expect((await fullRedemptionVault.getRequest(0)).serviceFee).eq(
        usd(4000),
      );

      // without the waiver the wallet pays the service fee again
      await setFrvServiceFeeWaivedTest(params, user, false);
      await createFullRedemptionRequestTest(
        params,
        stableCoins.usdc,
        stableCoins.usdc,
        mTokens(1000),
        { from: user },
      );
      expect((await fullRedemptionVault.getRequest(1)).serviceFee).eq(
        usd(4000),
      );
    });

    it('should fail: the same value twice', async () => {
      const { params, user } = await loadVault();

      await setFrvServiceFeeWaivedTest(params, user, false, {
        revertCustomError: { customErrorName: 'SameBoolValue', args: [false] },
      });

      await setFrvServiceFeeWaivedTest(params, user, true);
      await setFrvServiceFeeWaivedTest(params, user, true, {
        revertCustomError: { customErrorName: 'SameBoolValue', args: [true] },
      });
    });

    it('should fail: the caller is not an admin', async () => {
      const { params, user } = await loadVault();

      await setFrvServiceFeeWaivedTest(params, user, true, {
        from: user,
        revertCustomError: acErrors.WMAC_HASNT_PERMISSION,
      });
    });
  });

  describe('one active request for each wallet', () => {
    // the fixture has the rule off. Here it is on
    const load = async () => {
      const fixture = await loadVault();
      const { params, stableCoins } = fixture;

      await setFrvEnforceRequestUnicityTest(params, true);

      return {
        ...fixture,
        createRequest: (
          opt: Parameters<typeof createFullRedemptionRequestTest>[4],
        ) =>
          createFullRedemptionRequestTest(
            params,
            stableCoins.usdc,
            stableCoins.usdc,
            mTokens(1000),
            opt,
          ),
      };
    };

    const activeRequestExists = (wallet: { address: string }) => ({
      customErrorName: 'ActiveRequestExists',
      args: [wallet.address],
    });

    it('should fail: a second request of a wallet that has an active request', async () => {
      const { user, otherUser, createRequest } = await load();

      await createRequest({ from: user });
      await createRequest({
        from: user,
        revertCustomError: activeRequestExists(user),
      });

      // another wallet is not stopped
      await createRequest({ from: otherUser });
    });

    it('a processed request is still active', async () => {
      const { params, fullRedemptionVault, stableCoins, user, createRequest } =
        await load();

      await createRequest({ from: user });
      await mintToken(stableCoins.usdc, fullRedemptionVault, 5000);
      await processFullRedemptionRequestTest(params, 0, RATE_5);
      await claimFullRedemptionTest(params, 0, mTokens(250), { from: user });

      await createRequest({
        from: user,
        revertCustomError: activeRequestExists(user),
      });
    });

    it('a wallet can create a request again after its request is cancelled', async () => {
      const { params, user, createRequest } = await load();

      await createRequest({ from: user });
      await cancelFullRedemptionRequestTest(params, 0);

      await createRequest({ from: user });
    });

    it('a wallet can create a request again after its request is completed', async () => {
      const { params, fullRedemptionVault, stableCoins, user, createRequest } =
        await load();

      await createRequest({ from: user });
      await mintToken(stableCoins.usdc, fullRedemptionVault, 5000);
      await processFullRedemptionRequestTest(params, 0, RATE_5);
      await claimFullRedemptionTest(params, 0, mTokens(1000), { from: user });

      await createRequest({ from: user });
    });

    it('a wallet can create a request again after its request is reallocated', async () => {
      const { params, fullRedemptionVault, stableCoins, user, createRequest } =
        await load();

      await createRequest({ from: user });
      await mintToken(stableCoins.usdc, fullRedemptionVault, 5000);
      await processFullRedemptionRequestTest(params, 0, RATE_5);
      await increase(days(30) + 1);
      await reallocateFullRedemptionTest(params, 0);

      await createRequest({ from: user });
    });

    it('with the rule off a wallet has several requests, and all of them count when the rule is on again', async () => {
      const { params, fullRedemptionVault, user, createRequest } = await load();

      await setFrvEnforceRequestUnicityTest(params, false);
      await createRequest({ from: user });
      await createRequest({ from: user });
      expect(await fullRedemptionVault.activeRequests(user.address)).eq(2);

      await setFrvEnforceRequestUnicityTest(params, true);

      await cancelFullRedemptionRequestTest(params, 0);
      await createRequest({
        from: user,
        revertCustomError: activeRequestExists(user),
      });

      await cancelFullRedemptionRequestTest(params, 1);
      await createRequest({ from: user });
    });

    it('should fail: the same value twice', async () => {
      const { params } = await load();

      await setFrvEnforceRequestUnicityTest(params, true, {
        revertCustomError: { customErrorName: 'SameBoolValue', args: [true] },
      });
    });

    it('should fail: the caller is not an admin', async () => {
      const { params, user } = await load();

      await setFrvEnforceRequestUnicityTest(params, false, {
        from: user,
        revertCustomError: acErrors.WMAC_HASNT_PERMISSION,
      });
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
        fn: 'safeProcessAtCustomRateBulk(uint256[],uint256)',
        state: 'submitted',
        run: ({ params }, from, id) =>
          safeProcessFullRedemptionRequestsTest(params, [id], RATE_5, {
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
        const ctx = await loadVault();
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
      const ctx = await loadVault();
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
      const ctx = await loadVault();
      const {
        timelockParams,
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
        timelockParams,
        fullRedemptionVault.address,
        data,
        {},
        { from: operator },
      );
      await increase(days(2));
      await executeTimelockOperationTester(
        timelockParams,
        fullRedemptionVault.address,
        data,
        operator.address,
      );

      expect(await fullRedemptionVault.serviceFeeReceiver()).eq(
        otherAccount.address,
      );
    });

    it('an account with only the permission for adjustRate changes a rate with no limit through the timelock, and cannot call it directly', async () => {
      const ctx = await loadVault();
      const {
        timelockParams,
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
        timelockParams,
        fullRedemptionVault.address,
        data,
        {},
        { from: operator },
      );
      await increase(days(2));
      await executeTimelockOperationTester(
        timelockParams,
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
  });

  describe('a paused admin function fails for an admin too', () => {
    const bounded = FRV_BOUNDED_SETTINGS.map(
      (setting) => `set${setting[0].toUpperCase()}${setting.slice(1)}`,
    );

    const functions: [signature: string, args: unknown[]][] = [
      ...bounded.map((name): [string, unknown[]] => [`${name}(uint256)`, [1]]),
      ...bounded.map((name): [string, unknown[]] => [
        `${name}Bounds((uint256,uint256))`,
        [{ min: 0, max: 1 }],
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
        const { pauseParams, fullRedemptionVault, owner } = await loadVault();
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
      const ctx = await loadVault();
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
