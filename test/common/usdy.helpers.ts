import { expect } from 'chai';
import { BigNumberish, constants, Contract, utils } from 'ethers';

import { InitializeParamCase, mintToken } from './common.helpers';
import {
  depositInstantTest,
  depositRequestTest,
} from './deposit-vault.helpers';
import { defaultDeploy, DefaultFixture } from './fixtures';
import { addPaymentTokenTest } from './manageable-vault.helpers';
import { redeemInstantTest } from './redemption-vault.helpers';
import { usycSetterTest } from './usyc-common.helpers';
import {
  InitializerParamsDvWithUsdy,
  InitializerParamsRvWithUsdy,
} from './vault-initializer.helpers';

import {
  DepositVault__factory,
  RedemptionVault__factory,
  VaultsWithUSDYLibrary__factory,
  OndoFeesMock__factory,
  OndoInstantManagerMock__factory,
} from '../../typechain-types';

export const dvId = utils.id('deposit');
export const rvId = utils.id('redemption');
export const usd = (amount: string | number) =>
  utils.parseUnits(String(amount));
export const cash = (amount: string | number) =>
  utils.parseUnits(String(amount), 6);

export const usdyParams = (f: DefaultFixture) => ({
  usdc: f.stableCoins.usdc6,
  usdy: f.usdyToken,
  usdyManager: f.ondoManager,
});

export const invalidUsdyParams: InitializeParamCase<
  InitializerParamsDvWithUsdy | InitializerParamsRvWithUsdy
>[] = [
  ...(['usdc', 'usdy', 'usdyManager'] as const).map((field) => ({
    title: field + ' is zero',
    params: { [field]: constants.AddressZero },
    revertCustomError: {
      customErrorName: 'InvalidAddress',
      args: [constants.AddressZero],
    },
  })),
  {
    title: 'USDY equals USDC',
    params: (f) => ({ usdy: f.stableCoins.usdc6 }),
    revertCustomError: {
      customErrorName: 'InvalidAddress',
      args: (f) => [f.stableCoins.usdc6.address],
    },
  },
  {
    title: 'manager has no code',
    params: (f) => ({ usdyManager: f.owner.address }),
    revertCustomError: {
      customErrorName: 'InvalidAddress',
      args: (f) => [f.owner.address],
    },
  },
  {
    title: 'manager issues another token',
    params: (f) => ({ usdy: f.stableCoins.usdc }),
    revertCustomError: {
      customErrorName: 'InvalidAddress',
      args: (f) => [f.ondoManager.address],
    },
  },
];

export const setupUsdy = async () => {
  const f = await defaultDeploy();
  const {
    owner,
    regularAccounts,
    depositVaultWithUSDY: dv,
    redemptionVaultWithUSDY: rv,
    stableCoins: { usdc6: usdc },
    usdyToken: usdy,
    ondoManager: manager,
    mTBILL,
    mockedAggregator,
    mockedAggregatorMToken,
  } = f;
  const [user] = regularAccounts;
  await mockedAggregator.setRoundData(
    utils.parseUnits('1', await mockedAggregator.decimals()),
  );
  await mockedAggregatorMToken.setRoundData(
    utils.parseUnits('1', await mockedAggregatorMToken.decimals()),
  );
  for (const vault of [dv, rv]) {
    await addPaymentTokenTest(
      { vault, owner },
      usdc,
      f.dataFeed.address,
      0,
      true,
    );
    await vault.setInstantFee(0);
    await vault.setMinAmount(0);
  }
  await dv.setTokensReceiver(rv.address);
  await dv.setUsdyDepositsEnabled(true);
  await rv.setLoanLp(constants.AddressZero);
  await manager.setUserID(dv.address, dvId);
  await manager.setUserID(rv.address, rvId);
  await manager.setPrice(usdy.address, usd('1.25'));
  await mintToken(usdc, manager, 1000000);
  await mintToken(usdc, user, 10000);
  await usdc.connect(user).approve(dv.address, constants.MaxUint256);
  await mintToken(mTBILL, user, 10000);
  await mTBILL.connect(user).approve(rv.address, constants.MaxUint256);
  const subscriptions = OndoFeesMock__factory.connect(
    await manager.ondoSubscriptionFees(),
    owner,
  );
  const redemptions = OndoFeesMock__factory.connect(
    await manager.ondoRedemptionFees(),
    owner,
  );
  const library = VaultsWithUSDYLibrary__factory.connect(dv.address, owner);
  return {
    ...f,
    user,
    dv,
    rv,
    usdc,
    usdy,
    manager,
    subscriptions,
    redemptions,
    library,
  };
};

export type UsdyFixture = Awaited<ReturnType<typeof setupUsdy>>;

export const paidTariffs = [
  '1 bps',
  'flat fee',
  'personal 5 bps',
  'waived 5 bps',
] as const;

export const setTariff = async (
  fees: UsdyFixture['subscriptions'],
  id: string,
  tariff: (typeof paidTariffs)[number] | 'personal zero' | 'none' | 'both',
) => {
  const personal = tariff.startsWith('personal') || tariff === 'waived 5 bps';
  const limit = tariff === 'waived 5 bps' ? usd(10000) : 0;
  await fees.setFee(
    id,
    {
      active: !personal && tariff !== 'none',
      flatFee: tariff === 'flat fee' ? 1 : 0,
      bpsFee: tariff === '1 bps' ? 1 : 0,
    },
    {
      feeConfig: {
        active: personal || tariff === 'both',
        flatFee: 0,
        bpsFee: personal && tariff !== 'personal zero' ? 5 : 0,
      },
      userFeeMode: 0,
      limitVolume: limit,
      currentVolume: 0,
      lastReset: 0,
      volumeWindow: 86400,
    },
  );
};

export const depositUsdy = async (
  f: UsdyFixture,
  amount: number,
  expectedUsdy: BigNumberish,
  instantShare?: number,
  expectedCash: BigNumberish = 0,
) => {
  const { dv, rv, user, usdc, usdy, manager } = f;
  const before = await usdy.balanceOf(rv.address);
  const cashBefore = await usdc.balanceOf(rv.address);
  const params = {
    ...f,
    depositVault: DepositVault__factory.connect(dv.address, f.owner),
    checkTokensReceiver: cash(amount).eq(expectedCash),
    customRecipient: f.customRecipient,
  };
  if (instantShare === undefined) {
    await depositInstantTest(params, usdc, amount, { from: user });
  } else {
    await depositRequestTest({ ...params, instantShare }, usdc, amount, {
      from: user,
    });
  }
  expect(await usdy.balanceOf(rv.address)).eq(before.add(expectedUsdy));
  expect(await usdc.balanceOf(rv.address)).eq(cashBefore.add(expectedCash));
  expect(await usdc.allowance(dv.address, manager.address)).eq(0);
};

export const redeemUsdy = async (
  f: UsdyFixture,
  amount: number,
  expectedInput: BigNumberish,
) => {
  const { rv, user, usdc, usdy, manager } = f;
  const before = await usdy.balanceOf(rv.address);
  const price = await manager.getAssetPrice(usdy.address);
  const tx = await redeemInstantTest(
    {
      ...f,
      redemptionVault: RedemptionVault__factory.connect(rv.address, f.owner),
      additionalLiquidity: async () =>
        (
          await usdy.balanceOf(rv.address)
        )
          .mul(price)
          .div(usd(1))
          .div(10 ** 12),
    },
    usdc,
    amount,
    { from: user },
  );
  expect(await usdy.balanceOf(rv.address)).eq(before.sub(expectedInput));
  expect(await usdy.allowance(rv.address, manager.address)).eq(0);
  return tx!;
};

export const setupUsdyLoan = async (f: UsdyFixture, amount: number) => {
  const {
    rv,
    loanLp,
    mTokenLoan,
    usdc,
    redemptionVaultLoanSwapper: swapper,
    owner,
  } = f;
  await rv.setLoanLp(loanLp.address);
  await addPaymentTokenTest(
    { vault: swapper, owner },
    usdc,
    f.dataFeed.address,
    0,
    true,
  );
  await mintToken(usdc, swapper, 100000);
  await mintToken(mTokenLoan, loanLp, amount);
  await mTokenLoan.connect(loanLp).approve(rv.address, usd(amount));
};

export const checkUsdySetter = async (
  f: UsdyFixture,
  vault: UsdyFixture['dv'] | UsdyFixture['rv'],
  field: string,
  value: string | boolean | number,
) => {
  const name = field[0].toUpperCase() + field.slice(1);
  const setter = 'set' + name;
  await expect((vault.connect(f.user) as Contract)[setter](value))
    .to.be.revertedWithCustomError(vault, 'NoFunctionPermission')
    .withArgs(
      await vault.contractAdminRole(),
      vault.interface.getSighash(setter),
      f.user.address,
    );
  await usycSetterTest(
    { vault, owner: f.owner },
    setter,
    'Set' + name,
    field,
    value,
  );
};

export const checkUsdyManager = async (
  f: UsdyFixture,
  vault: UsdyFixture['dv'] | UsdyFixture['rv'],
) => {
  const factory = new OndoInstantManagerMock__factory(f.owner);
  const wrong = await factory.deploy(f.usdc.address, f.usdy.address);
  for (const address of [
    constants.AddressZero,
    f.user.address,
    wrong.address,
  ]) {
    await expect(vault.setUsdyManager(address))
      .to.be.revertedWithCustomError(vault, 'InvalidAddress')
      .withArgs(address);
  }
  const next = await factory.deploy(f.usdy.address, f.usdc.address);
  await checkUsdySetter(f, vault, 'usdyManager', next.address);
  expect(await vault.usdc()).eq(f.usdc.address);
  expect(await vault.usdy()).eq(f.usdy.address);
};
