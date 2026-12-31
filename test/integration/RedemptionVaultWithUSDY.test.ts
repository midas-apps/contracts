import { expect } from 'chai';
import { Contract } from 'ethers';
import { ethers } from 'hardhat';

import {
  investedPair,
  registeredPair,
  usdyRedemptionFixture,
} from './fixtures/usdy.fixture';
import {
  setUserTariff,
  buyer,
  cash,
  ceil,
  checkRoute,
  events,
  seller,
  unit,
  usd,
} from './helpers/usdy.helpers';

// V2 catches strategy failures. Inspect the same hook before the outer payout.
const contribution = (
  rv: Contract,
  usdc: Contract,
  gap: string,
  cashBalance = '0',
) =>
  rv
    .connect(rv.provider)
    .callStatic._obtainVaultLiquidityExternal(
      usdc.address,
      usd(gap),
      unit,
      usd(cashBalance),
      6,
      { from: rv.address },
    );

describe('RedemptionVaultWithUSDY on Ethereum', () => {
  it('burns the purchased reserve and pays the full gap without a loan', async () => {
    const {
      user,
      dv,
      rv,
      redeem,
      mToken,
      usdc,
      usdy,
      manager,
      router,
      price,
      checkRate,
    } = await investedPair();
    await dv.setUsdyDepositsEnabled(false);
    await checkRate(rv, seller);
    const loan = await rv.currentLoanRequestId();
    const before = await usdy.balanceOf(rv.address);
    const supply = await usdy.totalSupply();
    const balance = await usdc.balanceOf(user);
    const receipt = await (await redeem('300')).wait();
    const p = await price();
    const spent = ceil(usd('300').mul(unit), p);
    const trades = events(receipt, manager, 'Redemption');
    expect(trades).to.have.length(1);
    const [trade] = trades;
    expect(trade.redeemer).to.equal(rv.address);
    expect(trade.redeemerId).to.equal(seller);
    expect(trade.rwaAmount).to.equal(spent);
    expect(trade.redemptionUSDValue).to.equal(spent.mul(p).div(unit));
    expect(trade.receivingToken).to.equal(usdc.address);
    expect(trade.receiveTokenAmount).to.equal(cash('300'));
    expect(trade.fee).to.equal(0);
    expect(await usdy.totalSupply()).to.equal(supply.sub(spent));
    expect(await usdy.balanceOf(rv.address)).to.equal(before.sub(spent));
    expect(await usdc.balanceOf(user)).to.equal(balance.add(cash('300')));
    expect(await usdc.balanceOf(rv.address)).to.equal(0);
    expect(await mToken.balanceOf(user)).to.equal(usd('100'));
    expect(await mToken.totalSupply()).to.equal(usd('100'));
    expect(await usdy.allowance(rv.address, manager.address)).to.equal(0);
    expect(await rv.currentLoanRequestId()).to.equal(loan);
    await checkRoute(
      receipt,
      usdc,
      manager,
      router,
      rv,
      cash('300'),
      false,
      user,
    );
  });

  it('checks one less USDY unit and one more USDC unit at the same price', async () => {
    const { user, testUser, manager, usdc, usdy, price, register } =
      await registeredPair(usdyRedemptionFixture);
    await register([user], buyer);
    const trader = manager.connect(testUser);
    await usdc.connect(testUser).approve(manager.address, cash('400'));
    await trader.subscribe(usdc.address, cash('400'), unit);
    await usdy.connect(testUser).approve(manager.address, usd('400'));
    const input = ceil(usd('300').mul(unit), await price());
    const minimum = cash('300');
    expect(
      await trader.callStatic.redeem(input, usdc.address, minimum),
    ).to.equal(minimum);
    await expect(
      trader.callStatic.redeem(input.sub(1), usdc.address, minimum),
    ).to.be.revertedWithCustomError(manager, 'ReceiveAmountTooSmall');
    await expect(
      trader.callStatic.redeem(input, usdc.address, minimum.add(1)),
    ).to.be.revertedWithCustomError(manager, 'ReceiveAmountTooSmall');
  });

  it('retains the minimum-sale surplus only within the configured cap', async () => {
    const { user, rv, usdc, usdy, mToken, manager, redeem } =
      await investedPair();
    const reserve = await usdy.balanceOf(rv.address);
    for (const cap of [0, 699999]) {
      await rv.setMaxExtraUsdc(cap);
      expect(await contribution(rv, usdc, '0.3')).to.equal(0);
      await expect(redeem('0.3')).to.be.reverted;
      expect(await usdy.balanceOf(rv.address)).to.equal(reserve);
      expect(await mToken.balanceOf(user)).to.equal(usd('400'));
    }
    await rv.setMaxExtraUsdc(700000);
    expect(await contribution(rv, usdc, '0.3')).to.equal(unit);
    const receipt = await (await redeem('0.3')).wait();
    const [sale] = events(receipt, manager, 'Redemption');
    expect(sale.receiveTokenAmount).to.equal(cash('1'));
    expect(await usdc.balanceOf(rv.address)).to.equal(cash('0.7'));
    expect(await usdy.allowance(rv.address, manager.address)).to.equal(0);
  });

  it('keeps sale checks independent until the reverse link is enabled', async () => {
    const { dv, rv, redeem, manager, usdy, usdc } = await investedPair();
    await setUserTariff(await manager.ondoSubscriptionFees(), buyer, 5);
    const receipt = await (await redeem('100')).wait();
    expect(events(receipt, manager, 'Redemption')).to.have.length(1);
    await rv.setDepositVaultPaired(dv.address);
    const reserve = await usdy.balanceOf(rv.address);
    expect(await contribution(rv, usdc, '100')).to.equal(0);
    await expect(redeem('100')).to.be.reverted;
    expect(await usdy.balanceOf(rv.address)).to.equal(reserve);
    await setUserTariff(await manager.ondoSubscriptionFees(), buyer, 0);
    expect(await contribution(rv, usdc, '100')).to.equal(usd('100'));
  });

  for (const lpFirst of [false, true]) {
    it(`combines 700 cash, a partial Ondo sale and one loan with LP first = ${lpFirst}`, async () => {
      const {
        user,
        testUser,
        owner,
        rv,
        dv,
        deposit,
        redeem,
        usdc,
        usdy,
        price,
        manager,
        mToken,
        dataFeed,
        deployLoanSwapper,
      } = await investedPair();
      await dv.setUsdyDepositsEnabled(false);
      await deposit('700');
      expect(await usdc.balanceOf(rv.address)).to.equal(cash('700'));
      const reserve = await usdy.balanceOf(rv.address);
      const scale = unit.div(cash('1'));
      let inventory = reserve;
      if (!lpFirst) {
        // Leave only $200 of inventory. Use the other registered proxy as recipient.
        await rv.setTokensReceiver(dv.address);
        inventory = ceil(usd('200').mul(unit), await price());
        await rv.withdrawToken(usdy.address, reserve.sub(inventory));
        expect(await usdy.balanceOf(dv.address)).to.equal(
          reserve.sub(inventory),
        );
        expect(await contribution(rv, usdc, '300', '700')).to.equal(
          inventory
            .mul(await price())
            .div(unit)
            .div(scale)
            .mul(scale),
        );
        const supply = await usdy.totalSupply();
        await expect(redeem('1000')).to.be.reverted;
        expect(await usdy.totalSupply()).to.equal(supply);
        expect(await usdy.balanceOf(rv.address)).to.equal(inventory);
        expect(await usdc.balanceOf(rv.address)).to.equal(cash('700'));
        expect(await mToken.balanceOf(user)).to.equal(usd('1100'));
      }
      const { mTokenLoan, redemptionVaultLoanSwapper: swapper } =
        await deployLoanSwapper();
      await rv.setPreferLoanLiquidity(lpFirst);
      await rv.setLoanLp(owner.address);
      await rv.changeTokenAllowance(usdc.address, usd('1000'));
      await swapper.addPaymentToken(
        usdc.address,
        dataFeed.address,
        0,
        ethers.constants.MaxUint256,
        true,
      );
      await swapper.setInstantLimitConfig(3600, usd('1000'));
      await usdc.connect(testUser).transfer(swapper.address, cash('1000'));
      // Only LP-first needs a limited LP. Vault-first must use Ondo even with ample LP cash.
      const capacity = usd(lpFirst ? '100' : '1000');
      await mTokenLoan.mint(owner.address, capacity);
      await mTokenLoan.approve(rv.address, capacity);
      const loanId = await rv.currentLoanRequestId();
      const before = await usdc.balanceOf(user);
      const receipt = await (await redeem('1000')).wait();
      const sales = events(receipt, manager, 'Redemption');
      expect(sales).to.have.length(1);
      // The USDY oracle accrues between setup and settlement. Reprice the remaining inventory.
      const p = await price();
      const proceeds = lpFirst
        ? cash('200')
        : inventory.mul(p).div(unit).div(scale);
      const borrowed = cash('300').sub(proceeds);
      const spent = ceil(proceeds.mul(scale).mul(unit), p);
      expect(sales[0].rwaAmount).to.equal(spent);
      expect(sales[0].receiveTokenAmount).to.equal(proceeds);
      expect(await usdy.balanceOf(rv.address)).to.equal(inventory.sub(spent));
      expect(await usdy.allowance(rv.address, manager.address)).to.equal(0);
      expect(await rv.currentLoanRequestId()).to.equal(loanId.add(1));
      const loan = await rv.loanRequests(loanId);
      expect(loan.tokenOut).to.equal(usdc.address);
      expect(loan.amountTokenOut).to.equal(borrowed.mul(scale));
      expect(loan.amountFee).to.equal(0);
      expect(await mTokenLoan.totalSupply()).to.equal(
        capacity.sub(borrowed.mul(scale)),
      );
      expect(await usdc.balanceOf(swapper.address)).to.equal(
        cash('1000').sub(borrowed),
      );
      expect(await usdc.balanceOf(rv.address)).to.equal(0);
      expect(await usdc.balanceOf(user)).to.equal(before.add(cash('1000')));
      expect(await mToken.balanceOf(user)).to.equal(usd('100'));
    });
  }

  for (const reason of ['rate', 'registration']) {
    it(`rolls back the entire payout on a ${reason} failure without LP`, async () => {
      const {
        user,
        rv,
        redeem,
        register,
        manager,
        usdc,
        usdy,
        mToken,
        library,
      } = await investedPair();
      if (reason === 'registration') {
        await register([rv.address]);
        await expect(contribution(rv, usdc, '300'))
          .to.be.revertedWithCustomError(library, 'UnregisteredVault')
          .withArgs(rv.address);
      } else {
        await setUserTariff(await manager.ondoRedemptionFees(), seller, 5);
        expect(await contribution(rv, usdc, '300')).to.equal(0);
      }
      const state = () =>
        Promise.all([
          usdc.balanceOf(user),
          mToken.balanceOf(user),
          usdy.balanceOf(rv.address),
          usdy.totalSupply(),
          rv.currentLoanRequestId(),
          usdy.allowance(rv.address, manager.address),
        ]);
      const before = await state();
      await expect(redeem('300')).to.be.reverted;
      expect(await state()).to.deep.equal(before);
      if (reason === 'registration') await register([rv.address], seller);
      else await setUserTariff(await manager.ondoRedemptionFees(), seller, 0);
      expect(await contribution(rv, usdc, '300')).to.equal(usd('300'));
    });
  }
});
