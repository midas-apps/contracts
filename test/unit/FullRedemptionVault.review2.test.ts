import { loadFixture } from '@nomicfoundation/hardhat-network-helpers';
import { expect } from 'chai';
import { BigNumber, constants } from 'ethers';
import { parseUnits } from 'ethers/lib/utils';

import { mintToken } from '../common/common.helpers';
import {
  claimFullRedemptionTest,
  createFullRedemptionRequestTest,
  fullRedemptionVaultFixture,
  processFullRedemptionRequestTest,
  safeAdjustFullRedemptionRateTest,
} from '../common/full-redemption-vault.helpers';

// Each test shows what the contract does today, with numbers.
// All amounts and rates are for the tests only.
// In the fixture 1 mToken is 5 USD, the deposit is 2%, the service fee is 4,000 USD
// and the largest change of `safeAdjustRate` is 1%.
const mTokens = (amount: number | string) => parseUnits(amount.toString());
const usd = mTokens;
const RATE_5 = parseUnits('5');

const load = async () => {
  const fixture = await loadFixture(fullRedemptionVaultFixture);
  const { fullRedemptionVault, owner } = fixture;

  return { ...fixture, params: { fullRedemptionVault, owner } };
};

describe('FullRedemptionVault: second review', function () {
  describe('a rate change to the same rate after a claim', () => {
    it('takes 0.000001 USDC from the request: the wallet receives 4,999.999999 USDC, not 5,000', async () => {
      const { params, fullRedemptionVault, stableCoins, user } = await load();
      const usdc6 = stableCoins.usdc6;

      const id = await createFullRedemptionRequestTest(
        params,
        usdc6,
        usdc6,
        mTokens(1000),
        { from: user },
      );

      await mintToken(usdc6, fullRedemptionVault, 5000);
      await processFullRedemptionRequestTest(params, id!, RATE_5);

      // one third: 1,666.666666 USDC paid, 3,333.333334 USDC stay reserved
      const first = await claimFullRedemptionTest(
        params,
        id!,
        mTokens('333.333333333333333333'),
        { from: user },
      );

      expect(first!.payout).eq(usd('1666.666666'));
      expect((await fullRedemptionVault.getRequest(id!)).reserved).eq(
        usd('3333.333334'),
      );

      // the same rate again. Reserved is calculated again from what is left
      await safeAdjustFullRedemptionRateTest(params, id!, RATE_5);

      expect((await fullRedemptionVault.getRequest(id!)).reserved).eq(
        usd('3333.333333'),
      );
      expect(await fullRedemptionVault.freeLiquidity(usdc6.address)).eq(
        usd('0.000001'),
      );

      const last = await claimFullRedemptionTest(
        params,
        id!,
        mTokens('666.666666666666666667'),
        { from: user },
      );

      expect(first!.payout.add(last!.payout)).eq(usd('4999.999999'));
    });

    it('after random claims, reserved is never below what the same rate gives again, and above it by one unit of the payment token for each claim at most', async () => {
      const { fullRedemptionVault, stableCoins, mTBILL, user } = await load();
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
  });

  describe('the limit of safeAdjustRate is rounded down to a whole basis point', () => {
    it('with a limit of 1% a change of 1.0099% passes and a change of 1.01% fails', async () => {
      const { params, fullRedemptionVault, stableCoins, user } = await load();

      const id = await createFullRedemptionRequestTest(
        params,
        stableCoins.usdc,
        stableCoins.usdc,
        mTokens(1000),
        { from: user },
      );

      await mintToken(stableCoins.usdc, fullRedemptionVault, 6000);
      await processFullRedemptionRequestTest(params, id!, RATE_5);

      // 5.050495 is 1.0099% above 5.00
      await safeAdjustFullRedemptionRateTest(
        params,
        id!,
        parseUnits('5.050495'),
      );

      expect((await fullRedemptionVault.getRequest(id!)).reserved).eq(
        usd('5050.495'),
      );

      await safeAdjustFullRedemptionRateTest(
        params,
        id!,
        parseUnits('5.0505'),
        {
          revertCustomError: {
            customErrorName: 'PriceVariationExceeded',
            args: [101, 100],
          },
        },
      );
    });
  });
});
