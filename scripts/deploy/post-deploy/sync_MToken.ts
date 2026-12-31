import { HardhatRuntimeEnvironment } from 'hardhat/types';

import pauseContracts from './pause_Contracts';
import pauseFunctions from './pause_Functions';
import setGreenlist from './set_Greenlist';
import setGreenlistOperator from './set_GreenlistOperator';

import { MTokenName } from '../../../config';
import { getRolesForToken } from '../../../helpers/roles';
import {
  addPaymentTokens,
  setAaveConfig,
  setFeeWaivedAccounts,
  setMorphoConfig,
  setUsycConfig,
  setUsycPairedVaults,
} from '../common/common-vault';
import {
  switchDataFeedAggregators,
  updateExpectedAnswersMToken,
  updateFeedSettingsMToken,
} from '../common/data-feed';
import { grantAllProductRoles, revokeProductRoles } from '../common/roles';
import { runSync } from '../common/sync';
import {
  DeployFunction,
  DeploymentConfig,
  PostDeployConfig,
} from '../common/types';
import {
  setFreeFromMinAmount,
  setInstantLimits,
  setMintRateLimits,
  setMTokenVaultConfig,
  setPreferLoanLiquidity,
  setTokenConfig,
  setUstbVaultConfig,
  setUsdyConfig,
  setVaultSettings,
} from '../common/v2-post-deploy';
import { getDeploymentConfigForToken } from '../configs';

type ProductConfig = {
  generic: DeploymentConfig['genericConfigs'];
  network: DeploymentConfig['networkConfigs'][number];
};

type MTokenSyncStep = {
  name: string;
  /** the step is skipped when it returns false. Default: always runs */
  isConfigured?: (config: ProductConfig, mToken: MTokenName) => boolean;
  /** an existing post-deploy step: reads on-chain state, sends the diff */
  run: (hre: HardhatRuntimeEnvironment, mToken: MTokenName) => Promise<unknown>;
};

/** step of a `postDeploy` config section */
const postDeployStep = (
  key: keyof PostDeployConfig,
  run: MTokenSyncStep['run'],
): MTokenSyncStep => ({
  name: key,
  isConfigured: ({ network }) => network.postDeploy?.[key] !== undefined,
  run,
});

/**
 * Steps in the order they are sent. Pauses go last.
 * Not synced: `setRoundData` (pushes a price), sanctions list script (not
 * config driven, see `enableSanctionsList` in vault settings), LayerZero and
 * Axelar
 */
const syncSteps: MTokenSyncStep[] = [
  postDeployStep('grantRoles', grantAllProductRoles),
  postDeployStep('revokeRoles', revokeProductRoles),
  // after grantRoles: its grants are planned against the current role admins
  {
    name: 'greenlistOperator',
    isConfigured: (_, mToken) => !!getRolesForToken(mToken).greenlistedOperator,
    run: setGreenlistOperator,
  },
  { name: 'vaultSettings', run: setVaultSettings },
  {
    name: 'usycPairedVaults',
    isConfigured: ({ network }) => !!network.dvUsyc && !!network.rvUsyc,
    run: setUsycPairedVaults,
  },
  postDeployStep('addPaymentTokens', addPaymentTokens),
  postDeployStep('addFeeWaived', setFeeWaivedAccounts),
  postDeployStep('greenlist', setGreenlist),
  postDeployStep('instantLimits', setInstantLimits),
  postDeployStep('mintRateLimits', setMintRateLimits),
  postDeployStep('tokenConfig', setTokenConfig),
  postDeployStep('freeFromMinAmount', setFreeFromMinAmount),
  postDeployStep('preferLoanLiquidity', setPreferLoanLiquidity),
  postDeployStep('setMTokenConfig', setMTokenVaultConfig),
  postDeployStep('setUstbConfig', setUstbVaultConfig),
  postDeployStep('setAaveConfig', setAaveConfig),
  postDeployStep('setMorphoConfig', setMorphoConfig),
  postDeployStep('setUsycConfig', setUsycConfig),
  postDeployStep('setUsdyConfig', setUsdyConfig),
  { name: 'feedSettings', run: updateFeedSettingsMToken },
  postDeployStep('dataFeedAggregators', switchDataFeedAggregators),
  {
    name: 'expectedAnswers',
    isConfigured: ({ generic }) =>
      [generic.dataFeed, generic.dataFeedDv, generic.dataFeedRv].some(
        (c) => c?.minAnswer !== undefined && c?.maxAnswer !== undefined,
      ),
    run: updateExpectedAnswersMToken,
  },
  postDeployStep('pauseFunctions', pauseFunctions),
  postDeployStep('pauseContracts', pauseContracts),
];

/** Syncs the mToken config of the network with on-chain state, see `runSync` */
const func: DeployFunction = async (
  hre: HardhatRuntimeEnvironment,
  mToken: MTokenName,
  dryRun?: boolean,
) => {
  const config = getDeploymentConfigForToken(mToken, hre.deploymentConfig);
  const network = config?.networkConfigs?.[hre.network.config.chainId!];

  if (!config || !network) {
    throw new Error(`${mToken} config is not found for ${hre.network.name}`);
  }

  const productConfig = { generic: config.genericConfigs, network };

  await runSync(
    hre,
    mToken,
    syncSteps.map((step) => ({
      name: step.name,
      isConfigured: step.isConfigured?.(productConfig, mToken) ?? true,
      run: () => step.run(hre, mToken),
    })),
    dryRun,
  );
};

export default func;
