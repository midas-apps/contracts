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

  const { total, expected, disabled, outdated } = await readVaultsByState(
    hre,
    sanctionsList,
    mToken,
  );

  console.log(
    `${networkName}: ${total} vaults, ${expected.length} use the configured list, ${outdated.length} use a different list, ${disabled.length} do not check sanctions`,
  );

  for (const vault of disabled) {
    console.log(`Sanctions are not checked: ${formatVaultEntry(vault)}`);
  }

  for (const vault of outdated) {
    console.log(
      `Different list: ${formatVaultEntry(vault)} -> ${vault.current}`,
    );
  }

  if (outdated.length) {
    throw new Error(
      `${outdated.length} vaults on ${networkName} do not use the configured sanctions list`,
    );
  }
};

export default func;
