import { constants } from 'ethers';
import { HardhatRuntimeEnvironment } from 'hardhat/types';

import { MTokenName } from '../../../config';
import { getCurrentAddresses } from '../../../config/constants/addresses';
import { vaultTypes } from '../../../helpers/contracts';
import { isMTokenName } from '../../../helpers/utils';
import { getDeploymentProfileForToken } from '../configs/deployment-profiles';

/**
 * Returns vaults, including the ones from `addressProfiles`, that have a sanctions list
 * other than the provided one. Vaults without a sanctions list are ignored.
 * If `--deployment-config` is provided, only its vaults are returned
 */
export const getVaultsWithDifferentSanctionsList = async (
  hre: HardhatRuntimeEnvironment,
  sanctionsList: string,
  mToken?: MTokenName,
) => {
  const addresses = getCurrentAddresses(hre) ?? {};
  const mTokens = mToken
    ? [mToken]
    : Object.keys(addresses).filter(isMTokenName);
  const result: { mToken: MTokenName; name: string; address: string }[] = [];

  for (const mTokenName of mTokens) {
    const tokenAddresses = addresses[mTokenName];
    const sources = {
      [mTokenName]: tokenAddresses,
      ...tokenAddresses?.addressProfiles,
    };

    const selectedSource =
      hre.deploymentConfig &&
      (getDeploymentProfileForToken(mTokenName, hre.deploymentConfig)
        ?.addressProfileKey ??
        mTokenName);

    for (const [source, vaults] of Object.entries(sources)) {
      if (selectedSource && source !== selectedSource) continue;

      for (const type of vaultTypes) {
        const address = vaults?.[type];
        if (!address) continue;

        const vault = await hre.ethers.getContractAt(
          'ManageableVault',
          address,
        );
        const current: string = await vault.sanctionsList();

        if (
          current !== constants.AddressZero &&
          current.toLowerCase() !== sanctionsList.toLowerCase()
        ) {
          result.push({
            mToken: mTokenName,
            name: `${source} ${type}`,
            address,
          });
        }
      }
    }
  }

  return result;
};
