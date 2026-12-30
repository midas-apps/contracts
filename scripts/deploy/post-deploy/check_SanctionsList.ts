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

/**
 * Read-only. Compares sanctions list of each vault with the configured one.
 * Throws if the oracle is not healthy or if any of the vaults uses a different one.
 */
const func: DeployFunction = async (
  hre: HardhatRuntimeEnvironment,
  mToken?: MTokenName,
) => {
  const { chainId, networkName } = getChainOrThrow(hre);

  const sanctionsList = sanctionListContracts[chainId];
  if (sanctionsList) {
    await assertSanctionsOracleIsHealthy(hre, sanctionsList);
  } else {
    console.log(`No sanctionsList configured for ${networkName} (${chainId})`);
  }

  const vaults = await readVaultSanctionsLists(
    hre,
    getVaultEntries(getCurrentAddresses(hre) ?? {}, mToken),
    sanctionsList,
  );

  if (!vaults.length) {
    throw new Error(`No vaults found on ${networkName}`);
  }

  const expected = vaults.filter((v) => v.state === 'expected');
  const disabled = vaults.filter((v) => v.state === 'disabled');
  const outdated = vaults.filter((v) => v.state === 'outdated');

  console.log(
    `${networkName}: ${vaults.length} vaults, ${expected.length} use the configured list, ${outdated.length} use a different list, ${disabled.length} do not check sanctions`,
  );
  disabled.forEach((v) =>
    console.log(`Sanctions are not checked: ${formatVaultEntry(v)}`),
  );
  outdated.forEach((v) =>
    console.log(`Different list: ${formatVaultEntry(v)} -> ${v.current}`),
  );

  if (outdated.length) {
    throw new Error(
      `${outdated.length} vaults on ${networkName} do not use the configured sanctions list`,
    );
  }
};

export default func;
