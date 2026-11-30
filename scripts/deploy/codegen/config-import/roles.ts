import { utils } from 'ethers';

import {
  code,
  isSameValue,
  PlanNode,
  planRemove,
  planValue,
  Report,
  sameAddress,
} from './common';

import {
  FunctionRoleHolders,
  functionSelectorOf,
  FunctionRolesConfig,
  roleHashOf,
} from '../../common/roles';

type Address = `0x${string}`;

/** `expectedRoles` of the imported config */
export type ExpectedRoles = {
  masterRoles?: Record<string, string[]>;
  granularOperatorRoles?: Record<
    string,
    Record<string, Record<string, string[]>>
  >;
  granularPermissionRoles?: Record<
    string,
    Record<string, Record<string, string[]>>
  >;
  skipRoles?: Record<string, string>;
};

/** An account the repo config grants a role to, and where it comes from */
export type DefaultHolder = { address: string; source: string };

const checksum = (address: string) => utils.getAddress(address) as Address;

/**
 * Holders of the master role the repo config does not grant by default.
 * Defaults missing in the config are reported as warnings
 */
export const extraHolders = (
  report: Report,
  label: string,
  holders: string[],
  defaults: DefaultHolder[],
) => {
  for (const d of defaults) {
    if (!holders.some((h) => sameAddress(h, d.address))) {
      report.warn(
        `${label}: ${d.address} (${d.source}) is granted by the repo config, but the imported config does not list it`,
      );
    }
  }
  return holders.filter(
    (h) => !defaults.some((d) => sameAddress(d.address, h)),
  );
};

/** `{ address, roles }[]` entries grouped by address, in the order of appearance */
export const groupByAddress = <R extends string>(
  grants: { address: string; role: R }[],
) => {
  const grouped: { address: Address; roles: R[] }[] = [];
  for (const { address, role } of grants) {
    const entry = grouped.find((g) => sameAddress(g.address, address));
    if (entry) {
      if (!entry.roles.includes(role)) entry.roles.push(role);
    } else {
      grouped.push({ address: checksum(address), roles: [role] });
    }
  }
  return grouped;
};

const grantKeys = (
  grants: { address: string; roles: string[] }[] | undefined,
) =>
  (grants ?? []).flatMap(({ address, roles }) =>
    roles.map((role) => `${address.toLowerCase()}|${roleHashOf(role)}`),
  );

/** Plan of an `extraRoles` list, undefined when the config already matches */
export const planExtraRoles = (
  current: { address: string; roles: string[] }[] | undefined,
  desired: { address: Address; roles: string[] }[],
): PlanNode | undefined => {
  if (isSameValue(grantKeys(current), grantKeys(desired), true)) {
    return undefined;
  }
  if (!desired.length) return current ? planRemove : undefined;

  return planValue(
    desired,
    code.array(
      desired.map(({ address, roles }) =>
        code.object({
          address: code.address(address),
          roles: code.array(roles.map(code.str)),
        }),
      ),
    ),
  );
};

// ─── Function roles ──────────────────────────────────────────────────────────

export type FunctionRoleKind = keyof FunctionRolesConfig;

/** A single function-level grant, in its canonical form */
export type FunctionRoleGrant = {
  kind: FunctionRoleKind;
  role: string;
  target: string;
  fn: string;
  account: string;
};

const grantKey = (g: FunctionRoleGrant) =>
  [
    g.kind,
    roleHashOf(g.role),
    g.target.toLowerCase(),
    functionSelectorOf(g.fn),
    g.account.toLowerCase(),
  ].join('|');

const flatten = (
  kind: FunctionRoleKind,
  holders: FunctionRoleHolders | ExpectedRoles['granularOperatorRoles'],
): FunctionRoleGrant[] =>
  Object.entries(holders ?? {}).flatMap(([role, targets]) =>
    Object.entries(targets).flatMap(([target, functions]) =>
      Object.entries(functions).flatMap(([fn, accounts]) =>
        accounts.map((account) => ({ kind, role, target, fn, account })),
      ),
    ),
  );

const flattenConfig = (config: FunctionRolesConfig | undefined) => [
  ...flatten('permissions', config?.permissions),
  ...flatten('operators', config?.operators),
];

const toHolders = (grants: FunctionRoleGrant[]) => {
  const holders: FunctionRoleHolders = {};
  for (const { role, target, fn, account } of grants) {
    const targets = (holders[role] ??= {});
    const functions = (targets[checksum(target)] ??= {});
    (functions[fn] ??= []).push(checksum(account));
  }
  return holders;
};

const holdersCode = (holders: FunctionRoleHolders) =>
  `{ ${Object.entries(holders)
    .map(
      ([role, targets]) =>
        `${code.str(role)}: { ${Object.entries(targets)
          .map(
            ([target, functions]) =>
              `${code.str(target)}: { ${Object.entries(functions)
                .map(
                  ([fn, accounts]) =>
                    `${code.str(fn)}: ${code.array(
                      accounts.map(code.address),
                    )}`,
                )
                .join(', ')} }`,
          )
          .join(', ')} }`,
    )
    .join(', ')} }`;

/**
 * Plan of a `functionRoles` config: the granular roles of the config minus the
 * defaults. Undefined when the config already matches
 */
export const planFunctionRoles = (
  report: Report,
  label: string,
  current: FunctionRolesConfig | undefined,
  source: ExpectedRoles,
  defaults: (FunctionRoleGrant & { source: string })[] = [],
): PlanNode | undefined => {
  const sourceGrants = [
    ...flatten('permissions', source.granularPermissionRoles),
    ...flatten('operators', source.granularOperatorRoles),
  ];
  const sourceKeys = new Set(sourceGrants.map(grantKey));
  const defaultKeys = new Set(defaults.map(grantKey));

  for (const d of defaults) {
    if (!sourceKeys.has(grantKey(d))) {
      report.warn(
        `${label}: ${d.kind} ${d.role} ${d.fn} on ${d.target} to ${d.account} (${d.source}) is granted by the repo config, but the imported config does not list it`,
      );
    }
  }

  const desired = sourceGrants.filter((g) => !defaultKeys.has(grantKey(g)));

  if (
    isSameValue(
      flattenConfig(current).map(grantKey),
      desired.map(grantKey),
      true,
    )
  ) {
    return undefined;
  }
  if (!desired.length) return current ? planRemove : undefined;

  const value: FunctionRolesConfig = {};
  const permissions = desired.filter((g) => g.kind === 'permissions');
  const operators = desired.filter((g) => g.kind === 'operators');
  if (permissions.length) value.permissions = toHolders(permissions);
  if (operators.length) value.operators = toHolders(operators);

  return planValue(
    value,
    code.object({
      permissions: value.permissions && holdersCode(value.permissions),
      operators: value.operators && holdersCode(value.operators),
    }),
  );
};
