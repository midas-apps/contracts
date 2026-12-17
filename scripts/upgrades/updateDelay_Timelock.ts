import { HardhatRuntimeEnvironment } from 'hardhat/types';

import { getActionOrThrow, upgradeActions } from '../../helpers/utils';
import {
  executeTimeLockUpdateDelayTx,
  proposeTimeLockUpdateDelayTx,
} from '../deploy/common/timelock';
import { DeployFunction } from '../deploy/common/types';

/**
 * Updates the timelock min delay to `timelock.minDelay` of the network config
 */
const func: DeployFunction = async (hre: HardhatRuntimeEnvironment) => {
  const action = getActionOrThrow(
    hre,
    upgradeActions,
  ) as (typeof upgradeActions)[number];

  const fn = {
    propose: proposeTimeLockUpdateDelayTx,
    execute: executeTimeLockUpdateDelayTx,
  }[action];

  await fn(hre);
};

export default func;

// yarn hardhat timelock:delay:update --network <NETWORK> --action <propose|execute>
// yarn hardhat runscript scripts/upgrades/updateDelay_Timelock.ts --network <NETWORK> --action <propose|execute>
