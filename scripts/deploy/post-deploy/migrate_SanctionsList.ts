import { HardhatRuntimeEnvironment } from 'hardhat/types';

import { MTokenName } from '../../../config';
import { sanctionListContracts } from '../../../config/constants/addresses';
import { getChainOrThrow } from '../../../helpers/utils';
import {
  assertSanctionsOracleIsHealthy,
  formatVaultEntry,
  readVaultsByState,
} from '../common/sanctions-list';
import { DeployFunction } from '../common/types';
import { sendAndWaitForCustomTxSign } from '../common/utils';

/**
 * Moves the vaults that already use some sanctions list to the configured one.
 * If mToken is not provided, processes all the vaults of the network.
 *
 * Vaults without a sanctions list are only reported, as enabling the check for them
 * is a separate decision, use `deploy:post:set:sanctionsList` for that.
 */
const func: DeployFunction = async (
  hre: HardhatRuntimeEnvironment,
  mToken?: MTokenName,
) => {
  const { chainId, networkName } = getChainOrThrow(hre);

  const sanctionsList = sanctionListContracts[chainId];
  if (!sanctionsList) {
    throw new Error(
      `No sanctionsList configured for ${networkName} (${chainId})`,
    );
  }

  await assertSanctionsOracleIsHealthy(hre, sanctionsList);

  const { total, disabled, outdated } = await readVaultsByState(
    hre,
    sanctionsList,
    mToken,
  );

  for (const vault of disabled) {
    console.log(
      `Skipping ${formatVaultEntry(vault)}, it does not check sanctions`,
    );
  }

  console.log(
    `${networkName}: migrating ${outdated.length} of ${total} vaults to ${sanctionsList}`,
  );

  for (const [i, vault] of outdated.entries()) {
    const name = formatVaultEntry(vault);
    const contract = await hre.ethers.getContractAt(
      'ManageableVault',
      vault.address,
    );
    const tx = await contract.populateTransaction.setSanctionsList(
      sanctionsList,
    );

    await sendAndWaitForCustomTxSign(hre, tx, {
      mToken: vault.mToken,
      comment: `Set sanctionsList=${sanctionsList} in ${name}`,
      action: 'update-vault',
      // the default id is the same for the whole run, so make sure that
      // transactions of different vaults are never treated as duplicates
      idempotenceId: `sanctions-list:${hre.contextId}:${vault.address}`,
    });

    console.log(
      `[${i + 1}/${outdated.length}] Requested ${name}: ${
        vault.current
      } -> ${sanctionsList}`,
    );
  }
};

export default func;
