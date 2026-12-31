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

/** Lazarus Group (Ronin bridge exploiter), on the OFAC SDN list since April 2022 */
export const KNOWN_SANCTIONED_ADDRESS =
  '0x098B716B8Aaf21512996dC57EB0615e2383E2f96';
export const KNOWN_NOT_SANCTIONED_ADDRESS =
  '0x000000000000000000000000000000000000dEaD';

/**
 * Checks that the oracle is deployed and tells sanctioned and regular addresses apart.
 * A wrong oracle either blocks all the users of a vault or lets sanctioned ones in,
 * so it must be called before using the address
 */
export const assertSanctionsOracleIsHealthy = async (
  hre: HardhatRuntimeEnvironment,
  oracleAddress: string,
) => {
  const label = `Sanctions oracle ${oracleAddress}`;

  if ((await hre.ethers.provider.getCode(oracleAddress)) === '0x') {
    throw new Error(`${label} is not deployed`);
  }

  const oracle = await hre.ethers.getContractAt(
    'ISanctionsList',
    oracleAddress,
  );

  if (!(await oracle.isSanctioned(KNOWN_SANCTIONED_ADDRESS))) {
    throw new Error(`${label} doesn't flag ${KNOWN_SANCTIONED_ADDRESS}`);
  }

  if (await oracle.isSanctioned(KNOWN_NOT_SANCTIONED_ADDRESS)) {
    throw new Error(`${label} flags ${KNOWN_NOT_SANCTIONED_ADDRESS}`);
  }

  console.log(`${label} responds correctly`);
};
