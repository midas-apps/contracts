import { HardhatRuntimeEnvironment } from 'hardhat/types';

import { MTokenName } from '../../../config';
import { setFullRedemptionVaultAllowances } from '../common/frv';
import { DeployFunction } from '../common/types';

const func: DeployFunction = async (
  hre: HardhatRuntimeEnvironment,
  mToken: MTokenName,
) => {
  await setFullRedemptionVaultAllowances(hre, mToken);
};

export default func;
