import { HardhatRuntimeEnvironment } from 'hardhat/types';

import { MTokenName } from '../../../config';
import {
  getCurrentAddresses,
  sanctionListContracts,
} from '../../../config/constants/addresses';
import { getChainOrThrow } from '../../../helpers/utils';
import {
  assertSanctionsOracleIsHealthy,
  formatVaultEntry,
  getVaultEntries,
  readVaultSanctionsLists,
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

  const vaults = await readVaultSanctionsLists(
    hre,
    getVaultEntries(getCurrentAddresses(hre) ?? {}, mToken),
    sanctionsList,
  );

  if (!vaults.length) {
    throw new Error(`No vaults found on ${networkName}`);
  }

  vaults
    .filter((v) => v.state === 'disabled')
    .forEach((v) =>
      console.log(
        `Skipping ${formatVaultEntry(v)}, it does not check sanctions`,
      ),
    );

  const toMigrate = vaults.filter((v) => v.state === 'outdated');
  console.log(
    `${networkName}: migrating ${toMigrate.length} of ${vaults.length} vaults to ${sanctionsList}`,
  );

  for (const [i, vault] of toMigrate.entries()) {
    const contract = await hre.ethers.getContractAt(
      'ManageableVault',
      vault.address,
    );
    const tx = await contract.populateTransaction.setSanctionsList(
      sanctionsList,
    );

    await sendAndWaitForCustomTxSign(hre, tx, {
      mToken: vault.mToken,
      comment: `Set sanctionsList=${sanctionsList} in ${formatVaultEntry(
        vault,
      )}`,
      action: 'update-vault',
      // the default id is the same for the whole run, so make sure that
      // transactions of different vaults are never treated as duplicates
      idempotenceId: `sanctions-list:${hre.contextId}:${vault.address}`,
    });

    console.log(
      `[${i + 1}/${toMigrate.length}] Requested ${formatVaultEntry(vault)}: ${
        vault.current
      } -> ${sanctionsList}`,
    );
  }
};

export default func;
