import { HardhatRuntimeEnvironment } from 'hardhat/types';

import { MTokenName } from '../../../config';
import { revokeProductRoles } from '../common/roles';
import { DeployFunction } from '../common/types';

// revokes `postDeploy.revokeRoles` of `--mtoken`
const func: DeployFunction = async (
  hre: HardhatRuntimeEnvironment,
  mToken: MTokenName,
) => {
  await revokeProductRoles(hre, mToken);
};

export default func;
