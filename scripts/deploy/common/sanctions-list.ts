import { constants } from 'ethers';
import { HardhatRuntimeEnvironment } from 'hardhat/types';

import { chainIds, MTokenName } from '../../../config';
import {
  AddressProfileTokenAddresses,
  getCurrentAddresses,
  MidasAddresses,
  sanctionListContracts,
  VaultType,
} from '../../../config/constants/addresses';
import { isMTokenName } from '../../../helpers/utils';
import { getDeploymentProfileForToken } from '../configs/deployment-profiles';

/**
 * `Record` instead of an array so that adding a new `VaultType` without listing
 * it here is a compile error, otherwise the new vaults would be silently skipped
 */
const vaultTypesRecord: Record<VaultType, true> = {
  depositVault: true,
  depositVaultUstb: true,
  depositVaultAave: true,
  depositVaultMorpho: true,
  depositVaultMToken: true,
  redemptionVault: true,
  redemptionVaultBuidl: true,
  redemptionVaultSwapper: true,
  redemptionVaultUstb: true,
  redemptionVaultAave: true,
  redemptionVaultMorpho: true,
  redemptionVaultMToken: true,
};

const vaultTypes = Object.keys(vaultTypesRecord) as VaultType[];

export type VaultEntry = {
  mToken: MTokenName;
  /** key in `addressProfiles`, undefined for the default vaults */
  profile?: string;
  type: VaultType;
  address: string;
};

export type VaultSanctionsListState =
  /** vault uses the expected sanctions list */
  | 'expected'
  /** vault has zero address set, so sanctions are not checked at all */
  | 'disabled'
  /** vault uses some other sanctions list */
  | 'outdated';

type VaultWithSanctionsList = VaultEntry & {
  current: string;
  state: VaultSanctionsListState;
};

const isSameAddress = (a: string, b?: string) =>
  a.toLowerCase() === b?.toLowerCase();

export const formatVaultEntry = ({ mToken, profile, type }: VaultEntry) =>
  `${mToken}${profile ? `[${profile}]` : ''} ${type}`;

const toVaultEntries = (
  mToken: MTokenName,
  vaults?: AddressProfileTokenAddresses,
  profile?: string,
): VaultEntry[] =>
  vaultTypes.flatMap((type) => {
    const address = vaults?.[type];
    return address ? [{ mToken, profile, type, address }] : [];
  });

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
    entries.push(...toVaultEntries(mTokenName, tokenAddresses));

    const profiles = tokenAddresses?.addressProfiles ?? {};
    for (const [profile, vaults] of Object.entries(profiles)) {
      entries.push(...toVaultEntries(mTokenName, vaults, profile));
    }
  }

  return entries;
};

/**
 * Returns only the vaults of the selected deployment config: the ones from its
 * address profile or, if it's not provided, the default ones
 */
export const getDeploymentVaultEntries = (
  addresses: MidasAddresses,
  mToken: MTokenName,
  deploymentConfigName?: string,
): VaultEntry[] => {
  const config = getDeploymentProfileForToken(mToken, deploymentConfigName);
  const profile = config?.addressProfileKey;

  return getVaultEntries(addresses, mToken).filter(
    (vault) => vault.profile === profile,
  );
};

export const getVaultSanctionsListState = (
  current: string,
  expected?: string,
): VaultSanctionsListState => {
  if (current === constants.AddressZero) return 'disabled';
  return isSameAddress(current, expected) ? 'expected' : 'outdated';
};

/**
 * Reads the current sanctions list of each vault. Throws if any of the reads fails,
 * so the caller never acts on a partial picture
 */
export const readVaultSanctionsLists = async (
  hre: HardhatRuntimeEnvironment,
  entries: VaultEntry[],
  expected?: string,
) => {
  const result: VaultWithSanctionsList[] = [];

  for (const entry of entries) {
    const vault = await hre.ethers.getContractAt(
      'ManageableVault',
      entry.address,
    );
    const current: string = await vault.sanctionsList();
    const state = getVaultSanctionsListState(current, expected);
    result.push({ ...entry, current, state });
  }

  return result;
};

/**
 * Reads the vaults of the current network and groups them by the state of their
 * sanctions list. Throws if there are no vaults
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

  const vaults = await readVaultSanctionsLists(hre, entries, sanctionsList);

  return {
    total: vaults.length,
    expected: vaults.filter((vault) => vault.state === 'expected'),
    disabled: vaults.filter((vault) => vault.state === 'disabled'),
    outdated: vaults.filter((vault) => vault.state === 'outdated'),
  };
};

/** Lazarus Group (Ronin bridge exploiter), on the OFAC SDN list since April 2022 */
export const KNOWN_SANCTIONED_ADDRESS =
  '0x098B716B8Aaf21512996dC57EB0615e2383E2f96';
export const KNOWN_NOT_SANCTIONED_ADDRESS =
  '0x000000000000000000000000000000000000dEaD';

/** RedStone updates the list weekly, so a month without updates means it is stuck */
export const REDSTONE_MAX_AGE_SECONDS = 30 * 24 * 60 * 60;

/** Both params are unix timestamps in seconds */
export const assertSanctionsOracleIsFresh = (
  lastUpdate: number,
  now: number,
) => {
  if (lastUpdate > now) {
    throw new Error(
      `Sanctions oracle last update ${lastUpdate} is in the future, now: ${now}`,
    );
  }

  if (now - lastUpdate > REDSTONE_MAX_AGE_SECONDS) {
    throw new Error(
      `Sanctions oracle is stale, last update: ${lastUpdate}, now: ${now}`,
    );
  }
};

const sanctionsOracleAbi = [
  'function isSanctioned(address addr) view returns (bool)',
  'function getLastUpdateBlockTimestamp() view returns (uint256)',
];

/**
 * Checks that the oracle is deployed, tells sanctioned and regular addresses apart and,
 * for RedStone, that its data is fresh. A wrong oracle either blocks all the users
 * of a vault or lets sanctioned ones in, so it must be called before using the address
 */
export const assertSanctionsOracleIsHealthy = async (
  hre: HardhatRuntimeEnvironment,
  oracleAddress: string,
) => {
  const { provider } = hre.ethers;
  const label = `Sanctions oracle ${oracleAddress}`;

  if ((await provider.getCode(oracleAddress)) === '0x') {
    throw new Error(`${label} is not deployed`);
  }

  const oracle = new hre.ethers.Contract(
    oracleAddress,
    sanctionsOracleAbi,
    provider,
  );

  if (!(await oracle.isSanctioned(KNOWN_SANCTIONED_ADDRESS))) {
    throw new Error(`${label} doesn't flag ${KNOWN_SANCTIONED_ADDRESS}`);
  }

  if (await oracle.isSanctioned(KNOWN_NOT_SANCTIONED_ADDRESS)) {
    throw new Error(`${label} flags ${KNOWN_NOT_SANCTIONED_ADDRESS}`);
  }

  // only RedStone, which is used on mainnet, exposes its last update time
  if (!isSameAddress(oracleAddress, sanctionListContracts[chainIds.main])) {
    console.log(
      `${label} responds correctly, but doesn't expose its last update time, so its data can be outdated`,
    );
    return;
  }

  const lastUpdate = (await oracle.getLastUpdateBlockTimestamp()).toNumber();
  const { timestamp } = await provider.getBlock('latest');
  assertSanctionsOracleIsFresh(lastUpdate, timestamp);

  const lastUpdateDate = new Date(lastUpdate * 1000).toISOString();
  console.log(`${label} responds correctly, last update: ${lastUpdateDate}`);
};
