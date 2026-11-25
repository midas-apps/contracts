import { HardhatRuntimeEnvironment } from 'hardhat/types';

import { deployFullRedemptionVault } from './common/frv';
import { DeployFunction } from './common/types';

import { MTokenName } from '../../config';

const func: DeployFunction = async (
  hre: HardhatRuntimeEnvironment,
  mToken: MTokenName,
) => {
  await deployFullRedemptionVault(hre, mToken);
};

export default func;
