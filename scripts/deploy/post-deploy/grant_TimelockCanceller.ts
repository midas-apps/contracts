import { HardhatRuntimeEnvironment } from 'hardhat/types';

import { grantTimelockCancellerRole } from '../common/roles';
import { DeployFunction } from '../common/types';

const func: DeployFunction = async (hre: HardhatRuntimeEnvironment) => {
  await grantTimelockCancellerRole(hre);
};

export default func;
