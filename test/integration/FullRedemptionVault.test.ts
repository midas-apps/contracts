import { loadFixture } from '@nomicfoundation/hardhat-network-helpers';
import { increase } from '@nomicfoundation/hardhat-network-helpers/dist/src/helpers/time';
import { SignerWithAddress } from '@nomiclabs/hardhat-ethers/signers';
import { expect } from 'chai';
import { constants } from 'ethers';
import { parseUnits } from 'ethers/lib/utils';

import {
  FRV_FORK_ALLOWANCE,
  fullRedemptionVaultForkFixture,
} from './fixtures/full-redemption-vault.fixture';

import { IERC20Metadata } from '../../typechain-types';

const DAY = 24 * 3600;

// statuses of a request
const READY_TO_CLAIM = 1;
const PARTIALLY_CLAIMED = 2;
const COMPLETED = 3;
const REALLOCATED = 4;

const mTokens = (amount: string) => parseUnits(amount, 18);
/** amount of USDC or USDT, both have 6 decimals */
const stable = (amount: string) => parseUnits(amount, 6);
/** the vault keeps every amount with 18 decimals */
const base18 = (amount: string) => parseUnits(amount, 18);

type Fixture = Awaited<ReturnType<typeof fullRedemptionVaultForkFixture>>;

/**
 * The numbers of the fixture: 1 mToken is 1.05 USD, the deposit is 2%,
 * the service fee is 4,000 USD.
 *
 * A request of 100,000 mTokens with a deposit in the payment token:
 * its value is 105,000, the deposit is 2,100 and the service fee is 4,000
 */
const createAndProcess = async (
  { fullRedemptionVault, testUser, owner }: Fixture,
  token: IERC20Metadata,
  whale: SignerWithAddress,
) => {
  await fullRedemptionVault
    .connect(testUser)
    .createRequest(
      token.address,
      token.address,
      mTokens('100000'),
      constants.MaxUint256,
    );
  const requestId = 0;

  // Midas brings the liquidity of the request
  await token
    .connect(whale)
    .transfer(fullRedemptionVault.address, stable('105000'));

  await fullRedemptionVault
    .connect(owner)
    .safeProcessAtSavedRateBulk([requestId]);

  return requestId;
};

const fullLifeWithDepositInPaymentToken = async (
  fixture: Fixture,
  token: IERC20Metadata,
  whale: SignerWithAddress,
) => {
  const { fullRedemptionVault, testUser, owner, feeReceiver, mTBILL } = fixture;

  const walletBefore = await token.balanceOf(testUser.address);
  const receiverBefore = await token.balanceOf(feeReceiver.address);
  const supplyBefore = await mTBILL.totalSupply();

  await fullRedemptionVault
    .connect(testUser)
    .createRequest(
      token.address,
      token.address,
      mTokens('100000'),
      constants.MaxUint256,
    );
  const requestId = 0;

  // the wallet paid the deposit and the service fee
  expect(walletBefore.sub(await token.balanceOf(testUser.address))).eq(
    stable('6100'),
  );
  expect(await token.balanceOf(fullRedemptionVault.address)).eq(stable('6100'));
  // they are not free liquidity
  expect(await fullRedemptionVault.freeLiquidity(token.address)).eq(0);

  await token
    .connect(whale)
    .transfer(fullRedemptionVault.address, stable('105000'));
  expect(await fullRedemptionVault.freeLiquidity(token.address)).eq(
    base18('105000'),
  );

  await fullRedemptionVault
    .connect(owner)
    .safeProcessAtSavedRateBulk([requestId]);

  let request = await fullRedemptionVault.getRequest(requestId);
  expect(request.status).eq(READY_TO_CLAIM);
  expect(request.reserved).eq(base18('105000'));
  expect(await fullRedemptionVault.freeLiquidity(token.address)).eq(0);
  // processing took the reserved amount from the allowance of the token
  expect(await fullRedemptionVault.tokenAllowance(token.address)).eq(
    FRV_FORK_ALLOWANCE.sub(base18('105000')),
  );

  // each claim pays its share of the liquidity and returns its share of the deposit
  for (const [amount, received, status] of [
    ['30000', '32130', PARTIALLY_CLAIMED], // 31,500 + 630
    ['30000', '32130', PARTIALLY_CLAIMED], // 31,500 + 630
    ['40000', '42840', COMPLETED], // 42,000 + 840
  ] as const) {
    const before = await token.balanceOf(testUser.address);

    await fullRedemptionVault
      .connect(testUser)
      ['claim(uint256,uint256,uint256)'](requestId, mTokens(amount), 0);

    expect((await token.balanceOf(testUser.address)).sub(before)).eq(
      stable(received),
    );
    expect((await fullRedemptionVault.getRequest(requestId)).status).eq(status);
  }

  request = await fullRedemptionVault.getRequest(requestId);
  expect(request.remaining).eq(0);
  expect(request.reserved).eq(0);
  expect(request.depositLeft).eq(0);

  // 105,000 for the mTokens, and the deposit is back. Only the service fee is paid
  expect((await token.balanceOf(testUser.address)).sub(walletBefore)).eq(
    stable('101000'),
  );
  expect((await token.balanceOf(feeReceiver.address)).sub(receiverBefore)).eq(
    stable('4000'),
  );
  expect(await token.balanceOf(fullRedemptionVault.address)).eq(0);
  expect(await fullRedemptionVault.held(token.address)).eq(0);
  expect(await fullRedemptionVault.activeRequests(testUser.address)).eq(0);

  // the mTokens are burned
  expect(await mTBILL.balanceOf(testUser.address)).eq(mTokens('150000'));
  expect(supplyBefore.sub(await mTBILL.totalSupply())).eq(mTokens('100000'));
};

describe('FullRedemptionVault - Mainnet Fork Integration Tests', function () {
  this.timeout(300000);

  describe('Scenario 1: deposit and payout in USDC', function () {
    it('create, process and three claims: the wallet gets 105,000 USDC and its deposit, the service fee goes to its receiver', async function () {
      const fixture = await loadFixture(fullRedemptionVaultForkFixture);

      await fullLifeWithDepositInPaymentToken(
        fixture,
        fixture.usdc,
        fixture.usdcWhale,
      );
    });
  });

  describe('Scenario 2: deposit in mTokens, payout in USDC', function () {
    it('the deposit is burned with the claims and paid in USDC at the request rate', async function () {
      const {
        fullRedemptionVault,
        testUser,
        owner,
        feeReceiver,
        mTBILL,
        usdc,
        usdcWhale,
      } = await loadFixture(fullRedemptionVaultForkFixture);

      const usdcBefore = await usdc.balanceOf(testUser.address);
      const supplyBefore = await mTBILL.totalSupply();

      await fullRedemptionVault
        .connect(testUser)
        .createRequest(
          usdc.address,
          mTBILL.address,
          mTokens('100000'),
          constants.MaxUint256,
        );
      const requestId = 0;

      // the deposit is 2% of the requested mTokens,
      // the service fee is 4,000 USD in mTokens at 1.05
      const deposit = mTokens('2000');
      const serviceFee = base18('4000')
        .mul(base18('1'))
        .div(parseUnits('1.05', 18));
      expect(serviceFee).eq(mTokens('3809.523809523809523809'));

      expect(await mTBILL.balanceOf(fullRedemptionVault.address)).eq(
        deposit.add(serviceFee),
      );
      expect(await usdc.balanceOf(testUser.address)).eq(usdcBefore);

      // the liquidity covers the requested mTokens and the deposit: 102,000 at 1.05
      await usdc
        .connect(usdcWhale)
        .transfer(fullRedemptionVault.address, stable('107100'));
      await fullRedemptionVault
        .connect(owner)
        .safeProcessAtSavedRateBulk([requestId]);

      expect((await fullRedemptionVault.getRequest(requestId)).reserved).eq(
        base18('107100'),
      );

      // 60% of the request: 64,260 USDC, and 1,200 mTokens of the deposit are burned
      await fullRedemptionVault
        .connect(testUser)
        ['claim(uint256,uint256,uint256)'](requestId, mTokens('60000'), 0);

      expect((await usdc.balanceOf(testUser.address)).sub(usdcBefore)).eq(
        stable('64260'),
      );
      expect(await mTBILL.balanceOf(fullRedemptionVault.address)).eq(
        mTokens('800').add(serviceFee),
      );

      // the rest: 42,840 USDC, and the last 800 mTokens of the deposit are burned
      await fullRedemptionVault
        .connect(testUser)
        ['claim(uint256,uint256,uint256)'](requestId, mTokens('40000'), 0);

      expect((await fullRedemptionVault.getRequest(requestId)).status).eq(
        COMPLETED,
      );
      expect((await usdc.balanceOf(testUser.address)).sub(usdcBefore)).eq(
        stable('107100'),
      );
      expect(await usdc.balanceOf(fullRedemptionVault.address)).eq(0);

      // the service fee is sent in mTokens, the deposit and the claimed mTokens are burned
      expect(await mTBILL.balanceOf(fullRedemptionVault.address)).eq(0);
      expect(await mTBILL.balanceOf(feeReceiver.address)).eq(serviceFee);
      expect(supplyBefore.sub(await mTBILL.totalSupply())).eq(
        mTokens('102000'),
      );
      expect(await mTBILL.balanceOf(testUser.address)).eq(
        mTokens('250000').sub(mTokens('102000')).sub(serviceFee),
      );
    });
  });

  describe('Scenario 3: reallocation after the deadline', function () {
    it('the unused liquidity and the rest of the deposit go to the tokens receiver, the service fee to its receiver', async function () {
      const fixture = await loadFixture(fullRedemptionVaultForkFixture);
      const {
        fullRedemptionVault,
        testUser,
        owner,
        feeReceiver,
        tokensReceiver,
        mTBILL,
        usdc,
        usdcWhale,
      } = fixture;

      const requestId = await createAndProcess(fixture, usdc, usdcWhale);

      // 30% is claimed: 31,500 USDC and 630 USDC of the deposit
      await fullRedemptionVault
        .connect(testUser)
        ['claim(uint256,uint256,uint256)'](requestId, mTokens('30000'), 0);

      await expect(
        fullRedemptionVault.connect(owner).reallocate(requestId),
      ).revertedWithCustomError(fullRedemptionVault, 'DeadlineNotPassed');

      await increase(30 * DAY + 1);

      const tokensReceiverBefore = await usdc.balanceOf(tokensReceiver.address);
      const feeReceiverBefore = await usdc.balanceOf(feeReceiver.address);
      const walletBefore = await usdc.balanceOf(testUser.address);

      await fullRedemptionVault.connect(owner).reallocate(requestId);

      // 73,500 USDC of liquidity and 1,470 USDC of the deposit
      expect(
        (await usdc.balanceOf(tokensReceiver.address)).sub(
          tokensReceiverBefore,
        ),
      ).eq(stable('74970'));
      expect(
        (await usdc.balanceOf(feeReceiver.address)).sub(feeReceiverBefore),
      ).eq(stable('4000'));
      expect(await usdc.balanceOf(testUser.address)).eq(walletBefore);
      expect(await usdc.balanceOf(fullRedemptionVault.address)).eq(0);

      expect((await fullRedemptionVault.getRequest(requestId)).status).eq(
        REALLOCATED,
      );
      expect(await fullRedemptionVault.activeRequests(testUser.address)).eq(0);

      // the wallet keeps the mTokens that it did not claim, and cannot claim them any more
      expect(await mTBILL.balanceOf(testUser.address)).eq(mTokens('220000'));
      await expect(
        fullRedemptionVault
          .connect(testUser)
          ['claim(uint256,uint256,uint256)'](requestId, mTokens('1'), 0),
      ).revertedWithCustomError(fullRedemptionVault, 'InvalidRequestStatus');
    });
  });

  describe('Scenario 4: deposit and payout in USDT', function () {
    it('the same life as with USDC, with a token whose transfer returns no value', async function () {
      const fixture = await loadFixture(fullRedemptionVaultForkFixture);

      await fullLifeWithDepositInPaymentToken(
        fixture,
        fixture.usdt,
        fixture.usdtWhale,
      );
    });
  });
});
