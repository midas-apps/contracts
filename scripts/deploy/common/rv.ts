import { BigNumberish, constants } from 'ethers';
import { getAddress, isAddress, parseUnits } from 'ethers/lib/utils';
import { HardhatRuntimeEnvironment } from 'hardhat/types';

import { deployAndVerifyProxy, getDeployer, getNetworkConfig } from './utils';
import { findUsycVault } from './vault-resolver';
import { assertVaultAdminRoleMatchesV1 } from './vault-role-guard';

import { MTokenName } from '../../../config';
import {
  DepositVaultType,
  getCurrentAddresses,
  RedemptionVaultType,
  sanctionListContracts,
  TokenAddresses,
  toV2VaultKey,
  usycTellerContracts,
  usdyContracts,
} from '../../../config/constants/addresses';
import {
  contractNameToVaultType,
  getCommonContractNames,
} from '../../../helpers/contracts';
import { getAllRoles } from '../../../helpers/roles';
import {
  RedemptionVault,
  RedemptionVaultWithMToken,
  RedemptionVaultWithUSYC,
  RedemptionVaultWithUSDY,
} from '../../../typechain-types';
import {
  getDeploymentProfileForToken,
  getDeploymentTokenAddresses,
  resolveDeploymentAddress,
} from '../configs/deployment-profiles';

export type DeployRvConfigCommonLegacy = {
  version?: 'v1';
  feeReceiver?: string;
  tokensReceiver?: string;
  instantDailyLimit: BigNumberish;
  instantFee: BigNumberish;
  enableSanctionsList?: boolean;
  variationTolerance: BigNumberish;
  requestRedeemer?: string;
  /**
   * @default 0
   */
  minAmount?: BigNumberish;
  /**
   * @default 0.1
   */
  fiatAdditionalFee?: BigNumberish;
  /**
   * @default 30
   */
  fiatFlatFee?: BigNumberish;
  /**
   * @default 1000
   */
  minFiatRedeemAmount?: BigNumberish;
};

type DeployVaultConfigCommon = {
  version: 'v2';
  variationTolerance: BigNumberish;
  minAmount?: BigNumberish;
  instantFee: BigNumberish;
  enableSanctionsList?: boolean;
  tokensReceiver?: string;
  minInstantFee?: BigNumberish;
  maxInstantFee?: BigNumberish;
  maxInstantShare?: BigNumberish;
  maxApproveRequestId?: BigNumberish;
  sequentialRequestProcessing?: boolean;
};

type SwapperVault =
  | {
      mToken: MTokenName;
      redemptionVaultType: RedemptionVaultType;
    }
  | 'dummy';

type DeployRvConfigCommonNew = DeployVaultConfigCommon & {
  requestRedeemer?: string;
  mTokenDataFeed?: 'dataFeed';
  loanConfig?: {
    loanLp?: string;
    loanRepaymentAddress?: string;
    loanApr: BigNumberish;
    loanSwapperVault: Exclude<SwapperVault, 'dummy'>;
  };
};

export type DeployRvConfigCommon =
  | DeployRvConfigCommonLegacy
  | DeployRvConfigCommonNew;

export type DeployRvRegularConfig = {
  type: 'REGULAR';
} & DeployRvConfigCommon;

// TODO: remove
export type DeployRvSwapperConfig = {
  type: 'SWAPPER';
  swapperVault: SwapperVault;
  liquidityProvider?: `0x${string}` | 'dummy';
} & DeployRvConfigCommon;

export type DeployRvAaveConfig = {
  type: 'AAVE';
} & DeployRvConfigCommon;

export type DeployRvMorphoConfig = {
  type: 'MORPHO';
} & DeployRvConfigCommon;

export type DeployRvMTokenConfig = {
  type: 'MTOKEN';
  redemptionVault: string;
} & DeployRvConfigCommon;

export type DeployRvUstbConfig = {
  type: 'USTB';
  /** USTB redemption contract (IUSTBRedemption) */
  ustbRedemption: string;
} & DeployRvConfigCommon;

export type DeployRvUsycConfig = {
  type: 'USYC';
  /**
   * mToken DepositVault used to convert USDC into its mToken
   * after redeeming USYC
   * @default zero address (USYC is only used for USDC redemptions)
   */
  depositVault?:
    | `0x${string}`
    | { mToken: MTokenName; depositVaultType: DepositVaultType };
  /**
   * Redemption fee rate the USYC Teller is expected to charge the vault
   * @default 0
   */
  anticipatedFeeRate?: BigNumberish;
} & DeployRvConfigCommon;

export type DeployRvUsdyConfig = {
  type: 'USDY';
  tokensReceiver: string;
  /** Extra raw USDC allowed per payout to meet the minimum sale. */
  maxExtraUsdc: BigNumberish;
} & DeployRvConfigCommonNew;

export type DeployRvConfig =
  | DeployRvRegularConfig
  | DeployRvUstbConfig
  | DeployRvSwapperConfig
  | DeployRvAaveConfig
  | DeployRvMorphoConfig
  | DeployRvMTokenConfig
  | DeployRvUsycConfig
  | DeployRvUsdyConfig;

const DUMMY_ADDRESS = '0xFFFFFFFFFFFFFFFFFFFFFFFFFFFFFFFFFFFFFFFF';

const resolveLoanAddresses = async (
  hre: HardhatRuntimeEnvironment,
  networkConfig: DeployRvConfigCommonNew,
  addresses: Record<MTokenName, TokenAddresses>,
) => {
  if (!networkConfig.loanConfig) {
    return {
      loanLp: constants.AddressZero,
      loanRepaymentAddress: constants.AddressZero,
      loanSwapperVault: constants.AddressZero,
      loanApr: constants.AddressZero,
    };
  }
  const swapperVault = networkConfig.loanConfig.loanSwapperVault;

  const swapperVaultAddress =
    addresses[swapperVault.mToken]?.[swapperVault.redemptionVaultType];

  if (!swapperVaultAddress) {
    throw new Error('Swapper vault address is not found');
  }

  const deployer = await getDeployer(hre);

  return {
    loanLp: networkConfig.loanConfig.loanLp ?? deployer.address,
    loanRepaymentAddress:
      networkConfig.loanConfig.loanRepaymentAddress ?? deployer.address,
    loanSwapperVault: swapperVaultAddress,
    loanApr: networkConfig.loanConfig.loanApr,
  };
};

const resolveUsycDepositVault = (
  networkConfig: DeployRvUsycConfig,
  addresses: Partial<Record<MTokenName, TokenAddresses>>,
) => {
  const { depositVault } = networkConfig;

  if (!depositVault) {
    return constants.AddressZero;
  }

  if (typeof depositVault === 'string') {
    return depositVault;
  }

  const depositVaultAddress =
    addresses[depositVault.mToken]?.[depositVault.depositVaultType];

  if (!depositVaultAddress) {
    throw new Error(
      `${depositVault.mToken} ${depositVault.depositVaultType} address is not found`,
    );
  }

  return depositVaultAddress;
};

const resolveRedemptionVaultDataFeed = (
  tokenAddresses: TokenAddresses,
  token: MTokenName,
  deploymentConfigName?: string,
) => {
  const profile = getDeploymentProfileForToken(token, deploymentConfigName);

  return profile
    ? resolveDeploymentAddress(
        tokenAddresses,
        token,
        deploymentConfigName,
        profile.feedReferences.redemptionDataFeed,
      )
    : tokenAddresses.dataFeedRv ?? tokenAddresses.dataFeed;
};

export const deployRedemptionVault = async (
  hre: HardhatRuntimeEnvironment,
  token: MTokenName,
  type:
    | 'rv'
    | 'rvUstb'
    | 'rvAave'
    | 'rvMorpho'
    | 'rvMToken'
    | 'rvUsyc'
    | 'rvUsdy',
) => {
  if (token.startsWith('TAC')) {
    throw new Error('TAC tokens are not supported anymore');
  }

  const addresses = getCurrentAddresses(hre);
  const defaultTokenAddresses = addresses?.[token];
  const profile = getDeploymentProfileForToken(token, hre.deploymentConfig);
  const tokenAddresses = defaultTokenAddresses
    ? getDeploymentTokenAddresses(
        defaultTokenAddresses,
        token,
        hre.deploymentConfig,
      )
    : undefined;

  const networkConfig = getNetworkConfig(hre, token, type);

  if (!tokenAddresses) {
    throw new Error('Token config is not found');
  }

  if (networkConfig.version !== 'v2') {
    throw new Error('v1 configs are not supported anymore');
  }

  if (
    networkConfig.type === 'USDY' &&
    (!isAddress(networkConfig.tokensReceiver) ||
      getAddress(networkConfig.tokensReceiver) === constants.AddressZero)
  ) {
    throw new Error('USDY redemption vault requires a valid tokensReceiver');
  }

  const allRoles = getAllRoles();
  if (profile) {
    for (const [field, value] of [
      // TODO: should fix?
      ['tokensReceiver', networkConfig.tokensReceiver],
      ['requestRedeemer', networkConfig.requestRedeemer],
      ['minAmount', networkConfig.minAmount],
      ['enableSanctionsList', networkConfig.enableSanctionsList],
    ] as const) {
      if (value === undefined) {
        throw new Error(`Named redemption vault config requires ${field}`);
      }
    }
    if (networkConfig.loanConfig === undefined) {
      throw new Error('Named redemption vault config requires loan config');
    }
  }

  const deployer = await getDeployer(hre);

  const extraParams: unknown[] = [];

  if (networkConfig.type === 'MTOKEN') {
    extraParams.push(networkConfig.redemptionVault);
  } else if (networkConfig.type === 'USTB') {
    if (!isAddress(networkConfig.ustbRedemption)) {
      throw new Error('USTB redemption address is not configured');
    }
    extraParams.push(networkConfig.ustbRedemption);
  } else if (networkConfig.type === 'USYC') {
    const usycTeller = usycTellerContracts[hre.network.config.chainId!];

    if (!usycTeller) {
      throw new Error('USYC Teller contract is not found');
    }

    // the depositVaultUsyc of the same mToken is used as the paired vault
    // if it is already deployed, otherwise the vault is left unpaired and
    // can be paired later with `deploy:post:set:usycpairedvaults`
    const depositVaultPaired =
      findUsycVault(defaultTokenAddresses, token, 'depositVaultUsyc') ??
      constants.AddressZero;

    console.log('depositVaultPaired', depositVaultPaired);

    extraParams.push(
      usycTeller,
      resolveUsycDepositVault(networkConfig, addresses ?? {}),
      depositVaultPaired,
      networkConfig.anticipatedFeeRate ?? 0,
    );
  } else if (networkConfig.type === 'USDY') {
    const usdy = usdyContracts[hre.network.config.chainId!];
    const usdc = addresses?.paymentTokens?.usdc?.token;

    if (!usdy || !usdc) {
      throw new Error('USDY contracts or USDC token are not found');
    }
    if (networkConfig.maxExtraUsdc === undefined) {
      throw new Error('USDY redemption vault requires maxExtraUsdc');
    }

    // deployed before the deposit vault, so its fee link starts unset
    extraParams.push(
      usdc,
      usdy.token,
      usdy.manager,
      constants.AddressZero,
      networkConfig.maxExtraUsdc,
    );
  }

  const usdyInitializer =
    'initialize((uint256,uint256,uint256,address,address,address,address,address,uint256,uint256,uint256,uint256,bool),(address,address,address,address,uint256),address,address,address,address,uint256)' as const;
  const usycInitializer =
    'initialize((uint256,uint256,uint256,address,address,address,address,address,uint256,uint256,uint256,uint256,bool),(address,address,address,address,uint256),address,address,address,uint256)' as const;

  const dataFeed = networkConfig.mTokenDataFeed
    ? tokenAddresses?.[networkConfig.mTokenDataFeed]
    : resolveRedemptionVaultDataFeed(
        defaultTokenAddresses!,
        token,
        hre.deploymentConfig,
      );

  if (!dataFeed || dataFeed === constants.AddressZero) {
    throw new Error(`MToken data feed is not configured for ${token}`);
  }

  const sanctionsList = networkConfig.enableSanctionsList
    ? sanctionListContracts[hre.network.config.chainId!]
    : constants.AddressZero;

  if (!sanctionsList) {
    throw new Error('Sanctions list address is not found');
  }

  // RedemptionVaultWithMToken and RedemptionVaultWithUSTB share the signature
  const extraAddressInitializer =
    'initialize((uint256,uint256,uint256,address,address,address,address,address,uint256,uint256,uint256,uint256,bool),(address,address,address,address,uint256),address)' as const;
  const params = [
    {
      variationTolerance: networkConfig.variationTolerance,
      minAmount: networkConfig.minAmount ?? parseUnits('0', 18),
      instantFee: networkConfig.instantFee,
      ac: addresses?.accessControl,
      sanctionsList,
      mToken: tokenAddresses?.token,
      mTokenDataFeed: dataFeed,
      tokensReceiver: networkConfig.tokensReceiver ?? deployer.address,
      minInstantFee: networkConfig.minInstantFee ?? 0,
      maxInstantFee: networkConfig.maxInstantFee ?? 100_00,
      maxInstantShare: networkConfig.maxInstantShare ?? 100_00,
      maxApproveRequestId:
        networkConfig.maxApproveRequestId ?? constants.MaxUint256,
      sequentialRequestProcessing:
        networkConfig.sequentialRequestProcessing ?? false,
    },
    {
      requestRedeemer: networkConfig.requestRedeemer ?? deployer.address,
      ...(await resolveLoanAddresses(
        hre,
        networkConfig,
        addresses as Record<MTokenName, TokenAddresses>,
      )),
    },
    ...extraParams,
  ] as
    | Parameters<RedemptionVault['initialize']>
    | Parameters<RedemptionVaultWithMToken[typeof extraAddressInitializer]>
    | Parameters<RedemptionVaultWithUSYC[typeof usycInitializer]>
    | Parameters<RedemptionVaultWithUSDY[typeof usdyInitializer]>;

  const constructorParams = [
    allRoles.tokenRoles[token].redemptionVaultAdmin,
    allRoles.tokenRoles[token].greenlisted,
  ];

  await assertVaultAdminRoleMatchesV1(
    hre,
    token,
    'redemptionVault',
    constructorParams[0]!,
  );

  const deployment = await deployAndVerifyProxy(
    hre,
    getCommonContractNames()[type],
    params,
    undefined,
    {
      constructorArgs: constructorParams,
      initializer:
        networkConfig.type === 'MTOKEN' || networkConfig.type === 'USTB'
          ? extraAddressInitializer
          : networkConfig.type === 'USYC'
          ? usycInitializer
          : networkConfig.type === 'USDY'
          ? usdyInitializer
          : 'initialize',
    },
  );

  const vaultType = contractNameToVaultType(type);
  if (vaultType) {
    console.log(
      `Add to config/constants/addresses.ts: ${
        hre.network.name
      }.${token}.${toV2VaultKey(vaultType)} = '${deployment.address}'`,
    );
  }
};
