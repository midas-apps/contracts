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
import { isReference } from './references';
import { ExpectedRolesConfig } from './schema';

import {
  FunctionRoleHolders,
  functionSelectorOf,
  FunctionRolesConfig,
  roleHashOf,
} from '../../common/roles';

type Address = `0x${string}`;

/** Role holders of the imported config, without the delays (see `toHolderRoles`) */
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

/** Delay of each master role of the imported config, by role name or hash */
export type RoleDelays = Record<string, number>;

/** Path of each master role entry in the imported config, by role name or hash */
export type RolePaths = Record<string, string>;

type RoleEntry = { delay: number; holders: string[] };
type RolesLayer = NonNullable<ExpectedRolesConfig['v2']>;
type GranularKey = 'granularOperatorRoles' | 'granularPermissionRoles';

/** A role entry of the merged layers, with its path under the roles section */
type MergedEntry = RoleEntry & { path: string };
type MergedRoles = {
  masterRoles: Record<string, MergedEntry>;
  granularOperatorRoles: Record<
    string,
    Record<string, Record<string, MergedEntry>>
  >;
  granularPermissionRoles: Record<
    string,
    Record<string, Record<string, MergedEntry>>
  >;
  skipRoles: Record<string, string>;
};

/** The key of `record` that is the same role as `role` (a name or its hash) */
const sameRoleKey = (record: Record<string, unknown>, role: string) =>
  Object.keys(record).find((key) => roleHashOf(key) === roleHashOf(role));

/** The key of `record` that is the same target: addresses ignore the case */
const sameTargetKey = (record: Record<string, unknown>, target: string) =>
  Object.keys(record).find(
    (key) =>
      key === target ||
      (utils.isAddress(key) &&
        utils.isAddress(target) &&
        sameAddress(key, target)),
  );

/**
 * The roles of a v2 AccessControl: the base layer extended by `v2`.
 * - an entry of `v2` replaces the base entry of the same role as a whole
 *   (delay and holders); granular roles are merged per master role, target
 *   and function key
 * - an entry without holders stays: nobody holds the role
 * - skipped roles are those of both layers, but `v2` decides for a role both
 *   layers mention: expected in `v2` it is not skipped, skipped in `v2` it is
 *   not expected
 */
export const mergeRoleLayers = (roles: ExpectedRolesConfig): MergedRoles => {
  const { v2 = {}, ...base } = roles;
  const merged: MergedRoles = {
    masterRoles: {},
    granularOperatorRoles: {},
    granularPermissionRoles: {},
    skipRoles: {},
  };

  const layers: [string, RolesLayer][] = [
    ['', base],
    ['v2.', v2],
  ];
  for (const [prefix, layer] of layers) {
    for (const [role, entry] of Object.entries(layer.masterRoles ?? {})) {
      const key = sameRoleKey(merged.masterRoles, role) ?? role;
      merged.masterRoles[key] = {
        ...entry,
        path: `${prefix}masterRoles.${role}`,
      };
    }

    for (const kind of [
      'granularOperatorRoles',
      'granularPermissionRoles',
    ] as GranularKey[]) {
      for (const [role, targets] of Object.entries(layer[kind] ?? {})) {
        const roleKey = sameRoleKey(merged[kind], role) ?? role;
        const mergedTargets = (merged[kind][roleKey] ??= {});
        for (const [target, functions] of Object.entries(targets)) {
          const targetKey = sameTargetKey(mergedTargets, target) ?? target;
          const mergedFunctions = (mergedTargets[targetKey] ??= {});
          for (const [fn, entry] of Object.entries(functions)) {
            mergedFunctions[fn] = {
              ...entry,
              path: `${prefix}${kind}.${role}.${target}.${fn}`,
            };
          }
        }
      }
    }

    for (const [role, reason] of Object.entries(layer.skipRoles ?? {})) {
      merged.skipRoles[sameRoleKey(merged.skipRoles, role) ?? role] = reason;
    }
  }

  // `v2` decides for a role that one layer expects and the other skips
  for (const role of Object.keys(v2.masterRoles ?? {})) {
    const skipped = sameRoleKey(merged.skipRoles, role);
    if (skipped) delete merged.skipRoles[skipped];
  }
  for (const role of Object.keys(v2.skipRoles ?? {})) {
    const expected = sameRoleKey(merged.masterRoles, role);
    if (expected) delete merged.masterRoles[expected];
  }

  return merged;
};

/**
 * Splits the imported roles (the base layer extended by `v2`, see
 * `mergeRoleLayers`) into their holders and the delays of the master roles.
 * A holder is an address or, where `holderName` gives one, the symbolic form
 * the deploy config accepts for a contract not deployed yet; other unresolved
 * references are reported and left out. A granular role can't express a delay
 * other than the AccessControl default delay, and its targets and holders
 * must be addresses. `label` is the path of the roles section, `paths` the
 * one of each master role entry (in the layer it comes from)
 */
export const toHolderRoles = (
  report: Report,
  label: string,
  roles: ExpectedRolesConfig,
  defaultDelay: number,
  holderName: (reference: string) => string | undefined = () => undefined,
): { roles: ExpectedRoles; delays: RoleDelays; paths: RolePaths } => {
  const merged = mergeRoleLayers(roles);

  const holder = (path: string, value: string) => {
    if (!isReference(value)) return value;
    const name = holderName(value);
    if (!name)
      report.notSupported(
        path,
        `${value} is not in addresses.ts and has no symbolic form in the deploy config: not imported`,
      );
    return name;
  };
  const holdersOf = (path: string, values: string[]) =>
    values.flatMap((v, i) => holder(`${path}.holders.${i}`, v) ?? []);

  const delays: RoleDelays = {};
  const paths: RolePaths = {};
  const masterRoles = Object.fromEntries(
    Object.entries(merged.masterRoles).map(([role, entry]) => {
      delays[role] = entry.delay;
      paths[role] = `${label}.${entry.path}`;
      return [role, holdersOf(paths[role], entry.holders)];
    }),
  );

  const granular = (key: GranularKey) =>
    Object.fromEntries(
      Object.entries(merged[key]).map(([role, targets]) => [
        role,
        Object.fromEntries(
          Object.entries(targets).flatMap(([target, functions]) => {
            if (isReference(target)) {
              // one line per target: the paths of its entries share it
              const [first] = Object.values(functions);
              report.notSupported(
                `${label}.${first.path.slice(0, first.path.lastIndexOf('.'))}`,
                `${target} is not in addresses.ts and function role targets take an address only: not imported`,
              );
              return [];
            }
            return [
              [
                target,
                Object.fromEntries(
                  Object.entries(functions).map(([fn, entry]) => {
                    const path = `${label}.${entry.path}`;
                    if (entry.delay !== defaultDelay)
                      report.notSupported(
                        `${path}.delay`,
                        `${entry.delay} differs from the default delay (${defaultDelay}): function roles have no delay in the deploy config`,
                      );
                    return [
                      fn,
                      entry.holders.flatMap((h, i) => {
                        if (!isReference(h)) return [h];
                        report.notSupported(
                          `${path}.holders.${i}`,
                          `${h} is not in addresses.ts and function role holders take an address only: not imported`,
                        );
                        return [];
                      }),
                    ];
                  }),
                ),
              ],
            ];
          }),
        ),
      ]),
    );

  return {
    roles: {
      masterRoles,
      granularOperatorRoles: granular('granularOperatorRoles'),
      granularPermissionRoles: granular('granularPermissionRoles'),
      skipRoles: merged.skipRoles,
    },
    delays,
    paths,
  };
};

/**
 * An account the repo config grants a role to, and where it comes from. A
 * product vault also matches its vault type name (`name`), the form a holder
 * of a vault not deployed yet has
 */
export type DefaultHolder = { address?: string; name?: string; source: string };

const checksum = (address: string) => utils.getAddress(address) as Address;

/** Address, or vault type name of a contract not deployed yet */
const sameAccount = (a: string, b?: string) =>
  !!b && (sameAddress(a, b) || a === b);

/** Whether an account is the default holder, by address or vault type name */
export const isDefaultHolder = (holder: string, d: DefaultHolder) =>
  sameAccount(holder, d.address) || sameAccount(holder, d.name);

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
    if (!holders.some((h) => isDefaultHolder(h, d))) {
      report.warn(
        `${label}: ${d.address ?? d.name} (${
          d.source
        }) is granted by the repo config, but the imported config does not list it`,
      );
    }
  }
  return holders.filter((h) => !defaults.some((d) => isDefaultHolder(h, d)));
};

/** A role of an `extraRoles` entry: its name, with a delay when it has one */
export type ExtraRole<R extends string = string> = { role: R; delay?: number };

/**
 * `{ address, roles }[]` entries grouped by address (or vault type name), in
 * the order of appearance
 */
export const groupByAddress = <R extends string>(
  grants: ({ address: string } & ExtraRole<R>)[],
) => {
  const grouped: { address: string; roles: ExtraRole<R>[] }[] = [];
  for (const { address, role, delay } of grants) {
    const entry = grouped.find((g) => sameAccount(g.address, address));
    if (entry) {
      if (!entry.roles.some((r) => r.role === role))
        entry.roles.push({ role, delay });
    } else {
      grouped.push({
        address: address.startsWith('0x') ? checksum(address) : address,
        roles: [{ role, delay }],
      });
    }
  }
  return grouped;
};

const grantKeys = (
  grants: { address: string; roles: ExtraRole[] }[] | undefined,
) =>
  (grants ?? []).flatMap(({ address, roles }) =>
    roles.map(
      ({ role, delay }) =>
        `${address.toLowerCase()}|${roleHashOf(role)}|${delay ?? 0}`,
    ),
  );

/**
 * Plan of an `extraRoles` list, undefined when the config already matches. An
 * entry with a role delay lists its roles as `{ role, delay }`
 */
export const planExtraRoles = (
  current: { address: string; roles: ExtraRole[] }[] | undefined,
  desired: { address: string; roles: ExtraRole[] }[],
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
          address: address.startsWith('0x')
            ? code.address(address)
            : code.str(address),
          roles: code.array(
            roles.some((r) => r.delay)
              ? roles.map((r) =>
                  code.object({
                    role: code.str(r.role),
                    delay: code.num(r.delay ?? 0),
                  }),
                )
              : roles.map((r) => code.str(r.role)),
          ),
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
