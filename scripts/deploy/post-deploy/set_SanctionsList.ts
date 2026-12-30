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
  getDeploymentVaultEntries,
} from '../common/sanctions-list';
import { DeployFunction } from '../common/types';
import { sendAndWaitForCustomTxSign, getContractAt } from '../common/utils';

const func: DeployFunction = async (
  hre: HardhatRuntimeEnvironment,
  mToken: MTokenName,
) => {
  const { chainId, networkName } = getChainOrThrow(hre);

  const sanctionsList = sanctionListContracts[chainId];
  if (!sanctionsList) {
    console.log(`No sanctionsList configured for ${networkName} (${chainId})`);
    return;
  }

  const addresses = getCurrentAddresses(hre);
  if (!addresses?.[mToken]) {
    console.log(`No addresses found for ${mToken} on ${networkName}`);
    return;
  }

  const vaults = getDeploymentVaultEntries(
    addresses,
    mToken,
    hre.deploymentConfig,
  );
  if (!vaults.length) {
    throw new Error(
      `No vaults found for ${mToken} deployment config "${
        hre.deploymentConfig ?? 'default'
      }" on ${networkName}`,
    );
  }

  await assertSanctionsOracleIsHealthy(hre, sanctionsList);

  for (const entry of vaults) {
    const name = formatVaultEntry(entry);
    const vault = await getContractAt(hre, 'ManageableVault', entry.address);

    const current = await vault.sanctionsList();
    if (current?.toLowerCase() === sanctionsList.toLowerCase()) {
      console.log(`sanctionsList for ${name} already set to ${sanctionsList}`);
      continue;
    }

    const tx = await vault.populateTransaction.setSanctionsList(sanctionsList);
    const txRes = await sendAndWaitForCustomTxSign(hre, tx, {
      mToken,
      comment: `Set sanctionsList=${sanctionsList} in ${name}`,
      action: 'update-vault',
    });

    console.log(`Set sanctionsList for ${name} -> ${sanctionsList}`, txRes);
  }
};

export default func;
