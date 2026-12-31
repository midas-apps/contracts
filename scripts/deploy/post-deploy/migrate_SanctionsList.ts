import { HardhatRuntimeEnvironment } from 'hardhat/types';

import { MTokenName } from '../../../config';
import { sanctionListContracts } from '../../../config/constants/addresses';
import { getChainOrThrow } from '../../../helpers/utils';
import { getVaultsWithDifferentSanctionsList } from '../common/sanctions-list';
import { DeployFunction } from '../common/types';
import { sendAndWaitForCustomTxSign, getContractAt } from '../common/utils';

/**
 * Moves the vaults that already use some sanctions list to the configured one.
 * If the `--mtoken` param is not provided, migrates the vaults of all mTokens on the network.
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
  console.log(`Migrating ${vaults.length} vaults to ${sanctionsList}`);

  for (const { mToken, name, address } of vaults) {
    const vault = await getContractAt(hre, 'ManageableVault', address);
    const tx = await vault.populateTransaction.setSanctionsList(sanctionsList);
    const txRes = await sendAndWaitForCustomTxSign(hre, tx, {
      mToken,
      comment: `Set sanctionsList=${sanctionsList} in ${name}`,
      action: 'update-vault',
      // the default id is the same for the whole run
      idempotenceId: `sanctions-list:${hre.contextId}:${address}`,
    });

    console.log(`Set sanctionsList for ${name} -> ${sanctionsList}`, txRes);
  }
};

export default func;
