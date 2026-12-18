import { HardhatRuntimeEnvironment } from 'hardhat/types';
import { Project } from 'ts-morph';

import path from 'path';

import {
  abort,
  applyPlan,
  code,
  duplicateJsonKeys,
  ensureGitClean,
  getObjectLiteral,
  lintAndFormatTs,
  planObject,
  PlanObject,
  planPath,
  planValue,
  readPastedJson,
  Report,
  reportZodIssues,
} from './common';
import {
  isReference,
  networkConfigSlots,
  resolveReferences,
} from './references';
import {
  DefaultHolder,
  extraHolders,
  groupByAddress,
  planExtraRoles,
  planFunctionRoles,
  ExpectedRoles,
  RoleDelays,
  RolePaths,
  toHolderRoles,
} from './roles';
import { networkConfigsSchema, NetworkConfig } from './schema';

import { chainIdToNetwork, Network } from '../../../../config';
import { midasAddressesPerNetwork } from '../../../../config/constants/addresses';
import { MidasTimelockManager__factory } from '../../../../typechain-types';
import {
  acAdminAddress,
  pauseAdminAddress,
  ptokenManagerAddress,
  roleHashOf,
  securityCouncilManagerDelay,
  timelockChallengerAddresses,
  timelockExecutorAddress,
} from '../../common/roles';
import { PAUSE_DELAY } from '../../common/types';
import { configsPerToken } from '../../configs';
import { networkDeploymentConfigs } from '../../configs/network-configs';

const CONFIG_PATH = 'scripts/deploy/configs/network-configs.ts';
const CONFIG_VAR = 'networkDeploymentConfigs';

/** Fields the network config types require when a section is created */
const requiredFields: Record<string, string[]> = {
  accessControl: ['defaultDelay'],
  pauseManager: ['unpauseDelay'],
  timelockManager: ['securityCouncil', 'maxPendingOperationsPerProposer'],
};

/**
 * Plans `extraRoles` / `functionRoles` from the expected network role
 * holders, without the ones the grant steps cover: the v2 network roles of
 * `grantV2NetworkRoles`, the AC admin of `grantDefaultAdminRole` and the
 * blacklist / greenlist operators granted to the token managers of the products
 */
const planNetworkRoles = (
  report: Report,
  label: string,
  chainId: number,
  network: Network,
  roles: ExpectedRoles,
  delays: RoleDelays,
  paths: RolePaths,
  defaultDelay: number,
  plan: PlanObject,
) => {
  const current = networkDeploymentConfigs[chainId];
  const timelockManager = midasAddressesPerNetwork[network]?.timelockManager;

  const tokenManagers = Object.entries(configsPerToken).flatMap(
    ([mToken, config]) => {
      const address =
        config?.networkConfigs?.[chainId]?.postDeploy?.grantRoles
          ?.tokenManagerAddress;
      return address
        ? [{ address, source: `${mToken} grantRoles.tokenManagerAddress` }]
        : [];
    },
  );

  const rootSafe: DefaultHolder[] = current?.safes?.rootSafe
    ? [{ address: current.safes.rootSafe, source: 'safes.rootSafe' }]
    : [];
  const nestedSafe: DefaultHolder[] = current?.safes?.nestedSafe
    ? [{ address: current.safes.nestedSafe, source: 'safes.nestedSafe' }]
    : [];

  const defaults: Record<string, DefaultHolder[]> = {
    [roleHashOf('PAUSE_ADMIN_ROLE')]: [
      { address: pauseAdminAddress, source: 'pause admin' },
    ],
    [roleHashOf('PAYMENT_TOKEN_MANAGER_ROLE')]: [
      { address: ptokenManagerAddress, source: 'payment token manager' },
    ],
    [roleHashOf('TIMELOCK_OPERATION_PAUSER_ROLE')]: [
      ...timelockChallengerAddresses.map((address) => ({
        address,
        source: 'timelock challenger',
      })),
      ...nestedSafe,
    ],
    [roleHashOf('SECURITY_COUNCIL_MANAGER_ROLE')]: rootSafe,
    [roleHashOf('BLACKLIST_OPERATOR_ROLE')]: tokenManagers,
    [roleHashOf('GREENLIST_OPERATOR_ROLE')]: tokenManagers,
    [roleHashOf('DEFAULT_ADMIN_ROLE')]: current?.grantDefaultAdminRole
      ? [
          {
            address:
              current.grantDefaultAdminRole.acAdminAddress ?? acAdminAddress,
            source: 'grantDefaultAdminRole',
          },
        ]
      : [],
  };

  const extra: { address: string; role: string }[] = [];
  for (const [role, holders] of Object.entries(roles.masterRoles ?? {})) {
    const roleLabel = paths[role] ?? `${label}.masterRoles.${role}`;
    // the security council manager delay is set by `grantV2NetworkRoles`
    const isGrantDelay =
      roleHashOf(role) === roleHashOf('SECURITY_COUNCIL_MANAGER_ROLE') &&
      delays[role] === securityCouncilManagerDelay;
    if (
      delays[role] !== undefined &&
      delays[role] !== defaultDelay &&
      !isGrantDelay
    ) {
      report.notSupported(
        `${roleLabel}.delay`,
        `${delays[role]} differs from the default delay (${defaultDelay}): network extraRoles have no delay`,
      );
    }
    for (const address of extraHolders(
      report,
      roleLabel,
      holders,
      defaults[roleHashOf(role)] ?? [],
    )) {
      extra.push({ address, role });
    }
  }

  const extraRoles = planExtraRoles(
    current?.extraRoles?.map(({ address, roles }) => ({
      address,
      roles: roles.map((role) => ({ role })),
    })),
    groupByAddress(extra),
  );
  if (extraRoles) plan.props.extraRoles = extraRoles;

  const functionRoles = planFunctionRoles(
    report,
    label,
    current?.functionRoles,
    roles,
    timelockManager
      ? [
          {
            kind: 'permissions',
            role: 'DEFAULT_ADMIN_ROLE',
            target: timelockManager,
            fn: MidasTimelockManager__factory.createInterface().getSighash(
              'executeTimelockOperation',
            ),
            account: timelockExecutorAddress,
            source: 'timelock executor',
          },
        ]
      : [],
  );
  if (functionRoles) plan.props.functionRoles = functionRoles;
};

/** The JS number of a uint string, reported when it is not a safe integer */
const toNumber = (report: Report, label: string, value: string) => {
  const number = Number(value);
  if (!Number.isSafeInteger(number)) {
    report.error(label, `${value} is too large for the config (number)`);
  }
  return number;
};

const planNetwork = (
  report: Report,
  chainId: string,
  network: Network,
  source: NetworkConfig,
) => {
  const plan = planObject();
  const current = networkDeploymentConfigs[Number(chainId)];
  const label = chainId;

  // registry references (`timelockManager`) of deployed contracts are
  // replaced with their addresses; the network config has no symbolic form
  // for the others, which are reported
  const { value: resolved, unresolved } = resolveReferences(
    source,
    networkConfigSlots,
    midasAddressesPerNetwork[network],
  );
  // roles are reported by `toHolderRoles`
  for (const { path: refPath, reference } of unresolved.filter(
    (u) => !u.path.startsWith('expectedRoles.'),
  )) {
    report.notSupported(
      `${label}.${refPath}`,
      `${reference} is not in addresses.ts on ${network}: not imported`,
    );
  }
  const { expectedRoles, acConfig, pauseManagerConfig, timelockManagerConfig } =
    resolved;
  const defaultDelay =
    acConfig?.defaultDelay !== undefined
      ? Number(acConfig.defaultDelay)
      : current?.accessControl?.defaultDelay ?? 0;

  if (acConfig?.defaultDelay !== undefined) {
    const value = toNumber(
      report,
      `${label}.acConfig.defaultDelay`,
      acConfig.defaultDelay,
    );
    planPath(plan, 'accessControl').props.defaultDelay = planValue(
      value,
      code.num(value),
    );
  }
  // the import is v2 only: the roles of a v2 AccessControl, the base ones
  // extended by `expectedRoles.v2`
  if (expectedRoles) {
    const rolesLabel = `${label}.expectedRoles`;
    const withoutReferences = toHolderRoles(
      report,
      rolesLabel,
      expectedRoles,
      defaultDelay,
    );
    planNetworkRoles(
      report,
      rolesLabel,
      Number(chainId),
      network,
      withoutReferences.roles,
      withoutReferences.delays,
      withoutReferences.paths,
      defaultDelay,
      plan,
    );
  }

  if (pauseManagerConfig) {
    const { pauseDelay, unpauseDelay, globalPaused } = pauseManagerConfig;

    if (pauseDelay !== undefined && pauseDelay !== String(PAUSE_DELAY)) {
      report.notSupported(
        `${label}.pauseManagerConfig.pauseDelay`,
        `${pauseDelay} differs from PAUSE_DELAY (${PAUSE_DELAY}): the pause delay is the same for all the networks and not configurable`,
      );
    }
    if (unpauseDelay !== undefined) {
      const value = toNumber(
        report,
        `${label}.pauseManagerConfig.unpauseDelay`,
        unpauseDelay,
      );
      planPath(plan, 'pauseManager').props.unpauseDelay = planValue(
        value,
        code.num(value),
      );
    }
    if (globalPaused === 'true') {
      report.notSupported(
        `${label}.pauseManagerConfig.globalPaused`,
        'global pause is not supported',
      );
    }
  }

  if (timelockManagerConfig) {
    const { maxPendingOperationsPerProposer, securityCouncil } =
      timelockManagerConfig;

    if (maxPendingOperationsPerProposer !== undefined) {
      const value = toNumber(
        report,
        `${label}.timelockManagerConfig.maxPendingOperationsPerProposer`,
        maxPendingOperationsPerProposer,
      );
      planPath(plan, 'timelockManager').props.maxPendingOperationsPerProposer =
        planValue(value, code.num(value));
    }
    // a partial council would be wrong: not imported when a member is unresolved
    if (securityCouncil !== undefined && !securityCouncil.some(isReference)) {
      planPath(plan, 'timelockManager').props.securityCouncil = planValue(
        securityCouncil,
        code.array(securityCouncil.map(code.address)),
        true,
      );
    }
  }

  for (const [section, fields] of Object.entries(requiredFields)) {
    const sectionPlan = plan.props[section] as PlanObject | undefined;
    if (!sectionPlan || current?.[section as keyof typeof current]) continue;

    const missing = fields.filter((f) => !sectionPlan.props[f]);
    if (missing.length) {
      report.error(
        label,
        `${section} does not exist for ${network} and cannot be created: ${missing.join(
          ', ',
        )} missing in the config`,
      );
    }
  }

  return { plan, current };
};

/**
 * Imports v2 network configs (`{ "<chainId>": { ... } }`) into
 * `network-configs.ts`
 */
export const importNetworkConfig = async (hre: HardhatRuntimeEnvironment) => {
  const root = hre.config.paths.root;
  // explicitly typed for the `never` narrowing of printErrorsAndAbort
  const report: Report = new Report();

  const { text, data } = await readPastedJson(
    'network (`{ "<chainId>": { expectedRoles, acConfig, pauseManagerConfig, timelockManagerConfig } }`)',
  );

  for (const duplicate of duplicateJsonKeys(text)) {
    report.error(duplicate, 'duplicate key');
  }

  const sectionKeys = [
    'expectedRoles',
    'acConfig',
    'pauseManagerConfig',
    'timelockManagerConfig',
  ];
  if (
    data &&
    typeof data === 'object' &&
    Object.keys(data).some((key) => sectionKeys.includes(key))
  ) {
    abort(
      'The config is a bare network entry, paste it under its chain id: { "<chainId>": { ... } }',
    );
  }

  const parsed = networkConfigsSchema.safeParse(data);
  if (!parsed.success) {
    reportZodIssues(report, parsed.error);
    report.printErrorsAndAbort();
  }

  const entries = Object.entries(parsed.data);
  if (!entries.length) {
    report.error('(root)', 'no network configs');
  }

  const plans = entries.flatMap(([chainId, source]) => {
    const network = chainIdToNetwork[Number(chainId)];
    if (!network) {
      report.error(chainId, 'not a known network chain id');
      return [];
    }
    return [
      { chainId, network, ...planNetwork(report, chainId, network, source) },
    ];
  });

  if (report.errors.length) report.printErrorsAndAbort();

  const configPath = path.join(root, CONFIG_PATH);
  ensureGitClean(root, configPath);

  const file = new Project().addSourceFileAtPath(configPath);
  const configObject = getObjectLiteral(
    file.getVariableDeclarationOrThrow(CONFIG_VAR).getInitializer(),
    CONFIG_VAR,
  );

  try {
    for (const { network, plan, current } of plans) {
      console.log(`\nImporting the network config of ${network}`);
      const key = `[chainIds.${network}]`;
      applyPlan(
        configObject,
        planObject({ [key]: plan }),
        { [key]: current },
        '',
        report,
      );
    }
  } catch (e) {
    report.error('update', e instanceof Error ? e.message : String(e));
    report.printErrorsAndAbort();
  }

  if (report.changes.length) {
    file.saveSync();
    try {
      lintAndFormatTs(configPath);
    } catch {
      report.warn(`prettier/eslint failed on ${CONFIG_PATH}, check the file`);
    }
  }

  report.printSummary(CONFIG_PATH);
};
