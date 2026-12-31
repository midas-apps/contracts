import { loadFixture } from '@nomicfoundation/hardhat-network-helpers';
import { expect } from 'chai';

import { usdyDepositFixture, registeredPair } from './fixtures/usdy.fixture';
import {
  setUserTariff,
  buyer,
  cash,
  checkRoute,
  events,
  unit,
  usd,
} from './helpers/usdy.helpers';

describe('DepositVaultWithUSDY on Ethereum', () => {
  it('requires the real registry for each proxy and accepts a shared ID', async () => {
    const {
      testUser,
      dv,
      rv,
      registry,
      register,
      deposit,
      usdy,
      manager,
      library,
    } = await loadFixture(usdyDepositFixture);
    await expect(
      registry.connect(testUser).setUserID(usdy.address, [dv.address], buyer),
    ).to.be.reverted;
    await expect(deposit('100'))
      .to.be.revertedWithCustomError(library, 'UnregisteredVault')
      .withArgs(dv.address);
    await register([dv.address], buyer);
    await expect(deposit('100'))
      .to.be.revertedWithCustomError(library, 'UnregisteredVault')
      .withArgs(rv.address);
    await register([dv.address]);
    await register([dv.address, rv.address], buyer);
    const receipt = await (await deposit('100')).wait();
    const [trade] = events(receipt, manager, 'Subscription');
    expect(trade.subscriberId).to.equal(buyer);
    expect(trade.subscriber).to.equal(dv.address);
    expect(await usdy.balanceOf(rv.address)).to.equal(trade.rwaAmount);
  });

  it('sends only newly minted USDY to RV and reconciles the USDC route', async () => {
    const {
      user,
      testUser,
      dv,
      rv,
      usdc,
      usdy,
      mToken,
      manager,
      price,
      deposit,
      router,
      register,
    } = await registeredPair(usdyDepositFixture);
    await register([user], buyer);
    await usdc.connect(testUser).approve(manager.address, cash('10'));
    await manager.connect(testUser).subscribe(usdc.address, cash('10'), unit);
    await usdy.connect(testUser).transfer(dv.address, unit);
    const before = await usdy.totalSupply();
    const balance = await usdc.balanceOf(user);
    const receipt = await (await deposit('300')).wait();
    const output = usd('300')
      .mul(unit)
      .div(await price());
    const trades = events(receipt, manager, 'Subscription');
    expect(trades).to.have.length(1);
    const [trade] = trades;
    expect(trade.subscriber).to.equal(dv.address);
    expect(trade.subscriberId).to.equal(buyer);
    expect(trade.depositToken).to.equal(usdc.address);
    expect(trade.depositAmount).to.equal(cash('300'));
    expect(trade.depositUSDValue).to.equal(usd('300'));
    expect(trade.fee).to.equal(0);
    expect(trade.rwaAmount).to.equal(output);
    expect(await usdy.totalSupply()).to.equal(before.add(output));
    expect(await usdy.balanceOf(dv.address)).to.equal(unit);
    expect(await usdy.balanceOf(rv.address)).to.equal(output);
    expect(await usdc.balanceOf(user)).to.equal(balance.sub(cash('300')));
    expect(await mToken.balanceOf(user)).to.equal(usd('300'));
    expect(await usdc.allowance(dv.address, manager.address)).to.equal(0);
    await checkRoute(
      receipt,
      usdc,
      manager,
      router,
      dv,
      cash('300'),
      true,
      user,
    );
  });

  it('enforces the full buy minimum to one raw unit under identical state', async () => {
    const { user, testUser, manager, usdc, price, register } =
      await registeredPair(usdyDepositFixture);
    await register([user], buyer);
    await usdc.connect(testUser).approve(manager.address, cash('300'));
    const out = usd('300')
      .mul(unit)
      .div(await price());
    const buy = (extra: number) =>
      manager
        .connect(testUser)
        .callStatic.subscribe(usdc.address, cash('300'), out.add(extra));
    expect(await buy(0)).to.equal(out);
    await expect(buy(1)).to.be.revertedWithCustomError(
      manager,
      'RwaReceiveAmountTooSmall',
    );
  });

  it('distinguishes confirmed mismatches from loss of registration', async () => {
    const {
      user,
      dv,
      rv,
      manager,
      deposit,
      register,
      usdc,
      usdy,
      mToken,
      library,
    } = await registeredPair(usdyDepositFixture);
    await setUserTariff(await manager.ondoSubscriptionFees(), buyer, 5);
    await expect(deposit('100')).to.be.revertedWithCustomError(
      dv,
      'AutoInvestFailed',
    );
    await dv.setAutoInvestFallbackEnabled(true);
    const receipt = await (await deposit('100')).wait();
    expect(events(receipt, manager, 'Subscription')).to.be.empty;
    expect(await usdc.balanceOf(rv.address)).to.equal(cash('100'));
    expect(await usdy.balanceOf(rv.address)).to.equal(0);
    await setUserTariff(await manager.ondoSubscriptionFees(), buyer, 5, true);
    await expect(deposit('100')).not.to.emit(manager, 'Subscription');
    expect(await usdc.balanceOf(rv.address)).eq(cash('200'));
    await setUserTariff(await manager.ondoSubscriptionFees(), buyer, 0);
    await register([dv.address]);
    await expect(deposit('100'))
      .to.be.revertedWithCustomError(library, 'UnregisteredVault')
      .withArgs(dv.address);
    expect(await usdc.allowance(dv.address, manager.address)).to.equal(0);
    expect(await mToken.balanceOf(user)).to.equal(usd('200'));
  });

  for (const share of [100, 9900]) {
    it(`rolls back or forwards only the sub-minimum portion at ${share} bps`, async () => {
      const { dv, rv, request, manager, usdc, usdy, mToken } =
        await registeredPair(usdyDepositFixture);
      const supply = await usdy.totalSupply();
      const id = await dv.currentRequestId();
      await expect(request('50', share))
        .to.be.revertedWithCustomError(dv, 'AutoInvestFailed')
        .withArgs(manager.interface.encodeErrorResult('DepositAmountTooSmall'));
      expect(await usdy.totalSupply()).to.equal(supply);
      expect(await mToken.totalSupply()).to.equal(0);
      expect(await dv.currentRequestId()).to.equal(id);
      await dv.setAutoInvestFallbackEnabled(true);
      const receipt = await (await request('50', share)).wait();
      const trades = events(receipt, manager, 'Subscription');
      expect(trades).to.have.length(1);
      expect(trades[0].depositAmount).to.equal(cash('49.5'));
      expect(await usdc.balanceOf(rv.address)).to.equal(cash('0.5'));
      expect(await usdy.balanceOf(rv.address)).to.equal(trades[0].rwaAmount);
      expect(await usdc.allowance(dv.address, manager.address)).to.equal(0);
      expect(await dv.getEffectiveMTokenSupply()).to.equal(usd('50'));
    });
  }

  for (const share of [0, 5000]) {
    it(`invests each portion once with ${share} bps instant`, async () => {
      const { user, dv, rv, request, manager, usdc, usdy, mToken, price } =
        await registeredPair(usdyDepositFixture);
      const id = await dv.currentRequestId();
      const receipt = await (await request('100', share)).wait();
      const trades = events(receipt, manager, 'Subscription');
      expect(trades).to.have.length(share ? 2 : 1);
      const portion = share ? '50' : '100';
      const output = usd(portion)
        .mul(unit)
        .div(await price());
      for (const trade of trades) {
        expect(trade.subscriber).to.equal(dv.address);
        expect(trade.depositAmount).to.equal(cash(portion));
        expect(trade.rwaAmount).to.equal(output);
      }
      expect(await usdc.allowance(dv.address, manager.address)).to.equal(0);
      const reserve = await usdy.balanceOf(rv.address);
      expect(reserve).to.equal(output.mul(trades.length));
      expect(await dv.upcomingSupply()).to.equal(usd(share ? '50' : '100'));
      expect(await mToken.totalSupply()).to.equal(usd(share ? '50' : '0'));
      if (share) {
        const approval = await (
          await dv.safeBulkApproveRequestAtSavedRate([id])
        ).wait();
        expect(events(approval, manager, 'Subscription')).to.be.empty;
        expect(await mToken.balanceOf(user)).to.equal(usd('100'));
      } else {
        await dv.rejectRequest(id);
        expect(await mToken.totalSupply()).to.equal(0);
      }
      expect(await dv.upcomingSupply()).to.equal(0);
      expect(await usdy.balanceOf(rv.address)).to.equal(reserve);
    });
  }
});
