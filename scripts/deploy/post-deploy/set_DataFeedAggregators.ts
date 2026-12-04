import { HardhatRuntimeEnvironment } from 'hardhat/types';

import { MTokenName } from '../../../config';
import { switchDataFeedAggregators } from '../common/data-feed';
import { DeployFunction } from '../common/types';

// switches the data feeds of `--mtoken` to `postDeploy.dataFeedAggregators`
const func: DeployFunction = async (
  hre: HardhatRuntimeEnvironment,
  mToken: MTokenName,
) => {
  await switchDataFeedAggregators(hre, mToken);
};

export default func;
