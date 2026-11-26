import { HardhatRuntimeEnvironment } from 'hardhat/types';

import { importMTokenConfig } from './config-import/mtoken';

import { DeployFunction } from '../common/types';

const func: DeployFunction = async (hre: HardhatRuntimeEnvironment) => {
  await importMTokenConfig(hre);
};

export default func;
