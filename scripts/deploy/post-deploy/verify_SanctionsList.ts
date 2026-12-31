import { HardhatRuntimeEnvironment } from 'hardhat/types';

import { MTokenName } from '../../../config';
import { sanctionListContracts } from '../../../config/constants/addresses';
import { getChainOrThrow } from '../../../helpers/utils';
import { getVaultsWithDifferentSanctionsList } from '../common/sanctions-list';
import { DeployFunction } from '../common/types';

/**
 * Read-only. Throws if any of the vaults uses a sanctions list other than the configured one
 */
const func: DeployFunction = async (
  hre: HardhatRuntimeEnvironment,
  mToken?: MTokenName,
) => {
  const { chainId, networkName } = getChainOrThrow(hre);

  const sanctionsList = sanctionListContracts[chainId];
  if (!sanctionsList) {
    console.log(`No sanctionsList configured for ${networkName} (${chainId})`);
    return;
  }

  const vaults = await getVaultsWithDifferentSanctionsList(
    hre,
    sanctionsList,
    mToken,
  );
  if (vaults.length) {
    throw new Error(
      `${vaults.length} vaults do not use ${sanctionsList}:\n${vaults
        .map(({ name }) => name)
        .join('\n')}`,
    );
  }

  console.log(`All vaults with a sanctions list use ${sanctionsList}`);
};

export default func;
