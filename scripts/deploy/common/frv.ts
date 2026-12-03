import { BigNumber, BigNumberish, constants } from 'ethers';
import { isAddress } from 'ethers/lib/utils';
import { HardhatRuntimeEnvironment } from 'hardhat/types';

import {
  deployAndVerifyProxy,
  getNetworkConfig,
  logSkipped,
  sendAndWaitForCustomTxSign,
  sendAndWaitForTimelockedTxSign,
  TxSignMetadata,
} from './utils';

import { MTokenName, PaymentTokenName } from '../../../config';
import {
  getCurrentAddresses,
  sanctionListContracts,
  V2VaultType,
} from '../../../config/constants/addresses';
import { getCommonContractNames } from '../../../helpers/contracts';
import { getRolesForToken } from '../../../helpers/roles';
import {
  FullRedemptionVault,
  FullRedemptionVault__factory,
  ManageableVault,
  ManageableVault__factory,
  MidasAccessControl,
  MidasAccessControl__factory,
} from '../../../typechain-types';
import { FullRedemptionVaultInitParamsStruct } from '../../../typechain-types/contracts/FullRedemptionVault';
import { getDeploymentProfileForToken } from '../configs/deployment-profiles';

type Address = `0x${string}`;

/** Both values are inclusive */
export type FrvBoundsConfig = {
  min: BigNumberish;
  max: BigNumberish;
};

/** Config of the full redemption vault of a product. Every field is required */
export type DeployFrvConfig = {
  /** linked v2 redemption vault of the product */
  redemptionVault: Extract<V2VaultType, `redemptionVault${string}`>;
  enableSanctionsList: boolean;
  greenlistEnabled: boolean;
  serviceFeeReceiver: Address;

  /** 1% = 100 */
  depositPercentageBps: BigNumberish;
  depositPercentageBpsBounds: FrvBoundsConfig;
  /** USD, 18 decimals */
  serviceFeeAmount: BigNumberish;
  serviceFeeAmountBounds: FrvBoundsConfig;
  /** USD, 18 decimals */
  minRequestAmount: BigNumberish;
  minRequestAmountBounds: FrvBoundsConfig;
  /** seconds */
  claimPeriod: BigNumberish;
  claimPeriodBounds: FrvBoundsConfig;
  /** 1% = 100 */
  rateToleranceBps: BigNumberish;
  rateToleranceBpsBounds: FrvBoundsConfig;
  /** 1% = 100 */
  maxRateAdjustmentBps: BigNumberish;
  maxRateAdjustmentBpsBounds: FrvBoundsConfig;

  enforceRequestUnicity: boolean;
  /** the sync only adds these two waivers, it never removes one */
  serviceFeeWaived: Address[];
  freeFromMinAmount: Address[];

  /**
   * 18 decimals, `constants.MaxUint256` means no limit.
   * Set only by `deploy:post:set:frvallowances`, the settings sync skips it
   */
  tokenAllowances: { token: PaymentTokenName; allowance: BigNumberish }[];
};

/** Settings with bounds and their setters, in the order they are synced */
const frvBoundedSettingSetters = {
  depositPercentageBps: {
    value: 'setDepositPercentageBps',
    bounds: 'setDepositPercentageBpsBounds',
  },
  serviceFeeAmount: {
    value: 'setServiceFeeAmount',
    bounds: 'setServiceFeeAmountBounds',
  },
  minRequestAmount: {
    value: 'setMinRequestAmount',
    bounds: 'setMinRequestAmountBounds',
  },
  claimPeriod: {
    value: 'setClaimPeriod',
    bounds: 'setClaimPeriodBounds',
  },
  rateToleranceBps: {
    value: 'setRateToleranceBps',
    bounds: 'setRateToleranceBpsBounds',
  },
  maxRateAdjustmentBps: {
    value: 'setMaxRateAdjustmentBps',
    bounds: 'setMaxRateAdjustmentBpsBounds',
  },
} as const;

export type FrvBoundedSetting = keyof typeof frvBoundedSettingSetters;

export const frvBoundedSettings = Object.keys(
  frvBoundedSettingSetters,
) as FrvBoundedSetting[];

/** The contract accepts no maximum above 100% for these */
const frvPercentSettings: readonly FrvBoundedSetting[] = [
  'depositPercentageBps',
  'rateToleranceBps',
  'maxRateAdjustmentBps',
];

const ONE_HUNDRED_PERCENT = 100_00;

/** Every field of the config, to find a missing one at run time */
const frvConfigFields: Record<keyof DeployFrvConfig, true> = {
  redemptionVault: true,
  enableSanctionsList: true,
  greenlistEnabled: true,
  serviceFeeReceiver: true,
  depositPercentageBps: true,
  depositPercentageBpsBounds: true,
  serviceFeeAmount: true,
  serviceFeeAmountBounds: true,
  minRequestAmount: true,
  minRequestAmountBounds: true,
  claimPeriod: true,
  claimPeriodBounds: true,
  rateToleranceBps: true,
  rateToleranceBpsBounds: true,
  maxRateAdjustmentBps: true,
  maxRateAdjustmentBpsBounds: true,
  enforceRequestUnicity: true,
  serviceFeeWaived: true,
  freeFromMinAmount: true,
  tokenAllowances: true,
};

const isMissing = (value: unknown) => value === undefined || value === null;

/**
 * Fields of a config that have no value. Without this check a missing
 * yes/no field would count as `false`
 */
export const getFrvMissingFields = (config: DeployFrvConfig) => {
  const missing: string[] = (
    Object.keys(frvConfigFields) as (keyof DeployFrvConfig)[]
  ).filter((name) => isMissing(config[name]));

  for (const name of frvBoundedSettings) {
    const bounds = config[`${name}Bounds`];
    if (isMissing(bounds)) continue;

    for (const side of ['min', 'max'] as const) {
      if (isMissing(bounds[side])) missing.push(`${name}Bounds.${side}`);
    }
  }

  return missing;
};

const assertFrvConfigComplete = (config: DeployFrvConfig) => {
  const missing = getFrvMissingFields(config);

  if (missing.length) {
    throw new Error(`frv config has no value for: ${missing.join(', ')}`);
  }
};

const isSameAddress = (a: string, b: string) =>
  a.toLowerCase() === b.toLowerCase();

/** The sanctions list of the network, or the zero address */
export const getFrvSanctionsList = (
  config: Pick<DeployFrvConfig, 'enableSanctionsList'>,
  chainId: number,
) => {
  if (!config.enableSanctionsList) return constants.AddressZero;

  const sanctionsList = sanctionListContracts[chainId];

  if (!sanctionsList) {
    throw new Error('Sanctions list address is not found');
  }

  return sanctionsList;
};

/** Params of `FullRedemptionVault.initialize` for a config */
export const getFrvInitParams = (
  config: DeployFrvConfig,
  addresses: {
    accessControl: string;
    sanctionsList: string;
    redemptionVault: string;
  },
): FullRedemptionVaultInitParamsStruct => ({
  ac: addresses.accessControl,
  sanctionsList: addresses.sanctionsList,
  redemptionVault: addresses.redemptionVault,
  serviceFeeReceiver: config.serviceFeeReceiver,
  depositPercentageBps: config.depositPercentageBps,
  serviceFeeAmount: config.serviceFeeAmount,
  claimPeriod: config.claimPeriod,
  rateToleranceBps: config.rateToleranceBps,
  maxRateAdjustmentBps: config.maxRateAdjustmentBps,
  minRequestAmount: config.minRequestAmount,
  enforceRequestUnicity: config.enforceRequestUnicity,
  depositPercentageBpsBounds: config.depositPercentageBpsBounds,
  serviceFeeAmountBounds: config.serviceFeeAmountBounds,
  minRequestAmountBounds: config.minRequestAmountBounds,
  claimPeriodBounds: config.claimPeriodBounds,
  rateToleranceBpsBounds: config.rateToleranceBpsBounds,
  maxRateAdjustmentBpsBounds: config.maxRateAdjustmentBpsBounds,
});

/** Problems of the number settings of a config against their own bounds */
export const getFrvBoundsProblems = (config: DeployFrvConfig) => {
  const problems: string[] = [];

  for (const name of frvBoundedSettings) {
    const value = BigNumber.from(config[name]);
    const min = BigNumber.from(config[`${name}Bounds`].min);
    const max = BigNumber.from(config[`${name}Bounds`].max);

    if (min.gt(max)) {
      problems.push(`${name}Bounds: min is above max (${min} > ${max})`);
    } else if (value.lt(min) || value.gt(max)) {
      problems.push(`${name} ${value} is outside its bounds [${min}, ${max}]`);
    }

    if (frvPercentSettings.includes(name) && max.gt(ONE_HUNDRED_PERCENT)) {
      problems.push(
        `${name}Bounds: max ${max} is above 100% (${ONE_HUNDRED_PERCENT})`,
      );
    }
  }

  return problems;
};

/**
 * Checks of a config before deployment.
 * Returns every problem found, as text
 */
export const getFrvDeployProblems = async (
  config: DeployFrvConfig,
  context: {
    accessControl: Pick<MidasAccessControl, 'address' | 'isUserFacingRole'>;
    redemptionVault: Pick<ManageableVault, 'mToken' | 'accessControl'>;
    /** address of the mToken of the product */
    mToken: string;
    adminRole: string;
    greenlistedRole: string;
  },
) => {
  // the checks below need a complete config
  const missing = getFrvMissingFields(config);
  if (missing.length) return missing.map((name) => `${name} is missing`);

  const problems = getFrvBoundsProblems(config);

  if (
    !isAddress(config.serviceFeeReceiver) ||
    isSameAddress(config.serviceFeeReceiver, constants.AddressZero)
  ) {
    problems.push(
      `serviceFeeReceiver ${config.serviceFeeReceiver} is not a valid receiver`,
    );
  }

  const vaultMToken = await context.redemptionVault.mToken();
  if (!isSameAddress(vaultMToken, context.mToken)) {
    problems.push(
      `the redemption vault has mToken ${vaultMToken}, the product has ${context.mToken}`,
    );
  }

  const vaultAccessControl = await context.redemptionVault.accessControl();
  if (!isSameAddress(vaultAccessControl, context.accessControl.address)) {
    problems.push(
      `the redemption vault has access control ${vaultAccessControl}, the network has ${context.accessControl.address}`,
    );
  }

  if (context.adminRole === context.greenlistedRole) {
    problems.push('the admin role is equal to the greenlist role');
  }

  if (await context.accessControl.isUserFacingRole(context.adminRole)) {
    problems.push(
      `the admin role ${context.adminRole} is marked as user facing in the access control: every admin call would fail`,
    );
  }

  return problems;
};

/** Constructor args of the vault of a product, its admin role and its greenlist role */
export const getFrvConstructorArgs = (token: MTokenName) => {
  const roles = getRolesForToken(token);

  if (!roles.fullRedemptionVaultAdmin) {
    throw new Error(
      `${token} is not in fullRedemptionVaultTokens of helpers/roles.ts: it has no admin role of a full redemption vault`,
    );
  }

  return [roles.fullRedemptionVaultAdmin, roles.greenlisted];
};

const frvLabel = 'fullRedemptionVault';

/** The vault has one address for a product, so it works with the default deployment config only */
const assertDefaultDeploymentConfig = (
  hre: HardhatRuntimeEnvironment,
  token: MTokenName,
) => {
  if (getDeploymentProfileForToken(token, hre.deploymentConfig)) {
    throw new Error(
      `Full redemption vault does not support the deployment config "${hre.deploymentConfig}"`,
    );
  }
};

export const deployFullRedemptionVault = async (
  hre: HardhatRuntimeEnvironment,
  token: MTokenName,
) => {
  assertDefaultDeploymentConfig(hre, token);

  const constructorArgs = getFrvConstructorArgs(token);
  const config = getNetworkConfig(hre, token, 'frv');
  const addresses = getCurrentAddresses(hre, 'v2');
  const tokenAddresses = addresses?.[token];

  if (!tokenAddresses?.token) {
    throw new Error(`${token} token address is not configured`);
  }

  if (!addresses?.accessControl) {
    throw new Error('Access control address is not configured');
  }

  const redemptionVault = tokenAddresses[config.redemptionVault];

  if (!redemptionVault) {
    throw new Error(
      `${token} ${config.redemptionVault}V2 address is not configured`,
    );
  }

  const sanctionsList = getFrvSanctionsList(
    config,
    hre.network.config.chainId!,
  );

  const problems = await getFrvDeployProblems(config, {
    accessControl: MidasAccessControl__factory.connect(
      addresses.accessControl,
      hre.ethers.provider,
    ),
    redemptionVault: ManageableVault__factory.connect(
      redemptionVault,
      hre.ethers.provider,
    ),
    mToken: tokenAddresses.token,
    adminRole: constructorArgs[0],
    greenlistedRole: constructorArgs[1],
  });

  if (problems.length) {
    throw new Error(
      `${token} full redemption vault config has problems, nothing is deployed:\n- ${problems.join(
        '\n- ',
      )}`,
    );
  }

  const deployment = await deployAndVerifyProxy(
    hre,
    getCommonContractNames().frv,
    [
      getFrvInitParams(config, {
        accessControl: addresses.accessControl,
        sanctionsList,
        redemptionVault,
      }),
    ],
    undefined,
    { constructorArgs },
  );

  console.log(
    `Add to config/constants/addresses.ts: ${hre.network.name}.${token}.${frvLabel} = '${deployment.address}'`,
  );
};

/**
 * Sends one call for each setting of `vault` that differs from `config`.
 * The bounds and the service fee receiver go through the timelock.
 * A value outside the bounds on the chain is skipped until the new bounds
 * are executed
 */
export const applyFrvSettings = async (
  hre: HardhatRuntimeEnvironment,
  mToken: MTokenName,
  vault: FullRedemptionVault,
  config: DeployFrvConfig,
  sanctionsList: string,
) => {
  assertFrvConfigComplete(config);

  const boundsProblems = getFrvBoundsProblems(config);

  if (boundsProblems.length) {
    throw new Error(
      `${mToken} frv config has problems, nothing is sent:\n- ${boundsProblems.join(
        '\n- ',
      )}`,
    );
  }

  const label = `${mToken} ${frvLabel}`;

  const metadata = (
    subAction:
      | 'set-vault-setting'
      | 'set-greenlist-enabled'
      | 'add-fee-waived'
      | 'free-from-min-amount',
    name: string,
    current: unknown,
    target: unknown,
  ): TxSignMetadata => ({
    mToken,
    action: 'update-vault',
    subAction,
    comment: `set ${label} ${name}: ${current} -> ${target}`,
    changes: [{ field: `${frvLabel}.${name}`, current, target }],
  });

  const currentSanctionsList = await vault.sanctionsList();
  if (isSameAddress(currentSanctionsList, sanctionsList)) {
    console.log(`${label} sanctionsList is already ${sanctionsList}`);
  } else {
    await sendAndWaitForCustomTxSign(
      hre,
      await vault.populateTransaction.setSanctionsList(sanctionsList),
      metadata(
        'set-vault-setting',
        'sanctionsList',
        currentSanctionsList,
        sanctionsList,
      ),
    );
  }

  const currentGreenlistEnabled = await vault.greenlistEnabled();
  if (currentGreenlistEnabled === config.greenlistEnabled) {
    console.log(
      `${label} greenlistEnabled is already ${config.greenlistEnabled}`,
    );
  } else {
    await sendAndWaitForCustomTxSign(
      hre,
      await vault.populateTransaction.setGreenlistEnable(
        config.greenlistEnabled,
      ),
      metadata(
        'set-greenlist-enabled',
        'greenlistEnabled',
        currentGreenlistEnabled,
        config.greenlistEnabled,
      ),
    );
  }

  const currentReceiver = await vault.serviceFeeReceiver();
  if (isSameAddress(currentReceiver, config.serviceFeeReceiver)) {
    console.log(
      `${label} serviceFeeReceiver is already ${config.serviceFeeReceiver}`,
    );
  } else {
    await sendAndWaitForTimelockedTxSign(
      hre,
      await vault.populateTransaction.setServiceFeeReceiver(
        config.serviceFeeReceiver,
      ),
      metadata(
        'set-vault-setting',
        'serviceFeeReceiver',
        currentReceiver,
        config.serviceFeeReceiver,
      ),
    );
  }

  for (const name of frvBoundedSettings) {
    const setters = frvBoundedSettingSetters[name];
    const boundsName = `${name}Bounds` as const;
    const currentBounds = await vault[boundsName]();

    const currentValue = await vault[name]();
    if (currentValue.eq(config[name])) {
      console.log(`${label} ${name} is already ${currentValue}`);
    } else if (
      currentBounds.min.gt(config[name]) ||
      currentBounds.max.lt(config[name])
    ) {
      logSkipped(
        `${label} ${name}: ${config[name]} is outside the bounds on the chain [${currentBounds.min}, ${currentBounds.max}], not sent. Run the sync again after the new bounds are executed`,
      );
    } else {
      await sendAndWaitForCustomTxSign(
        hre,
        await vault.populateTransaction[setters.value](config[name]),
        metadata('set-vault-setting', name, currentValue, config[name]),
      );
    }

    const { min, max } = config[boundsName];
    if (currentBounds.min.eq(min) && currentBounds.max.eq(max)) {
      console.log(`${label} ${boundsName} is already ${min}/${max}`);
    } else {
      await sendAndWaitForTimelockedTxSign(
        hre,
        await vault.populateTransaction[setters.bounds]({ min, max }),
        metadata(
          'set-vault-setting',
          boundsName,
          `${currentBounds.min}/${currentBounds.max}`,
          `${min}/${max}`,
        ),
      );
    }
  }

  const currentUnicity = await vault.enforceRequestUnicity();
  if (currentUnicity === config.enforceRequestUnicity) {
    console.log(
      `${label} enforceRequestUnicity is already ${config.enforceRequestUnicity}`,
    );
  } else {
    await sendAndWaitForCustomTxSign(
      hre,
      await vault.populateTransaction.setEnforceRequestUnicity(
        config.enforceRequestUnicity,
      ),
      metadata(
        'set-vault-setting',
        'enforceRequestUnicity',
        currentUnicity,
        config.enforceRequestUnicity,
      ),
    );
  }

  for (const account of config.serviceFeeWaived) {
    if (await vault.serviceFeeWaived(account)) {
      console.log(`${label} service fee is already waived for ${account}`);
      continue;
    }

    await sendAndWaitForCustomTxSign(
      hre,
      await vault.populateTransaction.setServiceFeeWaived(account, true),
      metadata('add-fee-waived', `serviceFeeWaived[${account}]`, false, true),
    );
  }

  for (const account of config.freeFromMinAmount) {
    if (await vault.isFreeFromMinAmount(account)) {
      console.log(`${label} ${account} is already free from min amount`);
      continue;
    }

    await sendAndWaitForCustomTxSign(
      hre,
      await vault.populateTransaction.freeFromMinAmount(account, true),
      metadata(
        'free-from-min-amount',
        `isFreeFromMinAmount[${account}]`,
        false,
        true,
      ),
    );
  }
};

/** Syncs the settings of the deployed vault of a product with its `frv` config */
export const setFullRedemptionVaultSettings = async (
  hre: HardhatRuntimeEnvironment,
  mToken: MTokenName,
) => {
  assertDefaultDeploymentConfig(hre, mToken);

  const config = getNetworkConfig(hre, mToken, 'frv');
  const address = getCurrentAddresses(hre, 'v2')?.[mToken]?.[frvLabel];

  if (!address) {
    throw new Error(`${mToken} ${frvLabel} address is not configured`);
  }

  await applyFrvSettings(
    hre,
    mToken,
    FullRedemptionVault__factory.connect(address, hre.ethers.provider),
    config,
    getFrvSanctionsList(config, hre.network.config.chainId!),
  );
};

/**
 * Sets the allowance of each given token. Every token must be a stable
 * payment token of the linked redemption vault, else nothing is sent
 */
export const applyFrvTokenAllowances = async (
  hre: HardhatRuntimeEnvironment,
  mToken: MTokenName,
  vault: FullRedemptionVault,
  redemptionVault: Pick<ManageableVault, 'tokensConfig'>,
  allowances: {
    token: PaymentTokenName;
    address: string;
    allowance: BigNumberish;
  }[],
) => {
  for (const { token, address } of allowances) {
    const tokenConfig = await redemptionVault.tokensConfig(address);

    if (tokenConfig.dataFeed === constants.AddressZero) {
      throw new Error(
        `${token} is not a payment token of the redemption vault`,
      );
    }

    if (!tokenConfig.stable) {
      throw new Error(
        `${token} is not a stable payment token of the redemption vault`,
      );
    }
  }

  for (const { token, address, allowance } of allowances) {
    const current = await vault.tokenAllowance(address);

    if (current.eq(allowance)) {
      console.log(
        `${mToken} ${frvLabel} allowance of ${token} is already ${current}`,
      );
      continue;
    }

    await sendAndWaitForCustomTxSign(
      hre,
      await vault.populateTransaction.changeTokenAllowance(address, allowance),
      {
        mToken,
        action: 'update-vault',
        subAction: 'set-vault-setting',
        comment: `set ${mToken} ${frvLabel} allowance of ${token}: ${current} -> ${allowance}`,
        changes: [
          {
            field: `${frvLabel}.tokenAllowance[${token}]`,
            current,
            target: allowance,
          },
        ],
      },
    );
  }
};

/** Sets the allowances of the deployed vault to `tokenAllowances` of its `frv` config */
export const setFullRedemptionVaultAllowances = async (
  hre: HardhatRuntimeEnvironment,
  mToken: MTokenName,
) => {
  assertDefaultDeploymentConfig(hre, mToken);

  const config = getNetworkConfig(hre, mToken, 'frv');
  assertFrvConfigComplete(config);

  const addresses = getCurrentAddresses(hre, 'v2');
  const address = addresses?.[mToken]?.[frvLabel];

  if (!address) {
    throw new Error(`${mToken} ${frvLabel} address is not configured`);
  }

  const vault = FullRedemptionVault__factory.connect(
    address,
    hre.ethers.provider,
  );

  await applyFrvTokenAllowances(
    hre,
    mToken,
    vault,
    ManageableVault__factory.connect(
      await vault.redemptionVault(),
      hre.ethers.provider,
    ),
    config.tokenAllowances.map(({ token, allowance }) => {
      const tokenAddress = addresses?.paymentTokens?.[token]?.token;

      if (!tokenAddress) {
        throw new Error(
          `Payment token address is not found for ${token} on ${hre.network.name}`,
        );
      }

      return { token, address: tokenAddress, allowance };
    }),
  );
};
