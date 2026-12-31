import { constants } from 'ethers';
import { HardhatRuntimeEnvironment } from 'hardhat/types';

import { MTokenName } from '../../../config';
import {
  AddressProfileTokenAddresses,
  getCurrentAddresses,
  MidasAddresses,
  VaultType,
} from '../../../config/constants/addresses';
import { vaultTypes } from '../../../helpers/contracts';
import { isMTokenName } from '../../../helpers/utils';

type VaultEntry = {
  mToken: MTokenName;
  /** key in `addressProfiles`, undefined for the default vaults */
  profile?: string;
  type: VaultType;
  address: string;
};

/** `current` is the sanctions list that the vault uses now */
type VaultWithSanctionsList = VaultEntry & { current: string };

export const formatVaultEntry = ({ mToken, profile, type }: VaultEntry) =>
  `${mToken}${profile ? `[${profile}]` : ''} ${type}`;

/**
 * Returns all the vaults of the network, including the ones from address profiles
 * @param mToken if provided, only vaults of this mToken are returned
 */
export const getVaultEntries = (
  addresses: MidasAddresses,
  mToken?: MTokenName,
): VaultEntry[] => {
  const mTokens = mToken
    ? [mToken]
    : Object.keys(addresses).filter(isMTokenName);
  const entries: VaultEntry[] = [];

  for (const mTokenName of mTokens) {
    const tokenAddresses = addresses[mTokenName];
    const sources: [string | undefined, AddressProfileTokenAddresses?][] = [
      [undefined, tokenAddresses],
      ...Object.entries(tokenAddresses?.addressProfiles ?? {}),
    ];

    for (const [profile, vaults] of sources) {
      for (const type of vaultTypes) {
        const address = vaults?.[type];
        if (address) {
          entries.push({ mToken: mTokenName, profile, type, address });
        }
      }
    }
  }

  return entries;
};

/**
 * Reads the current sanctions list of the network vaults and groups them by its state.
 * Throws if there are no vaults or if any of the reads fails, so the caller never acts
 * on a partial picture
 * @param mToken if provided, only vaults of this mToken are read
 */
export const readVaultsByState = async (
  hre: HardhatRuntimeEnvironment,
  sanctionsList?: string,
  mToken?: MTokenName,
) => {
  const entries = getVaultEntries(getCurrentAddresses(hre) ?? {}, mToken);
  if (!entries.length) {
    throw new Error(`No vaults found on ${hre.network.name}`);
  }

  /** use the provided sanctions list */
  const expected: VaultWithSanctionsList[] = [];
  /** have zero address set, so sanctions are not checked at all */
  const disabled: VaultWithSanctionsList[] = [];
  /** use some other sanctions list */
  const outdated: VaultWithSanctionsList[] = [];

  for (const entry of entries) {
    const contract = await hre.ethers.getContractAt(
      'ManageableVault',
      entry.address,
    );
    const current: string = await contract.sanctionsList();
    const vault = { ...entry, current };

    if (current === constants.AddressZero) {
      disabled.push(vault);
    } else if (current.toLowerCase() === sanctionsList?.toLowerCase()) {
      expected.push(vault);
    } else {
      outdated.push(vault);
    }
  }

  return { total: entries.length, expected, disabled, outdated };
};
