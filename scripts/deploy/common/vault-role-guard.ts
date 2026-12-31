import { constants, Contract } from 'ethers';
import { HardhatRuntimeEnvironment } from 'hardhat/types';

import { MTokenName } from '../../../config';
import {
  getCurrentAddresses,
  TokenAddresses,
} from '../../../config/constants/addresses';
import { validateRolesOnChain } from '../../upgrades/common/onchain-read';

/**
 * Guard for a new v2 vault of a product that already has v1 vaults: the v2
 * vault must be managed by the same admin role as the v1 vaults of the same
 * kind (`vaultRole()` in v1). Greenlisted role is not compared: v1 vaults use
 * the common role, v2 vaults use the product one
 */
export const assertVaultAdminRoleMatchesV1 = async (
  hre: HardhatRuntimeEnvironment,
  mToken: MTokenName,
  vaultKind: 'depositVault' | 'redemptionVault',
  adminRole: string,
) => {
  const v1Addresses = getCurrentAddresses(hre, 'v1')?.[mToken] ?? {};

  const v1Vaults = Object.entries(v1Addresses).filter(
    (entry): entry is [string, string] =>
      entry[0].startsWith(vaultKind) && typeof entry[1] === 'string',
  );

  const errors = await validateRolesOnChain(
    hre,
    v1Vaults.map(([key, address]) => ({
      label: `v1 ${mToken}.${key} admin role`,
      address,
      // base keys can hold a vault that was upgraded to v2 in place
      getters: ['vaultRole', 'contractAdminRole'],
      expected: adminRole,
      required: false,
    })),
  );

  if (errors.length) {
    throw new Error(
      `${mToken} ${vaultKind} v2 admin role differs from the v1 vaults:\n${errors.join(
        '\n',
      )}`,
    );
  }
};

/**
 * Guard for the USDY vaults: both must belong to `mToken`, and deposits must go
 * to its USDY redemption vault. `plannedReceiver` is checked instead of the
 * stored one before the deposit vault is deployed or its receiver is changed
 */
export const assertUsdyVaults = async (
  hre: HardhatRuntimeEnvironment,
  mToken: MTokenName,
  { token, depositVaultUsdy, redemptionVaultUsdy }: TokenAddresses,
  plannedReceiver?: string,
) => {
  const assertSame = (field: string, current?: string, expected?: string) => {
    if (!current || current.toLowerCase() !== expected?.toLowerCase()) {
      throw new Error(`${mToken} ${field} is ${current}, expected ${expected}`);
    }
  };
  const getVault = (address: string) =>
    new Contract(
      address,
      [
        'function mToken() view returns (address)',
        'function tokensReceiver() view returns (address)',
        'function redemptionVaultPaired() view returns (address)',
      ],
      hre.ethers.provider,
    );

  if (!redemptionVaultUsdy) {
    throw new Error(`${mToken} redemptionVaultUsdy address is not found`);
  }
  const rv = getVault(redemptionVaultUsdy);
  assertSame('redemptionVaultUsdy mToken', await rv.mToken(), token);

  let receiver = plannedReceiver;
  if (depositVaultUsdy) {
    const dv = getVault(depositVaultUsdy);
    assertSame('depositVaultUsdy mToken', await dv.mToken(), token);
    const paired = await dv.redemptionVaultPaired();
    if (paired !== constants.AddressZero) {
      assertSame('redemptionVaultPaired', paired, redemptionVaultUsdy);
    }
    receiver ??= await dv.tokensReceiver();
  }
  if (receiver) {
    assertSame(
      'depositVaultUsdy tokensReceiver',
      receiver,
      redemptionVaultUsdy,
    );
  }
};
