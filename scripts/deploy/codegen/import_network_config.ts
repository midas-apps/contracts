import { HardhatRuntimeEnvironment } from 'hardhat/types';

import { importNetworkConfig } from './config-import/network';

import { DeployFunction } from '../common/types';

const func: DeployFunction = async (hre: HardhatRuntimeEnvironment) => {
  await importNetworkConfig(hre);
};

export default func;
