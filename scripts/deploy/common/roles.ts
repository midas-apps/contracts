import { constants, PopulatedTransaction, Signer, utils } from 'ethers';
import { HardhatRuntimeEnvironment } from 'hardhat/types';

import { NO_DELAY, NULL_DELAY } from './delays';
import type { NetworkDeploymentConfig } from './types';
import {
  getContractAt,
  getDeployer,
  getFallbackSafeForAction,
  getWalletAddressForAction,
  logSkipped,
  sendAndWaitForCustomTxSign,
  toFunctionSelector,
} from './utils';
import {
  roleGrantDepositVaultPriority,
  resolveAllVaultAddresses,
  roleGrantRedemptionVaultPriority,
} from './vault-resolver';
import { assertUsdyVaults } from './vault-role-guard';

import { MTokenName } from '../../../config';
import {
  getCurrentAddresses,
  getRawCurrentAddresses,
  TokenFeedAddresses,
  VaultType,
} from '../../../config/constants/addresses';
import {
  allVaultTypes,
  selectVaultVersion,
  v1VaultTypes,
  v2VaultTypes,
} from '../../../config/constants/vaults';
import { getCommonContractNames } from '../../../helpers/contracts';
import {
  getAllRoles,
  getLegacyRolesForToken,
  getRoleHashOrEmpty,
  getRolesForToken,
} from '../../../helpers/roles';
import { DAY } from '../../../helpers/utils';
import {
  MidasAccessControl,
  MidasTimelockController__factory,
  MidasTimelockManager__factory,
} from '../../../typechain-types';
import {
  getDeploymentProfileForToken,
  getDeploymentTokenAddresses,
  resolveDeploymentAddress,
} from '../configs/deployment-profiles';
import { getDeploymentConfigForToken } from '../configs/index';
import { networkDeploymentConfigs } from '../configs/network-configs';

type Address = `0x${string}`;

export type GrantAllTokenRolesConfig = {
  tokenManagerAddress?: Address;
  vaultsManagerAddress?: Address;
  oracleManagerAddress?: Address;
  // exact product roles for wallets (or product vaults) outside the standard
  // manager set. A delay is a role-level setting, see `getRoleDelaysToSet`
  extraRoles?: {
    address: Address | VaultType;
    roles:
      | (keyof ReturnType<typeof getRolesForToken> | string)[]
      | {
          role: keyof ReturnType<typeof getRolesForToken> | string;
          delay: number;
        }[];
  }[];
  minBalanceExemptAddresses?: (Address | VaultType)[];
  /** function-level roles on product contracts */
  functionRoles?: FunctionRolesConfig;
  // function permissions under the target's contract admin role
  functionPermissions?: {
    address: Address;
    contracts: FunctionPermissionTarget[];
    functions: { signature: string; delay: number }[];
  }[];
};

/** Product roles and function permissions to revoke, held ones only */
export type RevokeTokenRolesConfig = {
  /** product roles (as in `grantRoles.extraRoles`) to revoke */
  roles?: {
    address: Address | VaultType;
    roles: (keyof ReturnType<typeof getRolesForToken> | string)[];
  }[];
  /** function permissions under the target's contract admin role to revoke */
  functionPermissions?: {
    address: Address;
    contracts: FunctionPermissionTarget[];
    /** function signatures or selectors */
    functions: string[];
  }[];
};

type FunctionPermissionTarget = keyof TokenFeedAddresses | VaultType | 'token';

/**
 * Signer action of the wallet that holds the master (contract admin) role of
 * the function permission target
 */
const getFunctionPermissionAction = (reference: FunctionPermissionTarget) => {
  if (reference === 'token') return 'update-token';
  if (allVaultTypes.includes(reference as VaultType)) return 'update-vault';
  return 'update-feed-mtoken';
};

/**
 * master role → target contract → function selector or signature → accounts.
 * Roles are names (`DEFAULT_ADMIN_ROLE` is bytes32(0)) or bytes32 hashes
 */
export type FunctionRoleHolders = Record<
  string,
  Record<Address, Record<string, Address[]>>
>;

/** Function-level roles of the v2 access control. Only granted, never revoked */
export type FunctionRolesConfig = {
  /** accounts that may call the function (`setPermissionRoleMult`) */
  permissions?: FunctionRoleHolders;
  /** accounts that may grant the function permission (`setGrantOperatorRoleMult`) */
  operators?: FunctionRoleHolders;
};

/** Hash of a role name, bytes32 hashes are returned as is */
export const roleHashOf = (role: string) =>
  role.startsWith('0x')
    ? role.toLowerCase()
    : role === 'DEFAULT_ADMIN_ROLE'
    ? constants.HashZero
    : utils.id(role);

/** Selector of a function signature, selectors are returned as is */
export const functionSelectorOf = (fn: string) =>
  /^0x[0-9a-fA-F]{8}$/.test(fn)
    ? fn.toLowerCase()
    : utils.Interface.getSighash(utils.FunctionFragment.from(fn));

export const acAdminAddress = '0xd4195CF4df289a4748C1A7B6dDBE770e27bA1227';
// v2 network roles, the same for all the networks
// `PAUSE_ADMIN_ROLE` of MidasPauseManager
export const pauseAdminAddress = '0xDe8BAf1687000330F81c7E426aFbbFE7e77Eca83';
// can pause (challenge) the pending timelock operations:
// `TIMELOCK_OPERATION_PAUSER_ROLE` of MidasTimelockManager.
// The nested Safe of the network (`safes.nestedSafe`) is a challenger too
export const timelockChallengerAddresses = [
  '0xa5cbC5Edf329388e22b4293E04Af20dD1fdD6f73',
  '0x3f5772be6d529b3F7e51cCAFf64B090B83b4dc8b',
] as const;
// own timelock delay of `SECURITY_COUNCIL_MANAGER_ROLE`, set with its grant
export const securityCouncilManagerDelay = 2 * DAY;
// `PAYMENT_TOKEN_MANAGER_ROLE`: contract admin of the payment token data
// feeds and aggregators
export const ptokenManagerAddress =
  '0x388f457e48B0EC11dA482049648f0e8a9dc93A74';
// can execute the timelock operations: function permission for
// `MidasTimelockManager.executeTimelockOperation`
export const timelockExecutorAddress =
  '0x1eAbd59E6c857AEe66d3DE3Cd5d90dbA7679fEfD';

/**
 * Grants the missing function-level roles of the config, one tx per master
 * role, target contract and kind
 */
export const grantFunctionRoles = async (
  hre: HardhatRuntimeEnvironment,
  accessControl: MidasAccessControl,
  config: FunctionRolesConfig,
  label: string,
  mToken?: MTokenName,
) => {
  for (const kind of ['permissions', 'operators'] as const) {
    for (const [role, targets] of Object.entries(config[kind] ?? {})) {
      const masterRole = roleHashOf(role);

      for (const [target, functions] of Object.entries(targets)) {
        const missing: { selector: string; fn: string; account: string }[] = [];

        for (const [fn, accounts] of Object.entries(functions)) {
          const selector = functionSelectorOf(fn);
          for (const account of accounts) {
            const has =
              kind === 'permissions'
                ? await accessControl[
                    'hasFunctionPermission(bytes32,address,bytes4,address)'
                  ](masterRole, target, selector, account)
                : await accessControl[
                    'isFunctionAccessGrantOperator(bytes32,address,bytes4,address)'
                  ](masterRole, target, selector, account);
            if (!has) missing.push({ selector, fn, account });
          }
        }

        if (!missing.length) {
          console.log(`${label}: ${role} ${kind} on ${target} — skip`);
          continue;
        }

        const tx =
          kind === 'permissions'
            ? await accessControl.populateTransaction[
                'setPermissionRoleMult(bytes32,address,(bytes4,address,uint32,bool)[])'
              ](
                masterRole,
                target,
                missing.map(({ selector, account }) => ({
                  functionSelector: selector,
                  account,
                  delay: 0, // no delay override
                  enabled: true,
                })),
              )
            : await accessControl.populateTransaction[
                'setGrantOperatorRoleMult(bytes32,address,(uint32,bytes4,address,bool)[])'
              ](
                masterRole,
                target,
                missing.map(({ selector, account }) => ({
                  delay: 0, // no delay override
                  functionSelector: selector,
                  operator: account,
                  enabled: true,
                })),
              );

        await sendAndWaitForCustomTxSign(hre, tx, {
          mToken,
          action: 'update-ac',
          subAction: mToken ? 'grant-token-roles' : undefined,
          comment: `grant ${label} ${role} function ${kind} on ${target}`,
          changes: missing.map(({ fn, account }) => ({
            field: `ac.${
              kind === 'permissions'
                ? 'hasFunctionPermission'
                : 'isFunctionAccessGrantOperator'
            }[${role}][${target}][${fn}][${account}]`,
            current: false,
            target: true,
          })),
        });
      }
    }
  }
};

/**
 * Hash of a product role: a `getRolesForToken` key or a raw role name
 * (`M_TBILL_..._ROLE`)
 */
const resolveProductRoleHash = (token: MTokenName, role: string) => {
  const tokenRoles = getRolesForToken(token);
  const roleHash = tokenRoles[role as keyof typeof tokenRoles];
  if (roleHash) return roleHash;

  if (!role.includes('_')) {
    throw new Error(`Invalid role description: ${role}`);
  }

  const rawRoleHash = getRoleHashOrEmpty(role);
  if (!rawRoleHash) {
    throw new Error(`Role ${role} is not configured for ${token}`);
  }
  console.log(`Raw role: ${role} (${rawRoleHash})`);
  return rawRoleHash;
};

export const grantAllProductRoles = async (
  hre: HardhatRuntimeEnvironment,
  token: MTokenName,
) => {
  const chainId = hre.network.config.chainId!;
  const managerGrantConfig = getDeploymentConfigForToken(
    token,
    hre.deploymentConfig,
  )?.networkConfigs?.[chainId]?.postDeploy?.grantRoles;

  const addresses = getCurrentAddresses(hre);
  const tokenAddresses = addresses?.[token];

  if (!tokenAddresses) {
    throw new Error(`Token addresses are not found for ${token}`);
  }

  const allRoles = getAllRoles();
  const tokenRoles = getRolesForToken(token);

  const provider = await getDeployer(hre);

  const accessControl = await getAcContract(hre, provider);

  const tokenManagerRoles = [
    allRoles.common.blacklistedOperator,
    allRoles.common.greenlistedOperator,
    tokenRoles.tokenManager,
  ];

  const vaultManagerRoles = [
    tokenRoles.depositVaultAdmin,
    tokenRoles.redemptionVaultAdmin,
  ];

  const oracleManagerRoles = tokenRoles.customFeedAdmin
    ? [tokenRoles.customFeedAdmin]
    : [];

  const profile = getDeploymentProfileForToken(token, hre.deploymentConfig);
  const depositVaults = profile
    ? profile.operatorRoles.minters.map((reference) =>
        resolveDeploymentAddress(tokenAddresses, token, hre.deploymentConfig, {
          scope: reference.scope,
          key: reference.vault,
        }),
      )
    : resolveAllVaultAddresses(tokenAddresses, roleGrantDepositVaultPriority);
  const redemptionVaults = profile
    ? profile.operatorRoles.burners.map((reference) =>
        resolveDeploymentAddress(tokenAddresses, token, hre.deploymentConfig, {
          scope: reference.scope,
          key: reference.vault,
        }),
      )
    : resolveAllVaultAddresses(
        tokenAddresses,
        roleGrantRedemptionVaultPriority,
      );

  const roleBatch: (string | { role: string; delay: number })[] = [];
  const addressBatch: string[] = [];

  const parseRole = (r: (typeof roleBatch)[0]) => {
    return typeof r === 'string' ? { role: r, delay: 0 } : r;
  };

  // Token / vault / oracle managers
  if (managerGrantConfig) {
    if (managerGrantConfig.tokenManagerAddress) {
      roleBatch.push(...tokenManagerRoles);
      addressBatch.push(
        ...tokenManagerRoles.map(() => managerGrantConfig.tokenManagerAddress!),
      );
    }

    if (managerGrantConfig.vaultsManagerAddress) {
      roleBatch.push(...vaultManagerRoles);
      addressBatch.push(
        ...vaultManagerRoles.map(
          () => managerGrantConfig.vaultsManagerAddress!,
        ),
      );
    }

    if (managerGrantConfig.oracleManagerAddress) {
      if (!oracleManagerRoles.length) {
        throw new Error(`Oracle manager role is not configured for ${token}`);
      }
      roleBatch.push(...oracleManagerRoles);
      addressBatch.push(
        ...oracleManagerRoles.map(
          () => managerGrantConfig.oracleManagerAddress!,
        ),
      );
    }

    const deployedAddresses = getDeploymentTokenAddresses(
      tokenAddresses,
      token,
      hre.deploymentConfig,
    );
    const resolveAccount = (reference: Address | VaultType, label: string) => {
      if (reference.startsWith('0x')) return reference;
      const address = deployedAddresses[reference as VaultType];
      if (!address) {
        throw new Error(
          `${label} vault ${token}.${reference} is not configured`,
        );
      }
      return address;
    };

    for (const { address, roles } of managerGrantConfig.extraRoles ?? []) {
      const account = resolveAccount(address, 'Extra role');
      for (const role of roles) {
        const { role: rawRole, delay: roleDelay } =
          typeof role === 'string' ? { role, delay: 0 } : role;
        const roleHash = resolveProductRoleHash(token, rawRole);
        roleBatch.push({ role: roleHash, delay: roleDelay });
        addressBatch.push(account);
      }
    }

    const minBalanceExemptAddresses = (
      managerGrantConfig.minBalanceExemptAddresses ?? []
    ).map((reference) => resolveAccount(reference, 'Min-balance exempt'));
    roleBatch.push(
      ...minBalanceExemptAddresses.map(() => tokenRoles.minBalanceExempt),
    );
    addressBatch.push(...minBalanceExemptAddresses);
  }

  for (const dv of depositVaults) {
    roleBatch.push(tokenRoles.minter);
    addressBatch.push(dv);
  }

  for (const rv of redemptionVaults) {
    roleBatch.push(tokenRoles.burner);
    addressBatch.push(rv);
  }

  // the v1 access control (not upgraded yet) has a different bulk signature
  // and no role delays
  const isV1 = await isV1AccessControl(accessControl);

  const entries = mergeDuplicateGrants(
    roleBatch.map((role, i) => ({
      ...parseRole(role),
      account: addressBatch[i],
    })),
  );
  const held = await Promise.all(
    entries.map(({ role, account }) => accessControl.hasRole(role, account)),
  );
  const delaysToSet = await getRoleDelaysToSet(accessControl, entries, isV1);

  // a role delay is sent with a single grant of the role: a missing one if
  // any, otherwise (v2 only) a re-grant to a holder, which only sets the delay
  const delayCarriers = new Set<number>();
  for (const role of delaysToSet.keys()) {
    const ofRole = entries.flatMap((entry, i) =>
      entry.role === role ? i : [],
    );
    const carrier = ofRole.find((i) => !held[i]) ?? (isV1 ? -1 : ofRole[0]);
    if (carrier >= 0) delayCarriers.add(carrier);
  }

  const grants = entries
    .map((entry, i) => ({
      ...entry,
      held: held[i],
      delay: delayCarriers.has(i) ? delaysToSet.get(entry.role)! : 0,
    }))
    .filter(({ held, delay }) => !held || delay !== 0);

  const usdyVaults = [
    tokenAddresses.depositVaultUsdy,
    tokenAddresses.redemptionVaultUsdy,
  ];
  if (grants.some(({ account }) => usdyVaults.includes(account))) {
    await assertUsdyVaults(hre, token, tokenAddresses);
  }

  if (grants.length === 0) {
    console.log(`${token}: all product roles already granted — skip`);
  } else {
    const alreadyHeld = held.filter(Boolean).length;
    console.log(
      alreadyHeld > 0
        ? `${token}: grant ${grants.length} missing (${alreadyHeld}/${entries.length} already held)`
        : `${token}: grant ${grants.length} missing`,
    );

    const roleNames = Object.entries({ ...allRoles.common, ...tokenRoles });
    const roleName = (role: string) =>
      roleNames.find(([, hash]) => hash === role)?.[0] ?? role;

    const sendGrant = async (
      batch: typeof grants,
      v1Style: boolean,
      comment: string,
      batchKey?: string,
      senderRole?: string,
    ) => {
      if (!batch.length) return;

      const grantTx: PopulatedTransaction = v1Style
        ? {
            to: accessControl.address,
            data: v1AcInterface.encodeFunctionData('grantRoleMult', [
              batch.map(({ role }) => role),
              batch.map(({ account }) => account),
            ]),
          }
        : await accessControl.populateTransaction.grantRoleMult(
            batch.map(({ role, account, delay }) => ({ role, account, delay })),
          );

      await sendAndWaitForCustomTxSign(hre, grantTx, {
        action: 'update-ac',
        subAction: 'grant-token-roles',
        comment,
        batchKey,
        senderRole,
        // v2 call on a v1 access control: only succeeds after the upgrade
        skipPrediction: isV1 && !v1Style,
        changes: batch.flatMap(({ role, account, held, delay }) => [
          ...(held
            ? []
            : [
                {
                  field: `ac.hasRole[${roleName(role)}][${account}]`,
                  current: false,
                  target: true,
                },
              ]),
          ...(delay
            ? [
                {
                  field: `ac.roleTimelockDelay[${roleName(role)}]`,
                  current: 'unset',
                  target: delay === NO_DELAY ? 'NO_DELAY' : delay,
                },
              ]
            : []),
        ]),
      });
    };

    if (isV1) {
      console.log(
        `${token}: access control is v1, roles without delay use the v1 grantRoleMult, delayed roles a v2 one (to execute after the upgrade)`,
      );
      await sendGrant(
        grants.filter(({ delay }) => delay === 0),
        true,
        `grant all ${token} roles`,
      );
      await sendGrant(
        grants.filter(({ delay }) => delay !== 0),
        false,
        `grant ${token} delayed roles (requires AC v2)`,
      );
    } else {
      // `grantRoleMult` requires the same admin role for all the roles of a call
      const byAdmin = new Map<string, typeof grants>();
      for (const grant of grants) {
        const admin = await accessControl.getRoleAdmin(grant.role);
        byAdmin.set(admin, [...(byAdmin.get(admin) ?? []), grant]);
      }

      const updateAcWallet = await getWalletAddressForAction(
        hre,
        'update-ac',
        token,
      );
      const updateAcSafe = await getFallbackSafeForAction(
        hre,
        'update-ac',
        token,
      );

      for (const [admin, batch] of byAdmin) {
        // a role administered by another role (e.g. a dedicated greenlist
        // operator) can only be granted by a holder of that role
        const senderRole = (await hasRoleOrFallback(
          accessControl,
          admin,
          updateAcWallet,
          updateAcSafe,
        ))
          ? undefined
          : admin;

        if (senderRole) {
          console.log(
            `${token}: update-ac wallet ${updateAcWallet} has no ${roleName(
              admin,
            )} (${admin}), the grant has to be sent by a holder of it`,
          );
        }

        await sendGrant(
          batch,
          false,
          byAdmin.size > 1
            ? `grant ${token} roles administered by ${roleName(admin)}`
            : `grant all ${token} roles`,
          // grants under different admins must not be merged back by the sync
          `roleAdmin:${admin}`,
          senderRole,
        );
      }
    }
  }

  await setProductFunctionPermissions(
    hre,
    accessControl,
    token,
    managerGrantConfig?.functionPermissions ?? [],
    isV1,
  );

  if (managerGrantConfig?.functionRoles) {
    await grantFunctionRoles(
      hre,
      accessControl,
      managerGrantConfig.functionRoles,
      token,
      token,
    );
  }
};

type RoleGrant = { role: string; account: string; delay: number };
/**
 * Merges the grants of the same role to the same account, keeping the
 * configured delay
 */
const mergeDuplicateGrants = (grants: RoleGrant[]) => {
  const merged = new Map<string, RoleGrant>();

  for (const grant of grants) {
    const key = `${grant.role}:${grant.account.toLowerCase()}`;
    const existing = merged.get(key);

    if (!existing) {
      merged.set(key, { ...grant });
      continue;
    }

    if (existing.delay && grant.delay && existing.delay !== grant.delay) {
      throw new Error(
        `Conflicting delays for role ${grant.role} of ${grant.account}`,
      );
    }

    existing.delay = existing.delay || grant.delay;
  }

  return [...merged.values()];
};

/**
 * Role delays to set with the grants. A delay belongs to the role (not to
 * the grant) and can be set only once (`DelayIsAlreadySet`), so the grants
 * of a role must agree on it, and the roles that already have a delay
 * on-chain are skipped. The v1 access control has no delays yet: all the
 * configured ones are returned
 */
const getRoleDelaysToSet = async (
  accessControl: MidasAccessControl,
  grants: RoleGrant[],
  isV1AC: boolean,
) => {
  const delays = new Map<string, number>();

  for (const { role, delay } of grants) {
    if (delay === NULL_DELAY) continue;

    const configured = delays.get(role);
    if (configured !== undefined && configured !== delay) {
      throw new Error(`Conflicting delays for role ${role}`);
    }
    delays.set(role, delay);
  }

  if (isV1AC) return delays;

  for (const [role, delay] of [...delays]) {
    const [current, isDefault] = await accessControl.getRoleTimelockDelay(
      role,
      NULL_DELAY,
    );

    if (isDefault) continue;

    delays.delete(role);

    const expected = delay === NO_DELAY ? 0 : delay;
    if (current !== expected) {
      console.warn(
        `WARN: role ${role} delay is already ${current}s on-chain, configured ${expected}s is not applied`,
      );
    }
  }

  return delays;
};

const setProductFunctionPermissions = async (
  hre: HardhatRuntimeEnvironment,
  accessControl: MidasAccessControl,
  token: MTokenName,
  permissions: NonNullable<GrantAllTokenRolesConfig['functionPermissions']>,
  isV1AC: boolean,
) => {
  if (!permissions.length) return;

  const deployedAddresses = getDeploymentTokenAddresses(
    getCurrentAddresses(hre)![token]!,
    token,
    hre.deploymentConfig,
  );

  const paramsByTarget = new Map<
    string,
    {
      reference: FunctionPermissionTarget;
      params: {
        functionSelector: string;
        account: string;
        delay: number;
        enabled: boolean;
      }[];
    }
  >();

  for (const { address, contracts, functions } of permissions) {
    for (const reference of contracts) {
      const target = deployedAddresses[reference];
      if (!target) {
        throw new Error(`Permission target ${token}.${reference} is not set`);
      }

      // v1 access control (and v1 targets) have no function permissions yet,
      // the master role is resolved on-chain by `setPermissionRoleMult`
      const masterRole = isV1AC
        ? undefined
        : await (
            await getContractAt(hre, 'IMidasAccessControlManaged', target)
          ).contractAdminRole();

      for (const { signature, delay } of functions) {
        const functionSelector = toFunctionSelector(signature);

        if (
          masterRole &&
          (await accessControl[
            'hasFunctionPermission(bytes32,address,bytes4,address)'
          ](masterRole, target, functionSelector, address))
        ) {
          continue;
        }

        console.log(
          `${token}.${reference}: permit ${signature} to ${address} (delay ${delay})`,
        );
        const byTarget = paramsByTarget.get(target) ?? {
          reference,
          params: [],
        };
        byTarget.params.push({
          functionSelector,
          account: address,
          delay,
          enabled: true,
        });
        paramsByTarget.set(target, byTarget);
      }
    }
  }

  if (!paramsByTarget.size) {
    console.log(`${token}: all function permissions already set — skip`);
    return;
  }

  for (const [target, { reference, params }] of paramsByTarget) {
    await sendAndWaitForCustomTxSign(
      hre,
      await accessControl.populateTransaction[
        'setPermissionRoleMult(address,(bytes4,address,uint32,bool)[])'
      ](target, params),
      {
        // sent by the holder of the target's master role
        action: getFunctionPermissionAction(reference),
        subAction: 'set-function-permissions',
        comment: `set ${token} function permissions on ${reference} ${target}${
          isV1AC ? ' (requires AC v2)' : ''
        }`,
        skipPrediction: isV1AC,
        changes: params.map(({ functionSelector, account }) => ({
          field: `ac.hasFunctionPermission[${target}][${functionSelector}][${account}]`,
          current: false,
          target: true,
        })),
      },
    );
  }
};

/**
 * Revokes `postDeploy.revokeRoles` of the mToken: the product roles and the
 * function permissions that are held on-chain
 */
export const revokeProductRoles = async (
  hre: HardhatRuntimeEnvironment,
  token: MTokenName,
) => {
  const config = getDeploymentConfigForToken(token, hre.deploymentConfig)
    ?.networkConfigs?.[hre.network.config.chainId!]?.postDeploy?.revokeRoles;

  if (!config) {
    console.log(`${token}: revokeRoles is not configured — skip`);
    return;
  }

  const tokenAddresses = getCurrentAddresses(hre)?.[token];

  if (!tokenAddresses) {
    throw new Error(`Token addresses are not found for ${token}`);
  }

  const deployedAddresses = getDeploymentTokenAddresses(
    tokenAddresses,
    token,
    hre.deploymentConfig,
  );

  const accessControl = await getAcContract(hre, await getDeployer(hre));
  const isV1 = await isV1AccessControl(accessControl);

  // product roles
  const entries = new Map<string, { role: string; account: string }>();

  for (const { address, roles } of config.roles ?? []) {
    const account = address.startsWith('0x')
      ? address
      : deployedAddresses[address as VaultType];
    if (!account) {
      throw new Error(
        `Revoke role vault ${token}.${address} is not configured`,
      );
    }

    for (const rawRole of roles) {
      const role = resolveProductRoleHash(token, rawRole);
      entries.set(`${role}:${account.toLowerCase()}`, { role, account });
    }
  }

  const candidates = [...entries.values()];
  const held = await Promise.all(
    candidates.map(({ role, account }) => accessControl.hasRole(role, account)),
  );
  const revokes = candidates.filter((_, i) => held[i]);

  const roleNames = Object.entries({
    ...getAllRoles().common,
    ...getRolesForToken(token),
  });
  const roleName = (role: string) =>
    roleNames.find(([, hash]) => hash === role)?.[0] ?? role;

  const sendRevoke = async (
    batch: typeof revokes,
    v1Style: boolean,
    comment: string,
    batchKey?: string,
    senderRole?: string,
  ) => {
    const revokeTx: PopulatedTransaction = v1Style
      ? {
          to: accessControl.address,
          data: v1AcInterface.encodeFunctionData('revokeRoleMult', [
            batch.map(({ role }) => role),
            batch.map(({ account }) => account),
          ]),
        }
      : await accessControl.populateTransaction.revokeRoleMult(
          batch.map(({ role, account }) => ({ role, account })),
        );

    await sendAndWaitForCustomTxSign(hre, revokeTx, {
      action: 'update-ac',
      subAction: 'revoke-token-roles',
      comment,
      batchKey,
      senderRole,
      changes: batch.map(({ role, account }) => ({
        field: `ac.hasRole[${roleName(role)}][${account}]`,
        current: true,
        target: false,
      })),
    });
  };

  if (!revokes.length) {
    if (candidates.length) {
      console.log(`${token}: no roles to revoke are held — skip`);
    }
  } else if (isV1) {
    await sendRevoke(revokes, true, `revoke ${token} roles`);
  } else {
    // `revokeRoleMult` requires the same admin role for all the roles of a call
    const byAdmin = new Map<string, typeof revokes>();
    for (const revoke of revokes) {
      const admin = await accessControl.getRoleAdmin(revoke.role);
      byAdmin.set(admin, [...(byAdmin.get(admin) ?? []), revoke]);
    }

    const updateAcWallet = await getWalletAddressForAction(
      hre,
      'update-ac',
      token,
    );
    const updateAcSafe = await getFallbackSafeForAction(
      hre,
      'update-ac',
      token,
    );

    for (const [admin, batch] of byAdmin) {
      const senderRole = (await hasRoleOrFallback(
        accessControl,
        admin,
        updateAcWallet,
        updateAcSafe,
      ))
        ? undefined
        : admin;

      if (senderRole) {
        console.log(
          `${token}: update-ac wallet ${updateAcWallet} has no ${roleName(
            admin,
          )} (${admin}), the revoke has to be sent by a holder of it`,
        );
      }

      await sendRevoke(
        batch,
        false,
        byAdmin.size > 1
          ? `revoke ${token} roles administered by ${roleName(admin)}`
          : `revoke ${token} roles`,
        // revokes under different admins must not be merged back by the sync
        `roleAdmin:${admin}`,
        senderRole,
      );
    }
  }

  // function permissions
  const permissions = config.functionPermissions ?? [];
  if (!permissions.length) return;

  // the v1 access control has no function permissions
  if (isV1) {
    console.log(
      `${token}: access control is v1, no function permissions to revoke — skip`,
    );
    return;
  }

  const paramsByTarget = new Map<
    string,
    {
      reference: FunctionPermissionTarget;
      params: {
        functionSelector: string;
        account: string;
        delay: number;
        enabled: boolean;
      }[];
    }
  >();

  for (const { address, contracts, functions } of permissions) {
    for (const reference of contracts) {
      const target = deployedAddresses[reference];
      if (!target) {
        throw new Error(`Permission target ${token}.${reference} is not set`);
      }

      const masterRole = await (
        await getContractAt(hre, 'IMidasAccessControlManaged', target)
      ).contractAdminRole();

      for (const fn of functions) {
        const functionSelector = functionSelectorOf(fn);

        if (
          !(await accessControl[
            'hasFunctionPermission(bytes32,address,bytes4,address)'
          ](masterRole, target, functionSelector, address))
        ) {
          continue;
        }

        console.log(`${token}.${reference}: revoke ${fn} from ${address}`);
        const byTarget = paramsByTarget.get(target) ?? {
          reference,
          params: [],
        };
        byTarget.params.push({
          functionSelector,
          account: address,
          delay: 0, // no delay change
          enabled: false,
        });
        paramsByTarget.set(target, byTarget);
      }
    }
  }

  if (!paramsByTarget.size) {
    console.log(`${token}: no function permissions to revoke are held — skip`);
    return;
  }

  for (const [target, { reference, params }] of paramsByTarget) {
    await sendAndWaitForCustomTxSign(
      hre,
      await accessControl.populateTransaction[
        'setPermissionRoleMult(address,(bytes4,address,uint32,bool)[])'
      ](target, params),
      {
        // sent by the holder of the target's master role
        action: getFunctionPermissionAction(reference),
        subAction: 'set-function-permissions',
        comment: `revoke ${token} function permissions on ${reference} ${target}`,
        changes: params.map(({ functionSelector, account }) => ({
          field: `ac.hasFunctionPermission[${target}][${functionSelector}][${account}]`,
          current: true,
          target: false,
        })),
      },
    );
  }
};

export const revokeDefaultRolesFromDeployer = async (
  hre: HardhatRuntimeEnvironment,
) => {
  const allRoles = getAllRoles();
  const deployer = await getDeployer(hre);

  const accessControl = await getAcContract(hre, deployer);

  const roles = [allRoles.common.defaultAdmin];

  await sendAndWaitForCustomTxSign(
    hre,
    await accessControl.populateTransaction.revokeRoleMult(
      roles.map((role) => ({ role, account: deployer.address })),
    ),
    {
      action: 'deployer',
      comment: 'revoke default roles from deployer',
    },
  );
};

export type GrantDefaultAdminRoleToAcAdminConfig = {
  acAdminAddress?: Address;
};

export const grantDefaultAdminRoleToAcAdmin = async (
  hre: HardhatRuntimeEnvironment,
) => {
  const networkConfig =
    networkDeploymentConfigs[hre.network.config.chainId!]
      ?.grantDefaultAdminRole;

  if (!networkConfig) {
    throw new Error('Network config is not found');
  }

  const allRoles = getAllRoles();
  const deployer = await getDeployer(hre);

  const accessControl = await getAcContract(hre, deployer);

  await sendAndWaitForCustomTxSign(
    hre,
    await accessControl.populateTransaction['grantRole(bytes32,address)'](
      allRoles.common.defaultAdmin,
      networkConfig?.acAdminAddress ?? acAdminAddress,
    ),
    {
      action: 'deployer',
      comment: 'grant default admin role to ac admin',
    },
  );
};

/** `granted` and `pending` send no tx */
export type TimelockCancellerGrantStatus =
  | 'granted'
  | 'pending'
  | 'proposed'
  | 'executed';

/**
 * Grants CANCELLER_ROLE of the proxy admin timelock to the guardian Safe of
 * the network config (`safes.guardianSafe`). The timelock is the admin of its
 * own roles, so the grant is a timelock operation: scheduled by the timelock
 * proposer, executed by a later run once the min delay has passed. Skipped
 * if granted or still pending
 */
export const grantTimelockCancellerRole = async (
  hre: HardhatRuntimeEnvironment,
): Promise<TimelockCancellerGrantStatus> => {
  const account =
    networkDeploymentConfigs[hre.network.config.chainId!]?.safes?.guardianSafe;

  if (!account) {
    throw new Error(
      `Guardian Safe (safes.guardianSafe) is not set in the network config of ${hre.network.name}`,
    );
  }

  const timelockAddress = getCurrentAddresses(hre)?.timelock;

  if (!timelockAddress) {
    throw new Error('Timelock address is not found in addresses config');
  }

  const timelock = MidasTimelockController__factory.connect(
    timelockAddress,
    hre.ethers.provider,
  );
  const role = await timelock.CANCELLER_ROLE();

  if (await timelock.hasRole(role, account)) {
    console.log(
      `timelock canceller role of ${account} is already granted — skip`,
    );
    return 'granted';
  }

  if ((await hre.ethers.provider.getCode(account)) === '0x') {
    throw new Error(
      `Guardian Safe ${account} is not a contract on ${hre.network.name}`,
    );
  }

  // otherwise the operation would fail on execution, after the delay
  if (
    !(await timelock.hasRole(
      await timelock.getRoleAdmin(role),
      timelock.address,
    ))
  ) {
    throw new Error(
      `Timelock ${timelock.address} is not the admin of its CANCELLER_ROLE`,
    );
  }

  const params = [
    timelock.address,
    0,
    timelock.interface.encodeFunctionData('grantRole', [role, account]),
    constants.HashZero,
    utils.id(`timelock-grant-canceller-${account.toLowerCase()}`),
  ] as const;
  const operationId = await timelock.hashOperation(...params);
  const isScheduled = await timelock.isOperation(operationId);

  if (isScheduled && (await timelock.isOperationDone(operationId))) {
    throw new Error(
      `Timelock operation ${operationId} is executed, but ${account} has no canceller role`,
    );
  }

  if (isScheduled && !(await timelock.isOperationReady(operationId))) {
    const readyAt = (await timelock.getTimestamp(operationId)).toNumber();

    logSkipped(
      `timelock canceller role grant to ${account} is scheduled (${operationId}), executable from ${new Date(
        readyAt * 1000,
      ).toISOString()}`,
    );
    return 'pending';
  }

  const [caller] = isScheduled
    ? await timelock.getInitialExecutors()
    : await timelock.getInitialProposers();

  console.log(
    `${
      isScheduled ? 'Executing' : 'Scheduling'
    } timelock canceller role grant to ${account} (${operationId})`,
  );

  await sendAndWaitForCustomTxSign(
    hre,
    isScheduled
      ? await timelock.populateTransaction.execute(...params)
      : await timelock.populateTransaction.schedule(
          ...params,
          await timelock.getMinDelay(),
        ),
    {
      action: 'update-timelock',
      comment: `${
        isScheduled ? 'Execute' : 'Propose'
      } grant of timelock canceller role to ${account}`,
      changes: [
        {
          field: `timelock.hasRole[canceller][${account}]`,
          current: false,
          target: isScheduled ? true : 'scheduled',
        },
      ],
    },
    caller,
  );

  return isScheduled ? 'executed' : 'proposed';
};

/**
 * Grants the v2 network roles to the default accounts: pause admin, payment
 * token manager, timelock challengers and timelock executor, which are the
 * same for all the networks, and the Safes of the network config (required):
 * the nested one
 * (`safes.nestedSafe`) is a challenger and the root one (`safes.rootSafe`)
 * is the security council manager. The security council manager role gets
 * its own delay (`securityCouncilManagerDelay`) unless it already has one.
 * Already granted roles are skipped.
 * The plain roles are granted in one tx, or one by one while the access
 * control is not upgraded to v2; the executor is a function permission,
 * which exists only in the v2 one
 */
export const grantV2NetworkRoles = async (hre: HardhatRuntimeEnvironment) => {
  const networkConfig = networkDeploymentConfigs[hre.network.config.chainId!];
  const rootSafe = networkConfig?.safes?.rootSafe;
  const nestedSafe = networkConfig?.safes?.nestedSafe;

  if (!rootSafe || !nestedSafe) {
    throw new Error(
      `Root and nested Safes (safes.rootSafe, safes.nestedSafe) are not set in the network config of ${hre.network.name}`,
    );
  }

  const allRoles = getAllRoles();
  const deployer = await getDeployer(hre);

  const accessControl = await getAcContract(hre, deployer);

  const plainRoles = [
    ...[...timelockChallengerAddresses, nestedSafe].map((account) => ({
      name: 'challenger',
      role: allRoles.common.timelockOperationPauser,
      account,
      delay: NULL_DELAY,
    })),
    {
      name: 'security council manager',
      role: allRoles.common.securityCouncilManager,
      account: rootSafe,
      delay: securityCouncilManagerDelay,
    },
    {
      name: 'pause admin',
      role: allRoles.common.pauseAdmin,
      account: pauseAdminAddress,
      delay: NULL_DELAY,
    },
    {
      name: 'payment token manager',
      role: allRoles.common.ptokenManager,
      account: ptokenManagerAddress,
      delay: NULL_DELAY,
    },
  ];

  const isV1 = await isV1AccessControl(accessControl);
  // the v1 access control has no role delays
  const delaysToSet = isV1
    ? new Map<string, number>()
    : await getRoleDelaysToSet(accessControl, plainRoles, isV1);

  // a role delay is sent with the grant of the role; if the role is already
  // granted, with a re-grant to the holder, which only sets the delay
  const grants: ((typeof plainRoles)[number] & { isHeld: boolean })[] = [];

  for (const plainRole of plainRoles) {
    const { name, role, account } = plainRole;
    const delay = delaysToSet.get(role) ?? NULL_DELAY;
    delaysToSet.delete(role);

    const isHeld = await accessControl.hasRole(role, account);

    if (isHeld && delay === NULL_DELAY) {
      console.log(`${name} role of ${account} is already granted — skip`);
      continue;
    }

    console.log(
      [
        isHeld ? [] : `Granting ${name} role to ${account}`,
        delay === NULL_DELAY ? [] : `Setting ${name} role delay to ${delay}`,
      ]
        .flat()
        .join('. '),
    );
    grants.push({ ...plainRole, delay, isHeld });
  }

  const toChanges = ({
    name,
    account,
    delay,
    isHeld,
  }: (typeof grants)[number]) => [
    ...(isHeld
      ? []
      : [
          {
            field: `ac.hasRole[${name}][${account}]`,
            current: false,
            target: true,
          },
        ]),
    ...(delay === NULL_DELAY
      ? []
      : [
          {
            field: `ac.roleDelay[${name}]`,
            current: 'NULL_DELAY',
            target: delay,
          },
        ]),
  ];

  if (isV1) {
    // `grantRole(bytes32,address)`, one tx per role: `grantRoleMult` has a
    // different signature in the v1 access control, so this way the roles
    // can be granted before the access control is upgraded
    for (const grant of grants) {
      const { name, role, account } = grant;

      await sendAndWaitForCustomTxSign(
        hre,
        await accessControl.populateTransaction['grantRole(bytes32,address)'](
          role,
          account,
        ),
        {
          action: 'update-ac',
          comment: `grant ${name} role to ${account}`,
          changes: toChanges(grant),
        },
      );
    }
  } else if (grants.length) {
    await sendAndWaitForCustomTxSign(
      hre,
      await accessControl.populateTransaction.grantRoleMult(
        grants.map(({ role, account, delay }) => ({ role, account, delay })),
      ),
      {
        action: 'update-ac',
        comment: 'grant default network roles',
        changes: grants.flatMap(toChanges),
      },
    );
  }

  // v2 access control only: the tx fails if it is not upgraded yet
  const timelockManagerAddress = getCurrentAddresses(hre)?.timelockManager;

  if (!timelockManagerAddress) {
    throw new Error('Timelock manager address is not set');
  }

  const timelockManager = MidasTimelockManager__factory.connect(
    timelockManagerAddress,
    hre.ethers.provider,
  );

  const masterRole = await timelockManager.contractAdminRole();
  const functionSelector = timelockManager.interface.getSighash(
    'executeTimelockOperation',
  );

  // the v1 access control has no function permissions: the call reverts
  // there, which means that the permission is not granted
  const hasPermission = await accessControl[
    'hasFunctionPermission(bytes32,address,bytes4,address)'
  ](
    masterRole,
    timelockManagerAddress,
    functionSelector,
    timelockExecutorAddress,
  ).catch((e) => {
    if (e?.code !== 'CALL_EXCEPTION') throw e;
    return false;
  });

  if (hasPermission) {
    console.log('executor permission is already granted — skip');
  } else {
    console.log(`Granting executor permission to ${timelockExecutorAddress}`);

    await sendAndWaitForCustomTxSign(
      hre,
      await accessControl.populateTransaction[
        'setPermissionRoleMult(bytes32,address,(bytes4,address,uint32,bool)[])'
      ](masterRole, timelockManagerAddress, [
        {
          functionSelector,
          account: timelockExecutorAddress,
          delay: 0, // no delay override
          enabled: true,
        },
      ]),
      {
        action: 'update-ac',
        comment: `grant timelock executor permission to ${timelockExecutorAddress}`,
        changes: [
          {
            field: `ac.hasFunctionPermission[timelockManager.executeTimelockOperation][${timelockExecutorAddress}]`,
            current: false,
            target: true,
          },
        ],
      },
    );
  }

  await grantExtraNetworkRoles(
    hre,
    accessControl,
    networkConfig?.extraRoles ?? [],
  );

  if (networkConfig?.functionRoles) {
    await grantFunctionRoles(
      hre,
      accessControl,
      networkConfig.functionRoles,
      'network',
    );
  }
};

/** Grants the missing `extraRoles` of the network config in one tx */
const grantExtraNetworkRoles = async (
  hre: HardhatRuntimeEnvironment,
  accessControl: MidasAccessControl,
  extraRoles: NonNullable<NetworkDeploymentConfig[number]['extraRoles']>,
) => {
  const grants = extraRoles.flatMap(({ address, roles }) =>
    roles.map((role) => ({ role, account: address })),
  );
  const present = await Promise.all(
    grants.map(({ role, account }) =>
      accessControl.hasRole(roleHashOf(role), account),
    ),
  );
  const missing = grants.filter((_, i) => !present[i]);

  if (!missing.length) {
    if (grants.length) console.log('extra network roles are granted — skip');
    return;
  }

  await sendAndWaitForCustomTxSign(
    hre,
    await accessControl.populateTransaction.grantRoleMult(
      missing.map(({ role, account }) => ({
        role: roleHashOf(role),
        account,
        delay: 0, // no delay override
      })),
    ),
    {
      action: 'update-ac',
      comment: 'grant extra network roles',
      changes: missing.map(({ role, account }) => ({
        field: `ac.hasRole[${role}][${account}]`,
        current: false,
        target: true,
      })),
    },
  );
};

/**
 * Revokes the minter and burner roles of the mToken from its v1 vaults (the
 * product ones and the ones of its address profiles). Only the roles that the
 * vaults hold on-chain are revoked.
 * Addresses that are also configured as v2 vaults are never touched
 */
export const revokeV1VaultMintBurnRoles = async (
  hre: HardhatRuntimeEnvironment,
  mToken: MTokenName,
) => {
  const addresses = getRawCurrentAddresses(hre);

  if (!addresses) {
    throw new Error('Network addresses are not found');
  }

  // never falls back to all the mTokens of the network
  if (!mToken) {
    throw new Error('mToken is required');
  }

  const tokenAddresses = addresses[mToken];

  if (!tokenAddresses) {
    throw new Error(`Token addresses are not found for ${mToken}`);
  }

  type VaultAddresses = Partial<Record<VaultType, string>>;

  const v1 = selectVaultVersion(tokenAddresses, 'v1');
  const v2 = selectVaultVersion(tokenAddresses, 'v2');

  // base keys hold the vaults of the selected version
  const scopes = (selected: typeof tokenAddresses) =>
    [
      ['', selected],
      ...Object.entries(selected.addressProfiles ?? {}).map(
        ([profile, profileAddresses]) => [`${profile}.`, profileAddresses],
      ),
    ] as [string, VaultAddresses | undefined][];

  const v2Vaults = new Set(
    scopes(v2).flatMap(([, scope]) =>
      v2VaultTypes.flatMap((type) => scope?.[type]?.toLowerCase() ?? []),
    ),
  );

  const roles = getRolesForToken(mToken);
  const seen = new Set<string>();

  const candidates: {
    vault: string;
    account: string;
    role: string;
    roleName: 'minter' | 'burner';
  }[] = [];

  for (const [prefix, scope] of scopes(v1)) {
    for (const type of v1VaultTypes) {
      const account = scope?.[type];
      if (!account || seen.has(account.toLowerCase())) continue;
      seen.add(account.toLowerCase());

      const vault = `${mToken}.${prefix}${type}`;

      if (v2Vaults.has(account.toLowerCase())) {
        console.log(`Skipping ${vault} (${account}): also a v2 vault`);
        continue;
      }

      candidates.push(
        { vault, account, role: roles.minter, roleName: 'minter' },
        { vault, account, role: roles.burner, roleName: 'burner' },
      );
    }
  }

  const deployer = await getDeployer(hre);
  const accessControl = await getAcContract(hre, deployer);

  const hasRole = await Promise.all(
    candidates.map(({ role, account }) => accessControl.hasRole(role, account)),
  );
  const toRevoke = candidates.filter((_, i) => hasRole[i]);

  if (toRevoke.length === 0) {
    console.log(`${mToken}: v1 vaults hold no minter / burner roles — skip`);
    return;
  }

  // `revokeRoleMult` requires the same admin role for all the roles of a call
  const uniqueRoles = [...new Set(toRevoke.map(({ role }) => role))];
  const roleAdmins = new Map<string, string>();

  await Promise.all(
    uniqueRoles.map(async (role) =>
      roleAdmins.set(role, await accessControl.getRoleAdmin(role)),
    ),
  );

  const batches = new Map<string, typeof toRevoke>();

  for (const item of toRevoke) {
    const admin = roleAdmins.get(item.role)!;
    batches.set(admin, [...(batches.get(admin) ?? []), item]);
  }

  for (const batch of batches.values()) {
    for (const { vault, account, roleName } of batch) {
      console.log(`Revoking ${roleName} role from ${vault} (${account})`);
    }

    await sendAndWaitForCustomTxSign(
      hre,
      await accessControl.populateTransaction.revokeRoleMult(
        batch.map(({ role, account }) => ({ role, account })),
      ),
      {
        action: 'update-ac',
        subAction: 'revoke-token-roles',
        comment: `revoke minter / burner roles from ${mToken} v1 vaults`,
      },
    );
  }
};

/**
 * Revokes the legacy (v1) roles of the mToken that have no use after the v2
 * deployment. For now it is only the legacy pauser role, which is revoked
 * from `postDeploy.grantRoles.tokenManagerAddress` of the mToken deployment
 * config: in v2 it is replaced by the token manager role.
 * Works only with the v2 access control
 */
export const revokeLegacyTokenRoles = async (
  hre: HardhatRuntimeEnvironment,
  mToken: MTokenName,
) => {
  // never falls back to all the mTokens of the network
  if (!mToken) {
    throw new Error('mToken is required');
  }

  const tokenManagerAddress = getDeploymentConfigForToken(
    mToken,
    hre.deploymentConfig,
  )?.networkConfigs?.[hre.network.config.chainId!]?.postDeploy?.grantRoles
    ?.tokenManagerAddress;

  if (!tokenManagerAddress) {
    throw new Error(
      `${mToken}: grantRoles.tokenManagerAddress is not set in the deployment config`,
    );
  }

  const deployer = await getDeployer(hre);
  const accessControl = await getAcContract(hre, deployer);

  const legacyRoles = getLegacyRolesForToken(mToken);
  const tokenRoles = getRolesForToken(mToken);

  const [hasLegacyPauser, hasTokenManager] = await Promise.all([
    accessControl.hasRole(legacyRoles.pauser, tokenManagerAddress),
    accessControl.hasRole(tokenRoles.tokenManager, tokenManagerAddress),
  ]);

  if (!hasLegacyPauser) {
    console.log(
      `${mToken}: token manager (${tokenManagerAddress}) holds no legacy pauser role — skip`,
    );
    return;
  }

  // the legacy role is revoked only once its v2 replacement is in place
  if (!hasTokenManager) {
    throw new Error(
      `${mToken}: token manager (${tokenManagerAddress}) does not hold the token manager role yet, grant it first`,
    );
  }

  console.log(
    `Revoking legacy pauser role from ${mToken} token manager (${tokenManagerAddress})`,
  );

  await sendAndWaitForCustomTxSign(
    hre,
    await accessControl.populateTransaction.revokeRoleMult([
      { role: legacyRoles.pauser, account: tokenManagerAddress },
    ]),
    {
      action: 'update-ac',
      subAction: 'revoke-token-roles',
      comment: `revoke legacy pauser role from ${mToken} token manager`,
    },
  );
};

// bulk role functions of the v1 access control
const v1AcInterface = new utils.Interface([
  'function grantRoleMult(bytes32[] roles, address[] addresses)',
  'function revokeRoleMult(bytes32[] roles, address[] addresses)',
]);

/**
 * true if the access control is not upgraded to v2 yet: the v1 one has no
 * `timelockManager()`, so the call reverts
 */
const isV1AccessControl = async (accessControl: MidasAccessControl) =>
  accessControl.timelockManager().then(
    () => false,
    (e) => {
      if (e?.code !== 'CALL_EXCEPTION') throw e;
      return true;
    },
  );

/**
 * Whether the action wallet, or its fallback Safe (it sends the txs the
 * wallet has no role for, see `getFallbackSafeForAction`), holds `role`
 */
const hasRoleOrFallback = async (
  accessControl: MidasAccessControl,
  role: string,
  wallet: string,
  fallbackSafe?: string,
) =>
  (await accessControl.hasRole(role, wallet)) ||
  (!!fallbackSafe && (await accessControl.hasRole(role, fallbackSafe)));

const getAcContract = async (
  hre: HardhatRuntimeEnvironment,
  signer: Signer,
) => {
  const addresses = getCurrentAddresses(hre);

  return (await getContractAt(
    hre,
    getCommonContractNames().ac,
    addresses!.accessControl!,
    signer,
  )) as MidasAccessControl;
};
