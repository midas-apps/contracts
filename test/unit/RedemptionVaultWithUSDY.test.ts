import { loadFixture } from '@nomicfoundation/hardhat-network-helpers';
import { expect } from 'chai';
import { constants } from 'ethers';
import { artifacts } from 'hardhat';

import {
  baseInitParamsRv,
  redemptionVaultSuits,
} from './suits/redemption-vault.suits';

import { RedemptionVaultWithUSDYTest } from '../../typechain-types';
import { defaultDeploy } from '../common/fixtures';
import {
  invalidUsdyParams,
  usdyParams,
  setupUsdy,
  UsdyFixture,
  depositUsdy,
  redeemUsdy,
  setupUsdyLoan,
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
  deployRvWithUsdyTest,
  initializeRvWithUsdy,
} from '../common/vault-initializer.helpers';

const unit = 10n ** 18n;
const usdcUnit = 10n ** 6n;
const scale = unit / usdcUnit;
const max = (1n << 256n) - 1n;
const split = 'redeemRequest(address,uint256,address,uint256,uint256,address)';
// Ethereum block 26,736,088.
const observedPrice = 1158468582235467649n;

redemptionVaultSuits(
  'RedemptionVaultWithUSDY',
  defaultDeploy,
  { createNew: deployRvWithUsdyTest, key: 'redemptionVaultWithUSDY' },
  async (f) => {
    const vault = f.redemptionVaultWithUSDY;
    expect(await vault.usdc()).eq(f.stableCoins.usdc6.address);
    expect(await vault.usdy()).eq(f.usdyToken.address);
    expect(await vault.usdyManager()).eq(f.ondoManager.address);
    expect(await vault.depositVaultPaired()).eq(constants.AddressZero);
    expect(await vault.maxExtraUsdc()).eq(0);
  },
  {
    deployUninitialized: (f) => deployRvWithUsdyTest(f.owner),
    initialize: async (f, params, opt) => {
      await initializeRvWithUsdy(
        {
          ...baseInitParamsRv(f),
          ...usdyParams(f),
          maxExtraUsdc: 0,
          ...params,
        },
        opt?.contract as RedemptionVaultWithUSDYTest | undefined,
        opt,
      );
    },
    extraParamCases: invalidUsdyParams,
  },
  redemptionStrategy,
);

// Independent forward calculation in the manager's native units, with zero fees.
function proceeds(input: bigint, usdcPrice: bigint, usdyPrice: bigint) {
  const grossUsd = (input * usdyPrice) / unit;
  return (grossUsd * usdcUnit) / usdcPrice;
}

// Search forward quotes without using the library's inverse or rounding helpers.
function firstInput(high: bigint, matches: (input: bigint) => boolean) {
  let low = 0n;
  while (low < high) {
    const mid = (low + high) / 2n;
    if (matches(mid)) high = mid;
    else low = mid + 1n;
  }
  return low;
}

// Find the feasible interval with forward calculations only. Its lower endpoint
// is the only input allowed to pay more than the rounded gap.
function forwardSale(
  bounds: {
    inventory: bigint;
    minimum: bigint;
    usdcPrice: bigint;
    usdyPrice: bigint;
  },
  target: bigint,
  cap: bigint,
) {
  if (target === 0n) return 0n;
  const { inventory, minimum, usdcPrice, usdyPrice } = bounds;
  const quote = (s: bigint) => proceeds(s, usdcPrice, usdyPrice);
  const gross = (s: bigint) => (s * usdyPrice) / unit;
  const start = firstInput(inventory + 1n, (s) => gross(s) >= minimum);
  if (start > inventory) return 0n;
  if (quote(start) > target) return quote(start) - target <= cap ? start : 0n;

  const last = firstInput(inventory + 1n, (s) => quote(s) > target) - 1n;
  const best = quote(last);
  if (best === 0n) return 0n;
  return firstInput(last, (s) => gross(s) >= minimum && quote(s) >= best);
}

// The shared suites restore an earlier snapshot between the two files.
const saleFixture = () => setupUsdy();

async function withReserve() {
  const f = await loadFixture(saleFixture);
  await f.usdy.mint(f.rv.address, usd(500));
  return f;
}

function payout({ rv, usdc, user }: UsdyFixture, amount = 300) {
  return rv
    .connect(user)
    ['redeemInstant(address,uint256,uint256)'](usdc.address, usd(amount), 0);
}

async function expectLpInstead(f: UsdyFixture) {
  const { rv, usdc, usdy, user, manager } = f;
  const before = await usdy.balanceOf(rv.address);
  const balance = await usdc.balanceOf(user.address);
  const loan = await rv.currentLoanRequestId();
  await setupUsdyLoan(f, 300);
  await expect(payout(f)).not.to.emit(manager, 'Redemption');
  expect(await usdc.balanceOf(user.address)).eq(balance.add(cash(300)));
  expect(await usdy.balanceOf(rv.address)).eq(before);
  expect(await usdy.allowance(rv.address, manager.address)).eq(0);
  expect((await rv.loanRequests(loan)).amountTokenOut).eq(usd(300));
}

function redemptionStrategy() {
  describe('USDY sales', () => {
    for (const extra of [0, 5]) {
      it(`returns the balance increase in base 18 with ${extra} extra USDC`, async () => {
        const { rv, usdc, manager } = await withReserve();
        await manager.setSettlement(cash(extra), 0, 0);
        expect(
          await rv.callStatic.checkAndRedeemUSDY(usdc.address, cash(300)),
        ).eq(usd(300 + extra));
        await expect(rv.checkAndRedeemUSDY(usdc.address, cash(300)))
          .to.emit(manager, 'Redemption')
          .withArgs(rv.address, usd(240), cash(300), usd(240));
      });
    }

    it('sells the purchased reserve to cover a 300 USDC gap without a loan', async () => {
      const f = await loadFixture(saleFixture);
      await depositUsdy(f, 300, usd(240));
      await f.usdc.mint(f.rv.address, cash(700));
      const tx = await redeemUsdy(f, 1000, usd(240));
      await expect(tx)
        .to.emit(f.manager, 'Redemption')
        .withArgs(f.rv.address, usd(240), cash(300), usd(240));
      expect(
        await f.manager.queryFilter(f.manager.filters.Redemption()),
      ).length(1);
    });

    it('uses the existing reserve while purchases are off', async () => {
      const f = await withReserve();
      await f.dv.setUsdyDepositsEnabled(false);
      await redeemUsdy(f, 300, usd(240));
    });

    it('uses cash before USDY and USDY before the LP', async () => {
      const f = await withReserve();
      await setupUsdyLoan(f, 1000);
      await f.usdc.mint(f.rv.address, cash(1400));
      await expect(await redeemUsdy(f, 700, 0)).not.to.emit(
        f.manager,
        'Redemption',
      );
      await redeemUsdy(f, 1000, usd(240));
    });

    it('borrows only the shortfall after a partial sale or reverts the entire payout', async () => {
      const f = await loadFixture(saleFixture);
      const { rv, usdc, usdy, manager, mTBILL } = f;
      await usdc.mint(rv.address, cash(700));
      await usdy.mint(rv.address, usd(160));
      const supply = await mTBILL.totalSupply();
      const loan = await rv.currentLoanRequestId();
      await expect(payout(f, 1000)).reverted;
      expect(await mTBILL.totalSupply()).eq(supply);
      expect(await usdy.balanceOf(rv.address)).eq(usd(160));
      expect(await usdc.balanceOf(rv.address)).eq(cash(700));
      expect(await manager.queryFilter(manager.filters.Redemption())).empty;
      await setupUsdyLoan(f, 500);
      await redeemUsdy(f, 1000, usd(160));
      expect((await rv.loanRequests(loan)).amountTokenOut).eq(usd(100));
    });

    for (const withFee of [false, true]) {
      it(`counts the LP proceeds once when borrowing first, fee ${withFee}`, async () => {
        const f = await withReserve();
        const { rv, usdc, manager } = f;
        await setupUsdyLoan(f, withFee ? 300 : 100);
        await rv.setPreferLoanLiquidity(true);
        if (withFee) await rv.setInstantFee(100);
        else await usdc.mint(rv.address, cash(700));
        const input = usd(withFee ? '158.4' : 160);
        const tx = await redeemUsdy(f, withFee ? 500 : 1000, input);
        await expect(tx)
          .to.emit(manager, 'Redemption')
          .withArgs(rv.address, input, cash(withFee ? 198 : 200), input);
        expect(await usdc.balanceOf(rv.address)).eq(0);
      });
    }

    for (const cap of [0, 699999, 700000]) {
      it(`enforces a surplus cap of ${cap} raw USDC at the minimum sale`, async () => {
        const f = await withReserve();
        const { rv, usdc, manager } = f;
        await rv.setMaxExtraUsdc(cap);
        await usdc.mint(rv.address, cash('299.7'));
        if (cap === 700000) {
          await expect(payout(f))
            .to.emit(manager, 'Redemption')
            .withArgs(rv.address, usd('0.8'), cash(1), usd('0.8'));
          expect(await usdc.balanceOf(rv.address)).eq(700000);
        } else {
          expect(
            await rv.callStatic.checkAndRedeemUSDY(usdc.address, cash(300)),
          ).eq(0);
          await expect(payout(f)).reverted;
        }
      });
    }

    for (const order of ['no LP', 'cash first', 'LP first']) {
      it(`rechecks the surplus after one additional raw USDC with ${order}`, async () => {
        const f = await withReserve();
        const { rv, usdc, manager } = f;
        await rv.setMaxExtraUsdc(700000);
        const first = order === 'LP first';
        if (order !== 'no LP') await setupUsdyLoan(f, 100);
        if (first) await rv.setPreferLoanLiquidity(true);
        await usdc.mint(rv.address, cash(first ? '199.7' : '299.7'));
        expect((await rv.saleAmounts(usd('0.3'))).usdcOut).eq(cash(1));
        await usdc.mint(rv.address, 1);
        expect((await rv.saleAmounts(usd('0.299999'))).usdcOut).eq(0);
        if (order === 'cash first') {
          const loan = await rv.currentLoanRequestId();
          await expect(payout(f)).not.to.emit(manager, 'Redemption');
          expect((await rv.loanRequests(loan)).amountTokenOut).eq(
            usd('0.299999'),
          );
        } else await expect(payout(f)).reverted;
      });
    }

    it('needs one raw USDC in cash to redeem the entire purchase without an LP at the same price', async () => {
      const f = await loadFixture(saleFixture);
      const { rv, user, usdc, usdy, manager, mTBILL } = f;
      await manager.setPrice(usdy.address, observedPrice);
      const inventory = 258962568860605226781n;
      await depositUsdy(f, 300, inventory);
      const balance = await usdc.balanceOf(user.address);
      const supply = await mTBILL.totalSupply();
      const loan = await rv.currentLoanRequestId();

      expect(await rv.loanLp()).eq(constants.AddressZero);
      expect(await usdc.balanceOf(rv.address)).eq(0);
      expect((await rv.saleAmounts(usd(300))).usdcOut).eq(299999999);
      await expect(payout(f)).revertedWith(
        'ERC20: transfer amount exceeds balance',
      );
      expect(await usdy.balanceOf(rv.address)).eq(inventory);
      expect(await mTBILL.totalSupply()).eq(supply);
      expect(await usdc.balanceOf(user.address)).eq(balance);

      await usdc.mint(rv.address, 1);
      await payout(f);
      expect(await usdc.balanceOf(user.address)).eq(balance.add(cash(300)));
      expect(await usdc.balanceOf(rv.address)).eq(0);
      expect(await mTBILL.totalSupply()).eq(supply.sub(usd(300)));
      expect(await rv.currentLoanRequestId()).eq(loan);
    });

    it('requires a swapper minimum exemption for the final raw USDC unit', async () => {
      const f = await loadFixture(saleFixture);
      const {
        manager,
        usdy,
        usdc,
        rv,
        redemptionVaultLoanSwapper: swapper,
      } = f;
      await manager.setPrice(usdy.address, observedPrice);
      const inventory = 258962568860605226781n;
      await depositUsdy(f, 300, inventory);
      await setupUsdyLoan(f, 10);
      await swapper.setMinAmount(usd(10));
      expect(
        await rv.callStatic.checkAndRedeemUSDY(usdc.address, cash(300)),
      ).eq(usd('299.999999'));
      await expect(payout(f)).reverted;
      expect(await usdy.balanceOf(rv.address)).eq(inventory);
      await swapper.freeFromMinAmount(rv.address, true);
      const loan = await rv.currentLoanRequestId();
      const input = inventory - 863208562868n;
      await expect(payout(f))
        .to.emit(manager, 'Redemption')
        .withArgs(rv.address, input, 299999999, input);
      expect((await rv.loanRequests(loan)).amountTokenOut).eq(scale);
      expect(await usdc.balanceOf(rv.address)).eq(0);
    });

    it('reloads a raised minimum and still allows larger sales', async () => {
      const { rv, manager } = await withReserve();
      await rv.setMaxExtraUsdc(700000);
      expect((await rv.saleAmounts(usd('0.3'))).usdcOut).eq(cash(1));
      await manager.setMinimums(unit, usd(100));
      expect((await rv.saleAmounts(usd('0.3'))).usdyIn).eq(0);
      expect((await rv.saleAmounts(usd(300))).usdcOut).eq(cash(300));
    });

    for (const bound of ['router cash', 'rate limit']) {
      it(`leaves the full gap to the LP when Ondo rejects the sale for insufficient ${bound}`, async () => {
        const f = await withReserve();
        const { rv, manager, usdc, usdy } = f;
        const router = bound === 'router cash';
        if (router) await manager.setRouterCash(cash(200));
        else await manager.setGlobalLimit(usd(200));

        expect((await rv.saleAmounts(usd(300))).usdcOut).eq(cash(300));
        await expect(
          rv.checkAndRedeemUSDY(usdc.address, cash(300)),
        ).to.be.revertedWithCustomError(
          manager,
          router ? 'InsufficientWithdrawTokens' : 'RateLimitExceeded',
        );
        await expect(payout(f)).reverted;
        expect(await usdy.balanceOf(rv.address)).eq(usd(500));
        expect(await usdy.allowance(rv.address, manager.address)).eq(0);
        await expectLpInstead(f);
      });
    }

    it('requires enough inventory for the minimum sale', async () => {
      const { rv, usdy } = await loadFixture(saleFixture);
      await rv.setMaxExtraUsdc(700000);
      const minimum = usd('0.8');
      await usdy.mint(rv.address, minimum.sub(1));
      expect((await rv.saleAmounts(usd('0.3'))).usdyIn).eq(0);
      await usdy.mint(rv.address, 1);
      const { usdyIn, usdcOut } = await rv.saleAmounts(usd('0.3'));
      expect(usdyIn).eq(minimum);
      expect(usdcOut).eq(usdcUnit);
    });

    const regular = {
      inventory: 500n * unit,
      minimum: unit,
      usdcPrice: unit,
      usdyPrice: observedPrice,
    };
    for (const [label, overrides] of [
      ['ordinary liquidity', {}],
      ['limited inventory', { inventory: 125n * unit + 1n }],
      ['USDC below par', { usdcPrice: 999500123456789123n }],
      ['USDC above par', { usdcPrice: 1003000000000000001n }],
      ['a raised minimum', { minimum: 100n * unit }],
    ] as const) {
      it(`matches forward search across gaps and caps with ${label}`, async () => {
        const { rv, manager, usdy, usdc } = await withReserve();
        const holdings = 500n * unit;
        const sale = (gap = 300n * unit) => rv.saleAmounts(gap);
        const bounds = { ...regular, ...overrides };
        if (bounds.inventory < holdings) {
          await usdy.burn(rv.address, holdings - bounds.inventory);
        }
        await manager.setMinimums(unit, bounds.minimum);
        await manager.setPrice(usdc.address, bounds.usdcPrice);
        await manager.setPrice(usdy.address, bounds.usdyPrice);
        const gaps = [
          0n,
          1n,
          300000n * scale,
          unit - scale,
          unit,
          unit + 1n,
          100n * unit,
          300n * unit + 1n,
        ];
        for (const cap of [0n, 700000n, max]) {
          await rv.setMaxExtraUsdc(cap);
          for (const gap of gaps) {
            const target = (gap + scale - 1n) / scale;
            const expected = forwardSale(bounds, target, cap);
            const output = proceeds(
              expected,
              bounds.usdcPrice,
              bounds.usdyPrice,
            );
            const { usdyIn, usdcOut } = await sale(gap);
            const context = `gap=${gap}, cap=${cap}`;
            expect(usdyIn, context).to.equal(expected);
            expect(usdcOut, context).to.equal(output);
          }
        }
      });
    }

    it('matches forward search on both sides of the inventory boundary', async () => {
      const { rv, manager, usdy, usdc } = await loadFixture(saleFixture);
      const usdyPrice = usd('1.13').toBigInt();
      const usdcPrice = 999500123456789123n;
      await manager.setPrice(usdy.address, usdyPrice);
      await manager.setPrice(usdc.address, usdcPrice);
      const target = 300n * usdcUnit;
      const needed = firstInput(
        500n * unit,
        (s) => proceeds(s, usdcPrice, usdyPrice) >= target,
      );
      for (const offset of [-1n, 0n, 1n]) {
        const inventory = needed + offset;
        await usdy.mint(rv.address, offset === -1n ? inventory : 1n);
        const least = forwardSale(
          { inventory, minimum: unit, usdcPrice, usdyPrice },
          target,
          0n,
        );
        const { usdyIn, usdcOut } = await rv.saleAmounts(usd(300));
        expect(usdyIn).eq(least);
        expect(usdcOut).eq(offset < 0n ? target - 1n : target);
      }
    });

    it('uses the smallest input covering 300 USDC at the observed price', async () => {
      const { rv, usdy, manager } = await withReserve();
      await manager.setPrice(usdy.address, observedPrice);
      const { usdyIn, usdcOut } = await rv.saleAmounts(usd(300));
      expect(usdyIn).eq(258962568860605226782n);
      expect(usdcOut).eq(300000000);
      expect(proceeds(usdyIn.toBigInt() - 1n, unit, observedPrice)).eq(
        299999999n,
      );
    });

    it('skips empty inventory, a zero gap and outputs below one raw USDC unit', async () => {
      const { rv, usdy, manager } = await loadFixture(saleFixture);
      expect((await rv.saleAmounts(unit)).usdyIn).eq(0);
      await manager.setMinimums(unit, 0);
      await manager.setPrice(usdy.address, unit);
      await usdy.mint(rv.address, scale - 1n);
      expect((await rv.saleAmounts(1)).usdyIn).eq(0);
      await usdy.mint(rv.address, 1);
      expect((await rv.saleAmounts(0)).usdyIn).eq(0);
      expect((await rv.saleAmounts(1)).usdcOut).eq(1);
    });

    it('rejects a final input that would overflow the manager before division', async () => {
      const { rv, usdy, manager } = await loadFixture(saleFixture);
      const largest = max / unit;
      await manager.setPrice(usdy.address, unit);
      await usdy.mint(rv.address, largest + 1n);
      await rv.setMaxExtraUsdc(max);
      await manager.setMinimums(unit, largest);
      expect((await rv.saleAmounts(unit)).usdyIn).eq(largest);
      await manager.setMinimums(unit, largest + 1n);
      await expect(rv.saleAmounts(unit)).revertedWithPanic(0x11);
    });

    for (const tariff of paidTariffs) {
      it(`rejects ${tariff} and leaves the payout to the LP`, async () => {
        const f = await withReserve();
        await setTariff(f.redemptions, rvId, tariff);
        expect(
          await f.rv.callStatic.checkAndRedeemUSDY(f.usdc.address, cash(300)),
        ).eq(0);
        await expect(
          f.rv.checkAndRedeemUSDY(f.usdc.address, cash(300)),
        ).not.to.emit(f.usdy, 'Approval');
        await expect(payout(f)).reverted;
        await expectLpInstead(f);
      });
    }

    it('checks purchase fees only when the reverse link is enabled', async () => {
      const f = await withReserve();
      await setTariff(f.subscriptions, dvId, 'personal 5 bps');
      await redeemUsdy(f, 300, usd(240));
      await f.rv.setDepositVaultPaired(f.dv.address);
      expect((await f.rv.saleAmounts(usd(300))).usdyIn).eq(0);
    });

    for (const state of [
      'unregistered',
      'none',
      'both',
      'zero price',
    ] as const) {
      it(`propagates ${state} on direct sales and uses the LP for payouts`, async () => {
        const f = await withReserve();
        const { rv, usdy, usdc, manager, library } = f;
        if (state === 'unregistered')
          await manager.setUserID(rv.address, constants.HashZero);
        else if (state === 'zero price')
          await manager.setPrice(usdy.address, 0);
        else await setTariff(f.redemptions, rvId, state);
        const error =
          state === 'unregistered'
            ? 'UnregisteredVault'
            : state === 'zero price'
            ? 'InvalidAssetPrice'
            : 'InvalidFeeConfig';
        await expect(rv.checkAndRedeemUSDY(usdc.address, cash(300)))
          .to.be.revertedWithCustomError(library, error)
          .withArgs(state === 'zero price' ? usdy.address : rv.address);
        await expectLpInstead(f);
      });
    }

    it('rolls back approval when the manager cannot deliver quoted cash', async () => {
      const f = await withReserve();
      await f.usdc.burn(
        f.manager.address,
        await f.usdc.balanceOf(f.manager.address),
      );
      await expect(
        f.rv.checkAndRedeemUSDY(f.usdc.address, cash(300)),
      ).revertedWith('ERC20: transfer amount exceeds balance');
      await expectLpInstead(f);
    });

    for (const short of ['credit', 'report', 'allowance']) {
      it(`rejects a one-unit settlement fault in the ${short} before using the LP`, async () => {
        const f = await withReserve();
        const { rv, manager, usdc, library } = f;
        await manager.setSettlement(
          short === 'credit' ? -1 : 0,
          short === 'report' ? -1 : 0,
          short === 'allowance' ? 1 : 0,
        );
        const tx = rv.checkAndRedeemUSDY(usdc.address, cash(300));
        if (short === 'allowance')
          await expect(tx).revertedWithCustomError(
            library,
            'AllowanceNotConsumed',
          );
        else {
          const multiplier = short === 'credit' ? scale : 1n;
          await expect(tx)
            .revertedWithCustomError(rv, 'SlippageExceeded')
            .withArgs(300000000n * multiplier, 299999999n * multiplier);
        }
        await expectLpInstead(f);
      });
    }

    it('does not sell for another output token', async () => {
      const { rv, stableCoins, manager } = await withReserve();
      const token = stableCoins.usdc.address;
      expect(await rv.callStatic.checkAndRedeemUSDY(token, 100000000)).eq(0);
      await expect(rv.checkAndRedeemUSDY(token, 100000000)).not.to.emit(
        manager,
        'Redemption',
      );
    });

    it('sells only for the instant portion of a request', async () => {
      const {
        rv,
        usdc,
        manager,
        requestRedeemer,
        mTBILL,
        user,
        customRecipient,
      } = await withReserve();
      const id = await rv.currentRequestId();
      await expect(
        rv
          .connect(user)
          [split](
            usdc.address,
            usd(500),
            customRecipient.address,
            6000,
            0,
            user.address,
          ),
      )
        .to.emit(manager, 'Redemption')
        .withArgs(rv.address, usd(240), cash(300), usd(240));
      expect(await mTBILL.balanceOf(requestRedeemer.address)).eq(usd(200));
      expect(await usdc.balanceOf(user.address)).eq(cash(10300));
      const pending = await rv.redeemRequests(id);
      expect(pending.amountMToken).eq(usd(200));
      expect(pending.recipient).eq(customRecipient.address);
    });

    it('restricts all sale settings, permits a zero cap and validates replacement managers', async () => {
      const f = await loadFixture(saleFixture);
      await checkUsdySetter(f, f.rv, 'maxExtraUsdc', 700000);
      await checkUsdySetter(f, f.rv, 'maxExtraUsdc', 0);
      await checkUsdySetter(f, f.rv, 'depositVaultPaired', f.dv.address);
      await checkUsdyManager(f, f.rv);
    });

    it('keeps both production vaults and the library within EIP-170', async () => {
      for (const name of [
        'DepositVaultWithUSDY',
        'RedemptionVaultWithUSDY',
        'VaultsWithUSDYLibrary',
      ]) {
        const { deployedBytecode } = await artifacts.readArtifact(name);
        expect((deployedBytecode.length - 2) / 2, name).within(1, 24576);
      }
    });
  });
}
