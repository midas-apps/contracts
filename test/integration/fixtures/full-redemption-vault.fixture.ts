import { constants } from 'ethers';
import { parseUnits } from 'ethers/lib/utils';
import { ethers } from 'hardhat';

import { chainIds, rpcUrls } from '../../../config';
import { fullRedemptionVaultTokens } from '../../../helpers/roles';
import {
  DeployFrvConfig,
  getFrvConstructorArgs,
  getFrvInitParams,
  getFrvSanctionsList,
} from '../../../scripts/deploy/common/frv';
import {
  AggregatorV3Mock,
  DataFeedTest,
  FullRedemptionVault,
  RedemptionVaultTest,
} from '../../../typechain-types';
import { mintToken } from '../../common/common.helpers';
import { deployProxyContract } from '../../common/deploy.helpers';
import { getInitializerParamsRv } from '../../common/fixtures';
import { setupIntegrationBase } from '../helpers/ac.helpers';
import { impersonateAndFundAccount, resetFork } from '../helpers/fork.helpers';
import { MAINNET_ADDRESSES } from '../helpers/mainnet-addresses';

const FORK_BLOCK_NUMBER = 24441000;
const DAY = 24 * 3600;

/**
 * All numbers are for the tests only. Product has not given the real values.
 *
 * With them 1 mToken is 1.05 USD, the deposit is 2% of the request value,
 * the service fee is 4,000 USD and the claim period is 30 days
 */
export const FRV_FORK_MTOKEN_PRICE = '1.05';

export const FRV_FORK_ALLOWANCE = parseUnits('1000000');

export const getFrvForkConfig = (
  serviceFeeReceiver: string,
): DeployFrvConfig => ({
  redemptionVault: 'redemptionVault',
  enableSanctionsList: true,
  greenlistEnabled: false,
  serviceFeeReceiver: serviceFeeReceiver as `0x${string}`,
  depositPercentageBps: 200,
  depositPercentageBpsBounds: { min: 0, max: 500 },
  serviceFeeAmount: parseUnits('4000'),
  serviceFeeAmountBounds: { min: 0, max: parseUnits('10000') },
  minRequestAmount: parseUnits('100'),
  minRequestAmountBounds: { min: 0, max: parseUnits('100000') },
  claimPeriod: 30 * DAY,
  claimPeriodBounds: { min: DAY, max: 90 * DAY },
  rateToleranceBps: 500,
  rateToleranceBpsBounds: { min: 0, max: 1000 },
  maxRateAdjustmentBps: 100,
  maxRateAdjustmentBpsBounds: { min: 0, max: 300 },
  enforceRequestUnicity: true,
  serviceFeeWaived: [],
  freeFromMinAmount: [],
  tokenAllowances: [
    { token: 'usdc', allowance: FRV_FORK_ALLOWANCE },
    { token: 'usdt', allowance: FRV_FORK_ALLOWANCE },
  ],
});

/**
 * The constructor args that the deploy script gives for a product. No product
 * of the repository has a full redemption vault yet, so the test product is
 * in the list only while its roles are read
 */
const getTestConstructorArgs = () => {
  fullRedemptionVaultTokens.push('mTBILL');
  try {
    return getFrvConstructorArgs('mTBILL');
  } finally {
    fullRedemptionVaultTokens.pop();
  }
};

const deployDataFeed = async (accessControl: string, price: string) => {
  const aggregator = (await (
    await ethers.getContractFactory('AggregatorV3Mock')
  ).deploy()) as AggregatorV3Mock;
  const decimals = await aggregator.decimals();

  await aggregator.setRoundData(parseUnits(price, decimals));

  return deployProxyContract<DataFeedTest>('DataFeedTest', [
    accessControl,
    aggregator.address,
    3 * DAY,
    parseUnits('0.1', decimals),
    parseUnits('10000', decimals),
    constants.AddressZero,
  ]);
};

/**
 * A fork of mainnet with a new access control, a new mToken and its
 * redemption vault, and a full redemption vault that is deployed with the
 * init params that the deploy script builds from a config.
 *
 * From mainnet: USDC, USDT and the sanctions list.
 *
 * `testUser` has 250,000 mTokens, 20,000 USDC and 20,000 USDT, and has
 * approved the vault for all of them
 */
export async function fullRedemptionVaultForkFixture() {
  await resetFork(rpcUrls.main, FORK_BLOCK_NUMBER);

  const base = await setupIntegrationBase();
  const {
    accessControl,
    mTBILL,
    owner,
    tokensReceiver,
    feeReceiver,
    requestRedeemer,
    testUser,
    roles,
  } = base;
  const tokenRoles = roles.tokenRoles.mTBILL;

  const stableDataFeed = await deployDataFeed(accessControl.address, '1');
  const mTokenDataFeed = await deployDataFeed(
    accessControl.address,
    FRV_FORK_MTOKEN_PRICE,
  );

  const usdc = await ethers.getContractAt(
    'IERC20Metadata',
    MAINNET_ADDRESSES.USDC,
  );
  const usdt = await ethers.getContractAt(
    'IERC20Metadata',
    MAINNET_ADDRESSES.USDT,
  );
  const usdcWhale = await impersonateAndFundAccount(
    MAINNET_ADDRESSES.USDC_WHALE_BINANCE,
  );
  const usdtWhale = await impersonateAndFundAccount(
    MAINNET_ADDRESSES.USDT_WHALE_BINANCE,
  );

  const redemptionVault = await deployProxyContract<RedemptionVaultTest>(
    'RedemptionVaultTest',
    getInitializerParamsRv({
      accessControl: accessControl.address,
      mockedSanctionsList: constants.AddressZero,
      mTBILL: mTBILL.address,
      mTokenToUsdDataFeed: mTokenDataFeed.address,
      tokensReceiver: tokensReceiver.address,
      minAmount: parseUnits('0'),
      instantFee: 0,
      variationTolerance: 200,
      maxApproveRequestId: constants.MaxUint256,
      requestRedeemer: requestRedeemer.address,
    }),
    undefined,
  );

  for (const token of [usdc, usdt]) {
    await redemptionVault
      .connect(owner)
      .addPaymentToken(
        token.address,
        stableDataFeed.address,
        0,
        constants.MaxUint256,
        true,
      );
  }

  const config = getFrvForkConfig(feeReceiver.address);
  const [adminRole, greenlistedRole] = getTestConstructorArgs();

  const fullRedemptionVault = await deployProxyContract<FullRedemptionVault>(
    'FullRedemptionVault',
    [
      getFrvInitParams(config, {
        accessControl: accessControl.address,
        sanctionsList: getFrvSanctionsList(config, chainIds.main),
        redemptionVault: redemptionVault.address,
      }),
    ],
    'initialize',
    [adminRole, greenlistedRole],
  );

  // setup outside the vault, its admin and the burner role of the mToken
  await accessControl['grantRole(bytes32,address)'](adminRole, owner.address);
  await accessControl['grantRole(bytes32,address)'](
    tokenRoles.burner,
    fullRedemptionVault.address,
  );

  for (const token of [usdc, usdt]) {
    await fullRedemptionVault
      .connect(owner)
      .changeTokenAllowance(token.address, FRV_FORK_ALLOWANCE);
  }

  await mintToken(mTBILL, testUser, 250_000);
  await mTBILL
    .connect(testUser)
    .approve(fullRedemptionVault.address, constants.MaxUint256);

  for (const [token, whale] of [
    [usdc, usdcWhale],
    [usdt, usdtWhale],
  ] as const) {
    await token
      .connect(whale)
      .transfer(testUser.address, parseUnits('20000', 6));
    await token
      .connect(testUser)
      .approve(fullRedemptionVault.address, constants.MaxUint256);
  }

  return {
    ...base,
    config,
    usdc,
    usdt,
    usdcWhale,
    usdtWhale,
    stableDataFeed,
    mTokenDataFeed,
    redemptionVault,
    fullRedemptionVault,
  };
}
