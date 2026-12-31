import { BigNumberish } from 'ethers';
import { HardhatRuntimeEnvironment } from 'hardhat/types';

import {
  AddFeeWaivedConfig,
  AddPaymentTokensConfig,
  SetAaveConfigConfig,
  SetMorphoConfigConfig,
  SetUsycConfigConfig,
} from './common-vault';
import {
  DataFeedAggregatorsConfig,
  DeployCustomAggregatorAdjustedConfig,
  DeployCustomAggregatorConfig,
  DeployDataFeedConfig,
  SetRoundDataConfig,
} from './data-feed';
import {
  DeployDvAaveConfig,
  DeployDvMorphoConfig,
  DeployDvMTokenConfig,
  DeployDvRegularConfig,
  DeployDvUstbConfig,
  DeployDvUsycConfig,
  DeployDvUsdyConfig,
} from './dv';
import type { GreenlistConfig } from './greenlist';
import {
  FunctionRolesConfig,
  GrantAllTokenRolesConfig,
  GrantDefaultAdminRoleToAcAdminConfig,
  RevokeTokenRolesConfig,
} from './roles';
import {
  DeployRvAaveConfig,
  DeployRvMorphoConfig,
  DeployRvMTokenConfig,
  DeployRvRegularConfig,
  DeployRvSwapperConfig,
  DeployRvUstbConfig,
  DeployRvUsycConfig,
  DeployRvUsdyConfig,
} from './rv';
import { DeployTimelockConfig } from './timelock';
import type { DeployTokenConfig } from './token';
import { toFunctionSelector } from './utils';
import type {
  FreeFromMinAmountConfig,
  InstantLimitsConfig,
  MintRateLimitsConfig,
  PreferLoanLiquidityConfig,
  SetMTokenVaultConfig,
  SetUstbVaultConfig,
  TokenConfig,
} from './v2-post-deploy';

import { LzNetwork, PaymentTokenName } from '../../../config';
import { V2VaultType, VaultType } from '../../../config/constants/addresses';
import { RateLimiter } from '../../../typechain-types';

const VAULT_FUNCTION_SIGNATURES = {
  // Deposit vault functions
  depositInstant: 'depositInstant(address,uint256,uint256,bytes32)',
  depositInstantWithCustomRecipient:
    'depositInstant(address,uint256,uint256,bytes32,address)',
  depositRequest: 'depositRequest(address,uint256,bytes32)',
  depositRequestWithCustomRecipient:
    'depositRequest(address,uint256,bytes32,address,uint256,uint256,address)',

  // Redemption vault functions
  redeemInstant: 'redeemInstant(address,uint256,uint256)',
  redeemInstantWithCustomRecipient:
    'redeemInstant(address,uint256,uint256,address)',
  redeemRequest: 'redeemRequest(address,uint256)',
  redeemRequestWithCustomRecipient:
    'redeemRequest(address,uint256,address,uint256,uint256,address)',
} as const;

/**
 * Pausable vault functions. `redeemFiatRequest` exists only on v1 vaults and
 * is kept for config compatibility; it is skipped for v2 vaults
 */
export type VaultFunctionName =
  | keyof typeof VAULT_FUNCTION_SIGNATURES
  | 'redeemFiatRequest';

/** Pausable v2 vault function selectors */
export const VAULT_FUNCTION_SELECTORS = Object.fromEntries(
  Object.entries(VAULT_FUNCTION_SIGNATURES).map(([name, signature]) => [
    name,
    toFunctionSelector(signature),
  ]),
) as Partial<Record<VaultFunctionName, string>>;

/** Pausable mToken functions: every entry point that moves tokens */
const MTOKEN_FUNCTION_SIGNATURES = {
  transfer: 'transfer(address,uint256)',
  transferFrom: 'transferFrom(address,address,uint256)',
  mint: 'mint(address,uint256)',
  mintGoverned: 'mintGoverned(address,uint256)',
  burn: 'burn(address,uint256)',
  burnGoverned: 'burnGoverned(address,uint256)',
  clawback: 'clawback(uint256,address)',
} as const;

export type MTokenFunctionName = keyof typeof MTOKEN_FUNCTION_SIGNATURES;

/** Pausable mToken function selectors */
export const MTOKEN_FUNCTION_SELECTORS = Object.fromEntries(
  Object.entries(MTOKEN_FUNCTION_SIGNATURES).map(([name, signature]) => [
    name,
    toFunctionSelector(signature),
  ]),
) as Record<MTokenFunctionName, string>;

export type PauseFunctionsConfig = {
  [K in VaultType]?: VaultFunctionName[];
} & {
  /** mToken functions */
  token?: MTokenFunctionName[];
};

// fees in basis points (100 = 1%)
export type SetFeesConfig = {
  [K in VaultType]?: {
    instantFee?: BigNumberish;
    tokenFees?: Partial<Record<PaymentTokenName, BigNumberish>>;
  };
};

export type LayerZeroConfig = {
  delegate: string;
  owner?: string;
  rateLimitConfig?: {
    default?: Omit<RateLimiter.RateLimitConfigStruct, 'dstEid'>;
    overrides?: Partial<
      Record<LzNetwork, Omit<RateLimiter.RateLimitConfigStruct, 'dstEid'>>
    >;
  };
};

export type AxelarItsConfig = {
  operator: string;
  flowLimit?: BigNumberish;
};

export type PostDeployConfig = {
  addPaymentTokens?: AddPaymentTokensConfig;
  grantRoles?: GrantAllTokenRolesConfig;
  revokeRoles?: RevokeTokenRolesConfig;
  setRoundData?: SetRoundDataConfig;
  setRoundDataDv?: SetRoundDataConfig;
  setRoundDataRv?: SetRoundDataConfig;
  /** aggregators of the deployed data feeds, with their expected answers */
  dataFeedAggregators?: DataFeedAggregatorsConfig;
  addFeeWaived?: AddFeeWaivedConfig;
  greenlist?: GreenlistConfig;
  pauseFunctions?: PauseFunctionsConfig;
  /** v2 vaults (or the mToken, `token`) to pause as a whole (all functions) */
  pauseContracts?: (V2VaultType | 'token')[];
  setFees?: SetFeesConfig;
  layerZero?: LayerZeroConfig;
  axelarIts?: AxelarItsConfig;
  setAaveConfig?: SetAaveConfigConfig;
  setMorphoConfig?: SetMorphoConfigConfig;
  setUsycConfig?: SetUsycConfigConfig;
  setUsdyConfig?: {
    depositsEnabled?: boolean;
    autoInvestFallbackEnabled?: boolean;
  };
  // v2 only
  instantLimits?: InstantLimitsConfig;
  mintRateLimits?: MintRateLimitsConfig;
  tokenConfig?: TokenConfig;
  freeFromMinAmount?: FreeFromMinAmountConfig;
  preferLoanLiquidity?: PreferLoanLiquidityConfig;
  setMTokenConfig?: SetMTokenVaultConfig;
  setUstbConfig?: SetUstbVaultConfig;
};

export type DeploymentConfig = {
  genericConfigs: {
    mToken?: {
      // TODO: add support
      maxSupplyCap?: BigNumberish;
    };
    customAggregator?: DeployCustomAggregatorConfig;
    customAggregatorDv?: DeployCustomAggregatorConfig;
    customAggregatorRv?: DeployCustomAggregatorConfig;
    customAggregatorAdjusted?: DeployCustomAggregatorAdjustedConfig;
    customAggregatorAdjustedDv?: DeployCustomAggregatorAdjustedConfig;
    customAggregatorAdjustedRv?: DeployCustomAggregatorAdjustedConfig;
    dataFeed?: DeployDataFeedConfig;
    /**
     * Overrides `dataFeed`'s minAnswer/maxAnswer for the DV-side data feed.
     * Falls back to `dataFeed` when unset.
     */
    dataFeedDv?: DeployDataFeedConfig;
    /**
     * Overrides `dataFeed`'s minAnswer/maxAnswer for the RV-side data feed.
     * Falls back to `dataFeed` when unset.
     */
    dataFeedRv?: DeployDataFeedConfig;
  };
  networkConfigs: Record<
    number,
    {
      dv?: DeployDvRegularConfig;
      dvUstb?: DeployDvUstbConfig;
      dvAave?: DeployDvAaveConfig;
      dvMorpho?: DeployDvMorphoConfig;
      dvMToken?: DeployDvMTokenConfig;
      dvUsyc?: DeployDvUsycConfig;
      dvUsdy?: DeployDvUsdyConfig;
      rv?: DeployRvRegularConfig;
      rvSwapper?: DeployRvSwapperConfig;
      rvAave?: DeployRvAaveConfig;
      rvMorpho?: DeployRvMorphoConfig;
      rvMToken?: DeployRvMTokenConfig;
      rvUstb?: DeployRvUstbConfig;
      rvUsyc?: DeployRvUsycConfig;
      rvUsdy?: DeployRvUsdyConfig;
      token?: DeployTokenConfig;
      postDeploy?: PostDeployConfig;
    }
  >;
};

export type PaymentTokenDeploymentConfig = {
  networkConfigs: Record<
    number,
    Partial<
      Record<
        PaymentTokenName,
        {
          dataFeed?: DeployDataFeedConfig;
          customAggregator?: DeployCustomAggregatorConfig;
          postDeploy?: {
            setRoundData?: SetRoundDataConfig;
            layerZero?: { sharedDecimals: number } & Omit<
              LayerZeroConfig,
              'rateLimitConfig'
            >;
            axelar?: Omit<AxelarItsConfig, 'operator'>;
          };
        }
      >
    >
  >;
};

/** Default mToken clawback receiver, shared by all mTokens on all networks */
export const DEFAULT_CLAWBACK_RECEIVER =
  '0xD0cc216d848dbFC1b083031A7486d0CAdaf4EcDa' as const;

export { NO_DELAY, NULL_DELAY, PAUSE_DELAY } from './delays';

export type NetworkDeploymentConfig = Record<
  number,
  {
    grantDefaultAdminRole?: GrantDefaultAdminRoleToAcAdminConfig;
    timelock?: DeployTimelockConfig;
    accessControl?: {
      /** default role timelock delay in seconds. 0 for no delay */
      defaultDelay: number;
      /**
       * role (name or bytes32 hash) → own timelock delay in seconds, or
       * NO_DELAY. NULL_DELAY falls back to `defaultDelay`
       */
      roleDelays?: Record<string, number>;
    };
    pauseManager?: {
      /**
       * in seconds, or NO_DELAY.
       * pause delay is not configurable and is always PAUSE_DELAY
       */
      unpauseDelay: number;
    };
    timelockManager?: {
      securityCouncil: `0x${string}`[];
      maxPendingOperationsPerProposer: number;
    };
    /**
     * network roles (names or bytes32 hashes) on top of the default ones
     * (see `grantV2NetworkRoles`). Only granted, never revoked
     */
    extraRoles?: { address: `0x${string}`; roles: string[] }[];
    /** function-level roles on network contracts on top of the default ones */
    functionRoles?: FunctionRolesConfig;
    safes?: {
      /**
       * main Safe of the network, the security council manager (see
       * `grantV2NetworkRoles`)
       */
      rootSafe: `0x${string}`;
      /**
       * nested Safe of the network, a timelock challenger (see
       * `grantV2NetworkRoles`)
       */
      nestedSafe: `0x${string}`;
      /**
       * guardian Safe of the network, a canceller of the proxy admin
       * timelock (see `grantTimelockCancellerRole`)
       */
      guardianSafe: `0x${string}`;
      /** Safe owner changes, applied in one Safe tx per Safe */
      configs?: {
        safe: `0x${string}`;
        /** applied in order */
        swapOwners?: { old: `0x${string}`; new: `0x${string}` }[];
        threshold?: number;
        /** accounts to revoke DEFAULT_ADMIN_ROLE from, timelocked if the role is */
        revokeDefaultAdmin?: `0x${string}`[];
      }[];
    };
  }
>;

export type DeployFunction = (
  hre: HardhatRuntimeEnvironment,
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  ...params: any[]
) => Promise<void>;
