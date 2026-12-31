import { loadFixture } from '@nomicfoundation/hardhat-network-helpers';
import { expect } from 'chai';
import {
  BigNumber,
  Contract,
  ContractTransaction,
  constants,
  utils,
} from 'ethers';
import { ethers, network } from 'hardhat';

import { rpcUrls } from '../../../config';
import { DataFeedTest, RedemptionVaultTest } from '../../../typechain-types';
import { deployProxyContract } from '../../common/deploy.helpers';
import {
  DV_USDY_INIT_FN,
  RV_USDY_INIT_FN,
  getInitializerParamsDvWithUsdy,
  getInitializerParamsRvWithUsdy,
  getInitializerParamsRv,
} from '../../common/vault-initializer.helpers';
import {
  deployIntegrationMToken,
  setupIntegrationBase,
} from '../helpers/ac.helpers';
import { resetFork } from '../helpers/fork.helpers';
import {
  assertUsdyFork,
  block,
  buyer,
  fundUser,
  ondoContracts,
  seller,
  usd,
} from '../helpers/usdy.helpers';

async function setupUsdyFork() {
  if (network.name !== 'hardhat') throw new Error('Local Hardhat required');
  await resetFork(rpcUrls.main, block);
  await assertUsdyFork();
  const {
    owner,
    testUser,
    accessControl,
    mTBILL: mToken,
    tokensReceiver,
    requestRedeemer,
    roles,
    clawbackReceiver,
  } = await setupIntegrationBase();
  const user = testUser.address;
  const ondo = await ondoContracts();
  const { usdc, usdy, manager, id } = ondo;
  const tokenRoles = roles.tokenRoles.mTBILL;
  const aggregator = await ethers.deployContract('AggregatorV3Mock');
  const decimals = await aggregator.decimals();
  await aggregator.setRoundData(utils.parseUnits('1', decimals));
  const dataFeed = await deployProxyContract<DataFeedTest>('DataFeedTest', [
    accessControl.address,
    aggregator.address,
    3 * 24 * 3600,
    utils.parseUnits('0.1', decimals),
    utils.parseUnits('10000', decimals),
    constants.AddressZero,
  ]);
  const limit = usd('10000');
  const common = {
    accessControl,
    mockedSanctionsList: constants.AddressZero,
    mTBILL: mToken,
    mTokenToUsdDataFeed: dataFeed,
    tokensReceiver,
    minAmount: 0,
    instantFee: 0,
  };
  const assets = { usdc, usdy, usdyManager: manager };
  const library = await ethers.deployContract('VaultsWithUSDYLibrary');
  const libraries = { VaultsWithUSDYLibrary: library.address };
  const rv = await deployProxyContract(
    'RedemptionVaultWithUSDY',
    getInitializerParamsRvWithUsdy({
      ...common,
      ...assets,
      requestRedeemer,
      maxExtraUsdc: 0,
    }),
    RV_USDY_INIT_FN,
    [tokenRoles.redemptionVaultAdmin, tokenRoles.greenlisted],
    libraries,
  );
  const dv = await deployProxyContract(
    'DepositVaultWithUSDY',
    getInitializerParamsDvWithUsdy({
      ...common,
      ...assets,
      tokensReceiver: rv,
      redemptionVaultPaired: rv,
      maxAmountPerRequest: limit,
    }),
    DV_USDY_INIT_FN,
    [tokenRoles.depositVaultAdmin, tokenRoles.greenlisted],
    libraries,
  );

  const grant = accessControl['grantRole(bytes32,address)'];
  await grant(tokenRoles.minter, dv.address);
  await grant(tokenRoles.burner, rv.address);
  for (const vault of [dv, rv]) {
    expect(await id(vault.address)).to.equal(constants.HashZero);
    expect(await vault.usdyManager()).to.equal(manager.address);
    expect(await vault.usdc()).to.equal(usdc.address);
    expect(await vault.usdy()).to.equal(usdy.address);
    await vault.addPaymentToken(
      usdc.address,
      dataFeed.address,
      0,
      constants.MaxUint256,
      true,
    );
    await vault.setInstantLimitConfig(3600, limit);
  }
  expect(await dv.tokensReceiver()).to.equal(rv.address);
  expect(await dv.redemptionVaultPaired()).to.equal(rv.address);
  expect(await rv.depositVaultPaired()).to.equal(constants.AddressZero);
  await dv.setUsdyDepositsEnabled(true);
  await fundUser(usdc, user);
  await usdc.connect(testUser).approve(dv.address, constants.MaxUint256);
  await mToken.connect(testUser).approve(rv.address, constants.MaxUint256);

  const deposit = (value: string): Promise<ContractTransaction> =>
    dv
      .connect(testUser)
      ['depositInstant(address,uint256,uint256,bytes32)'](
        usdc.address,
        usd(value),
        usd(value),
        constants.HashZero,
      );
  const request = (
    value: string,
    share: number,
  ): Promise<ContractTransaction> =>
    dv
      .connect(testUser)
      [
        'depositRequest(address,uint256,bytes32,address,uint256,uint256,address)'
      ](usdc.address, usd(value), constants.HashZero, user, share, 0, user);
  const redeem = (value: string): Promise<ContractTransaction> =>
    rv
      .connect(testUser)
      ['redeemInstant(address,uint256,uint256)'](
        usdc.address,
        usd(value),
        usd(value),
      );

  const deployLoanSwapper = async () => {
    const mTokenLoan = await deployIntegrationMToken(
      accessControl.address,
      clawbackReceiver.address,
      tokenRoles,
      { name: 'Loan token', symbol: 'LOAN' },
    );
    const redemptionVaultLoanSwapper =
      await deployProxyContract<RedemptionVaultTest>(
        'RedemptionVaultTest',
        getInitializerParamsRv({
          ...common,
          mTBILL: mTokenLoan,
          requestRedeemer,
        }),
      );
    await grant(tokenRoles.burner, redemptionVaultLoanSwapper.address);
    await grant(
      await redemptionVaultLoanSwapper.contractAdminRole(),
      owner.address,
    );
    await redemptionVaultLoanSwapper.setWaivedFeeAccount(rv.address, true);
    await rv.setLoanSwapperVault(redemptionVaultLoanSwapper.address);
    return { mTokenLoan, redemptionVaultLoanSwapper };
  };
  const checkRate = async (vault: Contract, accountId: string) => {
    expect(await id(vault.address)).eq(accountId);
    const module =
      vault.address === dv.address
        ? await manager.ondoSubscriptionFees()
        : await manager.ondoRedemptionFees();
    const fees = await ethers.getContractAt('IOndoFees', module);
    const [general, personal] = await fees.getActiveFeeConfig(
      usdy.address,
      usdc.address,
      accountId,
    );
    expect(general.active).not.eq(personal.feeConfig.active);
    const active = general.active ? general : personal.feeConfig;
    expect(active.flatFee).eq(0);
    expect(active.bpsFee).eq(0);
  };
  const price = (): Promise<BigNumber> =>
    ondo.oracle.getAssetPrice(usdy.address);
  return {
    ...ondo,
    owner,
    user,
    testUser,
    dv,
    rv,
    mToken,
    library,
    dataFeed,
    deployLoanSwapper,
    deposit,
    request,
    redeem,
    checkRate,
    price,
  };
}

// A reset invalidates snapshots taken by the other suite.
export async function usdyDepositFixture() {
  return setupUsdyFork();
}

export async function usdyRedemptionFixture() {
  return setupUsdyFork();
}

export async function registeredPair(fixture: typeof setupUsdyFork) {
  const pair = await loadFixture(fixture);
  const { register, dv, rv, checkRate } = pair;
  await register([dv.address], buyer);
  await register([rv.address], seller);
  await checkRate(dv, buyer);
  await checkRate(rv, seller);
  return pair;
}

export async function investedPair() {
  const pair = await registeredPair(usdyRedemptionFixture);
  await pair.deposit('400');
  expect(await pair.usdc.balanceOf(pair.rv.address)).eq(0);
  expect(await pair.usdy.balanceOf(pair.rv.address)).gt(0);
  return pair;
}
