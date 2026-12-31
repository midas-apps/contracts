import { loadFixture, time } from '@nomicfoundation/hardhat-network-helpers';
import { expect } from 'chai';
import { constants, utils } from 'ethers';
import hre from 'hardhat';

import { rejects } from 'node:assert/strict';

import {
  baseInitParamsDv,
  depositVaultSuits,
} from './suits/deposit-vault.suits';

import {
  roleGrantDepositVaultPriority,
  roleGrantRedemptionVaultPriority,
  defaultDepositVaultPriority,
  routingRedemptionVaultPriority,
} from '../../scripts/deploy/common/vault-resolver';
import { assertUsdyVaults } from '../../scripts/deploy/common/vault-role-guard';
import {
  DepositVaultWithUSDYTest,
  OndoFeesMock__factory,
  OndoInstantManagerMock__factory,
} from '../../typechain-types';
import { defaultDeploy } from '../common/fixtures';
import {
  invalidUsdyParams,
  usdyParams,
  setupUsdy,
  UsdyFixture,
  depositUsdy,
  cash,
  usd,
  setTariff,
  paidTariffs,
  dvId,
  rvId,
  checkUsdySetter,
  checkUsdyManager,
} from '../common/usdy.helpers';
import {
  deployDvWithUsdyTest,
  initializeDvWithUsdy,
} from '../common/vault-initializer.helpers';

depositVaultSuits(
  'DepositVaultWithUSDY',
  defaultDeploy,
  { createNew: deployDvWithUsdyTest, key: 'depositVaultWithUSDY' },
  async (f) => {
    const vault = f.depositVaultWithUSDY;
    expect(await vault.usdc()).eq(f.stableCoins.usdc6.address);
    expect(await vault.usdy()).eq(f.usdyToken.address);
    expect(await vault.usdyManager()).eq(f.ondoManager.address);
    expect(await vault.redemptionVaultPaired()).eq(
      f.redemptionVaultWithUSDY.address,
    );
    expect(await vault.usdyDepositsEnabled()).eq(false);
    expect(await vault.autoInvestFallbackEnabled()).eq(false);
  },
  {
    deployUninitialized: (f) => deployDvWithUsdyTest(f.owner),
    initialize: async (f, params, opt) => {
      await initializeDvWithUsdy(
        { ...baseInitParamsDv(f), ...usdyParams(f), ...params },
        opt?.contract as DepositVaultWithUSDYTest | undefined,
        opt,
      );
    },
    extraParamCases: invalidUsdyParams,
  },
  depositStrategy,
);

function instant(
  { dv, user, usdc }: UsdyFixture,
  amount = usd(300),
  token = usdc.address,
) {
  return dv
    .connect(user)
    ['depositInstant(address,uint256,uint256,bytes32)'](
      token,
      amount,
      0,
      constants.HashZero,
    );
}

function request(
  { dv, user, usdc }: UsdyFixture,
  share: number,
  token = usdc.address,
) {
  return dv
    .connect(user)
    ['depositRequest(address,uint256,bytes32,address,uint256,uint256,address)'](
      token,
      usd(50),
      constants.HashZero,
      user.address,
      share,
      0,
      user.address,
    );
}

function depositStrategy() {
  describe('USDY deployment', () => {
    it('checks both vault tokens and validates a planned or stored receiver', async () => {
      const f = await loadFixture(setupUsdy);
      const pair = {
        token: f.mTBILL.address,
        depositVaultUsdy: f.dv.address,
        redemptionVaultUsdy: f.rv.address,
      };
      await assertUsdyVaults(hre, 'mTBILL', pair);
      await assertUsdyVaults(hre, 'mTBILL', pair, f.rv.address);
      await rejects(
        assertUsdyVaults(hre, 'mTBILL', {
          ...pair,
          redemptionVaultUsdy: f.redemptionVaultLoanSwapper.address,
        }),
        /redemptionVaultUsdy mToken/,
      );
      await rejects(
        assertUsdyVaults(hre, 'mTBILL', {
          ...pair,
          depositVaultUsdy: f.depositVaultMTokenLoan.address,
        }),
        /depositVaultUsdy mToken/,
      );
      await rejects(
        assertUsdyVaults(hre, 'mTBILL', pair, f.owner.address),
        /tokensReceiver/,
      );
      await f.dv.setTokensReceiver(f.owner.address);
      await rejects(assertUsdyVaults(hre, 'mTBILL', pair), /tokensReceiver/);
      await assertUsdyVaults(hre, 'mTBILL', pair, f.rv.address);
    });

    it('rejects a stale redemption fee link and allows an unpaired vault', async () => {
      const { dv, rv, mTBILL, owner } = await loadFixture(setupUsdy);
      const pair = {
        token: mTBILL.address,
        depositVaultUsdy: dv.address,
        redemptionVaultUsdy: rv.address,
      };
      await dv.setRedemptionVaultPaired(owner.address);
      for (const receiver of [undefined, rv.address])
        await rejects(
          assertUsdyVaults(hre, 'mTBILL', pair, receiver),
          /redemptionVaultPaired/,
        );
      await dv.setRedemptionVaultPaired(constants.AddressZero);
      await assertUsdyVaults(hre, 'mTBILL', pair);
    });

    it('selects the proxies for token roles only and preserves both bridge lists', () => {
      expect(roleGrantDepositVaultPriority).include('depositVaultUsdy');
      expect(roleGrantRedemptionVaultPriority).include('redemptionVaultUsdy');
      expect(defaultDepositVaultPriority).not.include('depositVaultUsdy');
      expect(routingRedemptionVaultPriority).not.include('redemptionVaultUsdy');
    });
  });

  describe('USDY purchases', () => {
    it('invests 300 USDC once, forwards only new USDY and mints to the recipient', async () => {
      const f = await loadFixture(setupUsdy);
      const { manager, dv, usdc, usdy, mTBILL, customRecipient } = f;
      await usdc.mint(dv.address, 7);
      await usdy.mint(dv.address, 9);
      await depositUsdy(f, 300, usd(240));
      const [event, ...rest] = await manager.queryFilter(
        manager.filters.Subscription(),
      );
      expect(rest).empty;
      expect(event.args).deep.eq([dv.address, cash(300), usd(240), cash(300)]);
      expect(await usdc.balanceOf(dv.address)).eq(7);
      expect(await usdy.balanceOf(dv.address)).eq(9);
      expect(await mTBILL.balanceOf(customRecipient.address)).eq(usd(300));
      const mints = await mTBILL.queryFilter(
        mTBILL.filters.Transfer(constants.AddressZero, customRecipient.address),
      );
      expect(mints).length(1);
    });

    it('floors USD before converting to USDY at non-par prices', async () => {
      const f = await loadFixture(setupUsdy);
      const { manager, dv, usdc, usdy } = f;
      const price = usd('1.20');
      await manager.setPrice(usdy.address, price);
      for (const rate of [usd(1), usd('0.999500123456789123')]) {
        await manager.setPrice(usdc.address, rate);
        const input = cash(300).add(1);
        const minimum = input.mul(rate).div(1000000).mul(usd(1)).div(price);
        await expect(instant(f, input.mul(10 ** 12)))
          .to.emit(manager, 'Subscription')
          .withArgs(dv.address, input, minimum, input);
      }
    });

    it('passes all positive slippage to the redemption vault', async () => {
      const f = await loadFixture(setupUsdy);
      await f.manager.setSettlement(usd(5), 0, 0);
      await depositUsdy(f, 300, usd(245));
    });

    it('forwards USDC without registration while purchases are disabled', async () => {
      const f = await loadFixture(setupUsdy);
      await f.dv.setUsdyDepositsEnabled(false);
      await f.manager.setUserID(f.dv.address, constants.HashZero);
      await f.manager.setUserID(f.rv.address, constants.HashZero);
      for (const share of [undefined, 0])
        await depositUsdy(f, 300, 0, share, cash(300));
      expect(await f.manager.queryFilter(f.manager.filters.Subscription()))
        .empty;
    });

    it('rejects another payment token on both routes even with fallback', async () => {
      const f = await loadFixture(setupUsdy);
      const token = f.stableCoins.usdc.address;
      await f.dv.addPaymentToken(
        token,
        f.dataFeed.address,
        0,
        constants.MaxUint256,
        true,
      );
      await f.dv.setAutoInvestFallbackEnabled(true);
      for (const trade of [
        () => instant(f, usd(50), token),
        () => request(f, 0, token),
      ]) {
        await expect(trade())
          .to.be.revertedWithCustomError(f.dv, 'UnsupportedToken')
          .withArgs(token);
      }
    });

    for (const share of [0, 5000]) {
      it(`invests both request portions at submission with ${share} bps instant`, async () => {
        const f = await loadFixture(setupUsdy);
        const { manager, dv, mTBILL, customRecipient } = f;
        const id = await dv.currentRequestId();
        await depositUsdy(f, 300, usd(240), share);
        const purchases = await manager.queryFilter(
          manager.filters.Subscription(),
        );
        expect(purchases).length(share ? 2 : 1);
        for (const purchase of purchases) {
          expect(purchase.args.input).eq(cash(share ? 150 : 300));
          expect(purchase.args.minimum).eq(usd(share ? 120 : 240));
        }
        expect(await mTBILL.balanceOf(customRecipient.address)).eq(
          usd(share ? 150 : 0),
        );
        await expect(dv.approveRequest(id, usd(1), false)).not.to.emit(
          manager,
          'Subscription',
        );
        expect(await mTBILL.balanceOf(customRecipient.address)).eq(usd(300));
      });
    }

    for (const paired of [false, true]) {
      for (const tariff of paidTariffs) {
        it(`blocks ${tariff} on ${
          paired ? 'paired redemption' : 'subscription'
        } and respects fallback`, async () => {
          const f = await loadFixture(setupUsdy);
          const { dv, manager, subscriptions, redemptions } = f;
          await setTariff(
            paired ? redemptions : subscriptions,
            paired ? rvId : dvId,
            tariff,
          );
          await expect(instant(f))
            .to.be.revertedWithCustomError(dv, 'AutoInvestFailed')
            .withArgs(utils.id('FeesNotMatched()').slice(0, 10));
          await dv.setAutoInvestFallbackEnabled(true);
          await depositUsdy(f, 300, 0, undefined, cash(300));
          expect(await manager.queryFilter(manager.filters.Subscription()))
            .empty;
        });
      }
      it(`does not mask missing ${
        paired ? 'redemption' : 'deposit'
      } registration with fallback`, async () => {
        const f = await loadFixture(setupUsdy);
        const vault = paired ? f.rv : f.dv;
        await f.dv.setAutoInvestFallbackEnabled(true);
        await f.manager.setUserID(vault.address, constants.HashZero);
        await expect(instant(f))
          .to.be.revertedWithCustomError(f.library, 'UnregisteredVault')
          .withArgs(vault.address);
      });
    }

    for (const state of ['none', 'both'] as const) {
      it(`rejects invalid subscriptions with ${state} active even with fallback`, async () => {
        const f = await loadFixture(setupUsdy);
        await setTariff(f.subscriptions, dvId, state);
        await f.dv.setAutoInvestFallbackEnabled(true);
        await expect(instant(f))
          .to.be.revertedWithCustomError(f.library, 'InvalidFeeConfig')
          .withArgs(f.dv.address);
      });
    }

    it('buys on a personal zero tariff', async () => {
      const f = await loadFixture(setupUsdy);
      await setTariff(f.subscriptions, dvId, 'personal zero');
      await depositUsdy(f, 300, usd(240));
    });

    for (const shared of [false, true]) {
      it(`only checks redemption fees when paired with ${
        shared ? 'one shared ID' : 'separate IDs'
      }`, async () => {
        const f = await loadFixture(setupUsdy);
        if (shared) await f.manager.setUserID(f.rv.address, dvId);
        await setTariff(f.redemptions, shared ? dvId : rvId, 'personal 5 bps');
        await expect(instant(f)).to.be.revertedWithCustomError(
          f.dv,
          'AutoInvestFailed',
        );
        await f.dv.setRedemptionVaultPaired(constants.AddressZero);
        expect(await f.dv.tokensReceiver()).eq(f.rv.address);
        await depositUsdy(f, 300, usd(240));
      });
    }

    it('checks exit fees through the paired manager', async () => {
      const f = await loadFixture(setupUsdy);
      const other = await new OndoInstantManagerMock__factory(f.owner).deploy(
        f.usdy.address,
        f.usdc.address,
      );
      await other.setUserID(f.rv.address, rvId);
      await setTariff(
        OndoFeesMock__factory.connect(
          await other.ondoRedemptionFees(),
          f.owner,
        ),
        rvId,
        '1 bps',
      );
      await f.rv.setUsdyManager(other.address);
      await expect(instant(f))
        .to.be.revertedWithCustomError(f.dv, 'AutoInvestFailed')
        .withArgs(utils.id('FeesNotMatched()').slice(0, 10));
    });

    it('rejects an unreadable peer even with fallback', async () => {
      const f = await loadFixture(setupUsdy);
      await f.dv.setRedemptionVaultPaired(f.user.address);
      await f.dv.setAutoInvestFallbackEnabled(true);
      await expect(instant(f)).reverted;
    });

    it('clears the allowance before falling back below the purchase minimum', async () => {
      const f = await loadFixture(setupUsdy);
      await expect(instant(f, usd('0.5')))
        .to.be.revertedWithCustomError(f.dv, 'AutoInvestFailed')
        .withArgs(utils.id('DepositAmountTooSmall()').slice(0, 10));
      await f.dv.setAutoInvestFallbackEnabled(true);
      await depositUsdy(f, 0.5, 0, undefined, cash('0.5'));
    });

    for (const share of [100, 9900]) {
      it(`rolls back both parts or forwards only the small part at ${share} bps`, async () => {
        const f = await loadFixture(setupUsdy);
        const { dv, rv, usdc, usdy, mTBILL, user } = f;
        const id = await dv.currentRequestId();
        const supply = await mTBILL.totalSupply();
        await expect(request(f, share))
          .to.be.revertedWithCustomError(dv, 'AutoInvestFailed')
          .withArgs(utils.id('DepositAmountTooSmall()').slice(0, 10));
        expect(await dv.currentRequestId()).eq(id);
        expect(await usdc.balanceOf(user.address)).eq(cash(10000));
        expect(await usdy.balanceOf(rv.address)).eq(0);
        expect(await mTBILL.totalSupply()).eq(supply);
        await dv.setAutoInvestFallbackEnabled(true);
        await request(f, share);
        expect(await usdc.balanceOf(rv.address)).eq(cash('0.5'));
        expect(await usdy.balanceOf(rv.address)).eq(usd('39.6'));
        expect(await usdc.balanceOf(user.address)).eq(cash(9950));
        expect(await usdc.allowance(dv.address, f.manager.address)).eq(0);
        expect(await dv.currentRequestId()).eq(id.add(1));
        expect(await mTBILL.totalSupply()).eq(
          supply.add(usd(50).mul(share).div(10000)),
        );
        expect(
          await f.manager.queryFilter(f.manager.filters.Subscription()),
        ).length(1);
      });
    }

    for (const fallback of [false, true]) {
      for (const short of ['credit', 'report']) {
        it(`rejects a short ${short} with fallback ${fallback}`, async () => {
          const f = await loadFixture(setupUsdy);
          await f.usdy.mint(f.dv.address, 1);
          await f.dv.setAutoInvestFallbackEnabled(fallback);
          await f.manager.setSettlement(
            short === 'credit' ? -1 : 0,
            short === 'report' ? -1 : 0,
            0,
          );
          await expect(instant(f))
            .to.be.revertedWithCustomError(f.dv, 'SlippageExceeded')
            .withArgs(usd(240), usd(240).sub(1));
          expect(await f.usdy.balanceOf(f.dv.address)).eq(1);
        });
      }
    }

    it('rejects one raw unit of unspent USDC', async () => {
      const f = await loadFixture(setupUsdy);
      await f.manager.setSettlement(0, 0, 1);
      await expect(instant(f)).to.be.revertedWithCustomError(
        f.dv,
        'AllowanceNotConsumed',
      );
    });

    it('rejects a short credit at the receiver', async () => {
      const f = await loadFixture(setupUsdy);
      await f.usdy.shortenTransfersTo(f.rv.address);
      await expect(instant(f))
        .to.be.revertedWithCustomError(f.dv, 'SlippageExceeded')
        .withArgs(usd(240), usd(240).sub(1));
    });

    it('does not mask a failed USDY transfer with fallback', async () => {
      const f = await loadFixture(setupUsdy);
      await f.dv.setAutoInvestFallbackEnabled(true);
      await f.usdy.rejectTransfersTo(f.rv.address);
      await expect(instant(f)).to.be.revertedWithCustomError(
        f.usdy,
        'TransferRejected',
      );
    });

    for (const token of ['usdc', 'usdy'] as const) {
      it(`rejects zero ${token} price before fallback`, async () => {
        const f = await loadFixture(setupUsdy);
        await f.dv.setAutoInvestFallbackEnabled(true);
        await f.manager.setPrice(f[token].address, 0);
        await expect(instant(f))
          .to.be.revertedWithCustomError(f.library, 'InvalidAssetPrice')
          .withArgs(f[token].address);
      });
    }

    it('rejects a zero quote after rounding', async () => {
      const f = await loadFixture(setupUsdy);
      await f.manager.setPrice(f.usdc.address, 1);
      await expect(instant(f, usd(1))).to.be.revertedWithCustomError(
        f.library,
        'ZeroMinimumOutput',
      );
    });

    it('invests the full payment while Midas fees reduce the mint', async () => {
      const f = await loadFixture(setupUsdy);
      await f.dv.setInstantFee(100);
      await depositUsdy(f, 300, usd(240));
      expect(await f.mTBILL.balanceOf(f.customRecipient.address)).eq(usd(297));
    });

    it('restricts all purchase settings and validates manager replacements', async () => {
      const f = await loadFixture(setupUsdy);
      await checkUsdySetter(f, f.dv, 'usdyDepositsEnabled', false);
      await checkUsdySetter(f, f.dv, 'autoInvestFallbackEnabled', true);
      await checkUsdySetter(
        f,
        f.dv,
        'redemptionVaultPaired',
        constants.AddressZero,
      );
      await checkUsdyManager(f, f.dv);
    });

    it('requires the configured delay for changing the purchase manager', async () => {
      const { dv, owner, accessControl, timelockManager, usdy, usdc } =
        await loadFixture(setupUsdy);
      const next = await new OndoInstantManagerMock__factory(owner).deploy(
        usdy.address,
        usdc.address,
      );
      const data = dv.interface.encodeFunctionData('setUsdyManager', [
        next.address,
      ]);
      await accessControl.setRoleDelayMult([
        { role: await dv.contractAdminRole(), delay: 3600 },
      ]);
      await expect(
        dv.setUsdyManager(next.address),
      ).to.be.revertedWithCustomError(dv, 'SenderIsNotTimelock');
      await timelockManager.scheduleTimelockOperation({
        target: dv.address,
        data,
      });
      await expect(
        timelockManager.executeTimelockOperation(dv.address, data, true),
      ).to.be.revertedWithCustomError(
        timelockManager,
        'TimelockOperationNotReady',
      );
      await time.increase(3600);
      await timelockManager.executeTimelockOperation(dv.address, data, true);
      expect(await dv.usdyManager()).eq(next.address);
    });
  });
}
