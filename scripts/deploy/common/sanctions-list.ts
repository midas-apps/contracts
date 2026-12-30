import { constants, providers } from 'ethers';
import { HardhatRuntimeEnvironment } from 'hardhat/types';

import { chainIds, MTokenName } from '../../../config';
import {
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
    : Object.keys(addresses).filter((key): key is MTokenName =>
        isMTokenName(key),
      );

  return mTokens.flatMap((name) => {
    const tokenAddresses = addresses[name];
    if (!tokenAddresses) return [];

    const sources = [
      { profile: undefined, vaults: tokenAddresses },
      ...Object.entries(tokenAddresses.addressProfiles ?? {}).map(
        ([profile, vaults]) => ({ profile, vaults }),
      ),
    ];

    return sources.flatMap(({ profile, vaults }) =>
      vaultTypes.flatMap((type) => {
        const address = vaults?.[type];
        return address ? [{ mToken: name, profile, type, address }] : [];
      }),
    );
  });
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
  const profile = getDeploymentProfileForToken(
    mToken,
    deploymentConfigName,
  )?.addressProfileKey;

  return getVaultEntries(addresses, mToken).filter(
    (v) => v.profile === profile,
  );
};

export const getVaultSanctionsListState = (
  current: string,
  expected?: string,
): VaultSanctionsListState => {
  if (current === constants.AddressZero) return 'disabled';
  return current.toLowerCase() === expected?.toLowerCase()
    ? 'expected'
    : 'outdated';
};

const READ_BATCH_SIZE = 10;

/**
 * Reads the current sanctions list of each vault. Throws if any of the reads fails,
 * so the caller never acts on a partial picture
 */
export const readVaultSanctionsLists = async (
  hre: HardhatRuntimeEnvironment,
  entries: VaultEntry[],
  expected?: string,
) => {
  const result: (VaultEntry & {
    current: string;
    state: VaultSanctionsListState;
  })[] = [];

  for (let i = 0; i < entries.length; i += READ_BATCH_SIZE) {
    const batch = entries.slice(i, i + READ_BATCH_SIZE);
    result.push(
      ...(await Promise.all(
        batch.map(async (entry) => {
          const vault = await hre.ethers.getContractAt(
            'ManageableVault',
            entry.address,
          );
          const current: string = await vault.sanctionsList();
          return {
            ...entry,
            current,
            state: getVaultSanctionsListState(current, expected),
          };
        }),
      )),
    );
  }

  return result;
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
  const provider: providers.Provider = hre.ethers.provider;

  if ((await provider.getCode(oracleAddress)) === '0x') {
    throw new Error(`Sanctions oracle ${oracleAddress} is not deployed`);
  }

  const oracle = new hre.ethers.Contract(
    oracleAddress,
    sanctionsOracleAbi,
    provider,
  );

  if (!(await oracle.isSanctioned(KNOWN_SANCTIONED_ADDRESS))) {
    throw new Error(
      `Sanctions oracle ${oracleAddress} doesn't flag ${KNOWN_SANCTIONED_ADDRESS}`,
    );
  }

  if (await oracle.isSanctioned(KNOWN_NOT_SANCTIONED_ADDRESS)) {
    throw new Error(
      `Sanctions oracle ${oracleAddress} flags ${KNOWN_NOT_SANCTIONED_ADDRESS}`,
    );
  }

  // only RedStone, which is used on mainnet, exposes its last update time
  if (
    oracleAddress.toLowerCase() !==
    sanctionListContracts[chainIds.main]?.toLowerCase()
  ) {
    console.log(
      `Sanctions oracle ${oracleAddress} responds correctly, but doesn't expose its last update time, so its data can be outdated`,
    );
    return;
  }

  const lastUpdate = (await oracle.getLastUpdateBlockTimestamp()).toNumber();
  const { timestamp } = await provider.getBlock('latest');
  assertSanctionsOracleIsFresh(lastUpdate, timestamp);

  console.log(
    `Sanctions oracle ${oracleAddress} responds correctly, last update: ${new Date(
      lastUpdate * 1000,
    ).toISOString()}`,
  );
};
