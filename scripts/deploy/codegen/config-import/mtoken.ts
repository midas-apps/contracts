import { BigNumber, constants } from 'ethers';
import { HardhatRuntimeEnvironment } from 'hardhat/types';
import { ObjectLiteralExpression, Project } from 'ts-morph';

import path from 'path';

import {
  abort,
  applyPlan,
  code,
  duplicateJsonKeys,
  ensureGitClean,
  ensureImports,
  getArrayLiteral,
  getObjectLiteral,
  getPropertyAssignment,
  isSameValue,
  isZeroAddress,
  lintAndFormatTs,
  PlanNode,
  planObject,
  PlanObject,
  planPath,
  planRemove,
  PlanValue,
  planValue,
  readPastedJson,
  Report,
  reportZodIssues,
  sameAddress,
} from './common';
import {
  isReference,
  paymentTokenReference,
  resolveReferences,
  tokenConfigSlots,
  vaultReference,
} from './references';
import {
  DefaultHolder,
  ExtraRole,
  extraHolders,
  groupByAddress,
  isDefaultHolder,
  planExtraRoles,
  planFunctionRoles,
  ExpectedRoles,
  RoleDelays,
  RolePaths,
  toHolderRoles,
} from './roles';
import {
  chainConfigSchema,
  DV_KEYS,
  RV_KEYS,
  ChainConfig,
  DvConfig,
  RvConfig,
} from './schema';

import {
  chainIdToNetwork,
  MTokenName,
  Network,
  PaymentTokenName,
} from '../../../../config';
import {
  MidasAddresses,
  midasAddressesPerNetwork,
  networkUptimeFeeds,
  sanctionListContracts,
  TokenAddresses,
  toV2VaultKey,
  V2VaultType,
  v2VaultTypes,
} from '../../../../config/constants/addresses';
import { mTokensMetadata } from '../../../../helpers/mtokens-metadata';
import {
  getRolesForToken,
  getRolesNamesForToken,
} from '../../../../helpers/roles';
import { isMTokenName } from '../../../../helpers/utils';
import { NO_DELAY } from '../../common/delays';
import { GrantAllTokenRolesConfig } from '../../common/roles';
import {
  DeploymentConfig,
  MTOKEN_FUNCTION_SELECTORS,
  VAULT_FUNCTION_SELECTORS,
} from '../../common/types';
import { configsPerToken } from '../../configs';
import { networkDeploymentConfigs } from '../../configs/network-configs';

// eslint-disable-next-line @typescript-eslint/no-explicit-any
type Loose = Record<string, any>;

type TokenRoles = ReturnType<typeof getRolesForToken>;

type ConfigVault = {
  label: string;
  type: V2VaultType;
  /** undefined while the vault is not deployed */
  address?: string;
  settings: DvConfig & RvConfig;
  pausedFunctions?: Record<string, boolean>;
};

type Ctx = {
  report: Report;
  mToken: MTokenName;
  chainId: number;
  network: Network;
  addresses: MidasAddresses;
  tokenAddresses: TokenAddresses;
  config: DeploymentConfig;
  /** evaluated `networkConfigs[chainId]` of the product */
  current: Loose | undefined;
  /** v2 vault types the config has a section for, deployed or not */
  configVaultTypes: Set<V2VaultType>;
  /** default delay of the network AccessControl */
  defaultDelay: number;
};

/** deploy config section of each v2 vault type */
const sectionKeys: Record<V2VaultType, string> = {
  depositVault: 'dv',
  depositVaultUstb: 'dvUstb',
  depositVaultAave: 'dvAave',
  depositVaultMorpho: 'dvMorpho',
  depositVaultMToken: 'dvMToken',
  depositVaultUsyc: 'dvUsyc',
  depositVaultUsdy: 'dvUsdy',
  redemptionVault: 'rv',
  redemptionVaultUstb: 'rvUstb',
  redemptionVaultAave: 'rvAave',
  redemptionVaultMorpho: 'rvMorpho',
  redemptionVaultMToken: 'rvMToken',
  redemptionVaultUsyc: 'rvUsyc',
  redemptionVaultUsdy: 'rvUsdy',
};

const sectionTypes: Record<V2VaultType, string> = {
  depositVault: 'REGULAR',
  depositVaultUstb: 'USTB',
  depositVaultAave: 'AAVE',
  depositVaultMorpho: 'MORPHO',
  depositVaultMToken: 'MTOKEN',
  depositVaultUsyc: 'USYC',
  depositVaultUsdy: 'USDY',
  redemptionVault: 'REGULAR',
  redemptionVaultUstb: 'USTB',
  redemptionVaultAave: 'AAVE',
  redemptionVaultMorpho: 'MORPHO',
  redemptionVaultMToken: 'MTOKEN',
  redemptionVaultUsyc: 'USYC',
  redemptionVaultUsdy: 'USDY',
};

/** fields the deploy config types require when a section is created */
const requiredSectionFields: Partial<Record<V2VaultType, string[]>> = {
  depositVaultMToken: ['mTokenDepositVault'],
  redemptionVaultMToken: ['redemptionVault'],
  redemptionVaultUstb: ['ustbRedemption'],
};

/** selector → function name of `postDeploy.pauseFunctions` */
const functionNamesBySelector = (selectors: Partial<Record<string, string>>) =>
  Object.fromEntries(
    Object.entries(selectors).map(([name, sel]) => [sel!.toLowerCase(), name]),
  );

const vaultFunctionNames = functionNamesBySelector(VAULT_FUNCTION_SELECTORS);
const mTokenFunctionNames = functionNamesBySelector(MTOKEN_FUNCTION_SELECTORS);

/** Sets `postDeploy.pauseFunctions[key]` to the paused functions of the config */
const planPausedFunctions = (
  ctx: Ctx,
  networkPlan: PlanObject,
  key: string,
  pausedFunctions: Record<string, boolean>,
  namesBySelector: Record<string, string>,
  label: string,
) => {
  const names: string[] = [];
  for (const [selector, isPaused] of Object.entries(pausedFunctions)) {
    if (!isPaused) continue;
    const name = namesBySelector[selector.toLowerCase()];
    if (name) names.push(name);
    else
      ctx.report.notSupported(
        `${label}.${selector}`,
        'paused function is not a pausable function of postDeploy.pauseFunctions',
      );
  }

  const pauseFunctions = () =>
    planPath(networkPlan, 'postDeploy', 'pauseFunctions');
  if (names.length) {
    pauseFunctions().props[key] = planValue(
      names,
      code.array(names.map(code.str)),
      true,
    );
  } else if (ctx.current?.postDeploy?.pauseFunctions?.[key]) {
    pauseFunctions().props[key] = planRemove;
  }
};

/**
 * Sets `postDeploy.pauseContracts` from the paused flags of the config
 * (vault type or `token` → paused); other entries are kept
 */
const planPauseContracts = (
  ctx: Ctx,
  networkPlan: PlanObject,
  paused: Map<string, boolean>,
) => {
  if (!paused.size) return;

  const current = ctx.current?.postDeploy?.pauseContracts as
    | string[]
    | undefined;
  const currentList = current ?? [];
  const list = [
    ...currentList.filter((t) => paused.get(t) !== false),
    ...[...paused.entries()]
      .filter(([t, isPaused]) => isPaused && !currentList.includes(t))
      .map(([t]) => t),
  ];

  const postDeploy = planPath(networkPlan, 'postDeploy');
  if (list.length) {
    postDeploy.props.pauseContracts = planValue(
      list,
      code.array(list.map(code.str)),
      true,
    );
  } else if (current) {
    postDeploy.props.pauseContracts = planRemove;
  }
};

const isDepositVault = (type: string) => type.startsWith('depositVault');

/** values that match the defaults of the repo configs */
const isDefaultValue = (value: unknown) =>
  value === undefined ||
  value === 'false' ||
  value === '0' ||
  (typeof value === 'string' && /^0x0{40}$/i.test(value)) ||
  (typeof value === 'object' &&
    value !== null &&
    Object.keys(value).length === 0);

// ─── Resolvers ───────────────────────────────────────────────────────────────

const paymentTokenName = (ctx: Ctx, address: string, label: string) => {
  // a payment token not in addresses.ts yet, named by its reference
  if (isReference(address)) {
    const name = paymentTokenReference(address);
    if (name) {
      ctx.report.warn(
        `${label}: ${name} is not a payment token of ${ctx.network} in addresses.ts yet, add it before the deployment`,
      );
    } else {
      ctx.report.error(
        label,
        `${address} is not in addresses.ts on ${ctx.network}, nor a paymentTokens.<name>.token reference`,
      );
    }
    return name;
  }
  const names = Object.entries(ctx.addresses.paymentTokens ?? {})
    .filter(([, value]) => sameAddress(value?.token, address))
    .map(([name]) => name as PaymentTokenName);

  if (!names.length) {
    ctx.report.error(
      label,
      `payment token ${address} is not in addresses.ts paymentTokens of ${ctx.network}`,
    );
    return undefined;
  }
  if (names.length > 1) {
    ctx.report.warn(
      `${label}: ${address} is listed as several payment tokens (${names.join(
        ', ',
      )}), ${names[0]} is used`,
    );
  }
  return names[0];
};

const v2VaultAddress = (tokenAddresses: TokenAddresses, type: V2VaultType) =>
  tokenAddresses[toV2VaultKey(type)];

/** v2 vault type of the product vault at `address` */
const productVaultType = (ctx: Ctx, address: string) =>
  v2VaultTypes.find((type) =>
    sameAddress(v2VaultAddress(ctx.tokenAddresses, type), address),
  );

/** v2 redemption vault of any product of the network */
const findRedemptionVault = (ctx: Ctx, address: string) => {
  for (const [mToken, tokenAddresses] of Object.entries(ctx.addresses)) {
    if (!isMTokenName(mToken) || !tokenAddresses) continue;
    for (const type of v2VaultTypes) {
      if (isDepositVault(type)) continue;
      if (
        sameAddress(
          v2VaultAddress(tokenAddresses as TokenAddresses, type),
          address,
        )
      ) {
        return { mToken, redemptionVaultType: type };
      }
    }
  }
  return undefined;
};

// ─── Vaults ──────────────────────────────────────────────────────────────────

/**
 * v2 vaults of the config, one per registry key section. A vault does not
 * need to be in addresses.ts yet: its address is not used by the import
 */
const collectVaults = (ctx: Ctx, cfg: ChainConfig): ConfigVault[] => {
  const vaults: ConfigVault[] = [];
  const { report } = ctx;

  for (const key of [...DV_KEYS, ...RV_KEYS]) {
    const settings = cfg[key];
    const pausedFunctions = cfg.pausedFunctions?.[key];
    if (!settings && !pausedFunctions) continue;

    if (!key.endsWith('V2')) {
      report.notSupported(key, 'v1 vault sections are not imported');
      continue;
    }

    const type = key.replace(/V2$/, '') as V2VaultType;
    if (type.endsWith('Usyc') || type.endsWith('Usdy')) {
      report.notSupported(key, `${type} vaults are not supported`);
      continue;
    }

    const address = ctx.tokenAddresses[key as keyof TokenAddresses];
    if (typeof address !== 'string') {
      report.warn(
        `${key}: ${ctx.mToken} ${key} is not in addresses.ts on ${ctx.network} yet, imported for its deployment`,
      );
    }
    vaults.push({
      label: key,
      type,
      address: typeof address === 'string' ? address : undefined,
      settings: settings ?? {},
      pausedFunctions,
    });
  }

  return vaults;
};

/**
 * The symbolic form of a reference to a v2 vault of the product, its vault
 * type name (`redemptionVault`); `sides` restricts the vault types accepted
 */
const ownVaultName = (
  ctx: Ctx,
  reference: string,
  sides: ('deposit' | 'redemption')[] = ['deposit', 'redemption'],
) => {
  const vault = vaultReference(reference);
  if (!vault || vault.mToken !== ctx.mToken) return undefined;
  return sides.some((side) => vault.type.startsWith(`${side}Vault`))
    ? vault.type
    : undefined;
};

/** Reports a reference that has no symbolic form in the deploy config */
const unsupportedReference = (ctx: Ctx, path: string, reference: string) =>
  ctx.report.notSupported(
    path,
    `${reference} is not in addresses.ts on ${ctx.network} and has no symbolic form here in the deploy config: not imported`,
  );

type ByType<T> = Map<
  string,
  { value: T; code: (current?: ObjectLiteralExpression) => string }
>;

/**
 * Value of an array of `{ type, ... }` entries with the entries of the
 * updated types replaced, the others kept as they are in the source
 */
const typeKeyedArray = (
  current: Loose[] | undefined,
  updates: ByType<Loose>,
  label: string,
): PlanValue => {
  const types = (current ?? []).map((e) => e.type);
  if (new Set(types).size !== types.length) {
    throw new Error(`${label} has several entries of the same type`);
  }

  const merged = [
    ...(current ?? []).map((e) => updates.get(e.type)?.value ?? e),
    ...[...updates.entries()]
      .filter(([type]) => !types.includes(type))
      .map(([, u]) => u.value),
  ];

  return planValue(merged, (node) => {
    const elements = current
      ? getArrayLiteral(node, label, current.length).getElements()
      : [];
    const items = (current ?? []).map((e, i) => {
      const update = updates.get(e.type);
      return update && !isSameValue(e, update.value)
        ? update.code(getObjectLiteral(elements[i], `${label}[${i}]`))
        : elements[i].getText();
    });
    for (const [type, update] of updates) {
      if (!types.includes(type)) items.push(update.code());
    }
    return code.array(items);
  });
};

const sameSet = (a: string[], b: string[]) =>
  isSameValue(a, b, true) && a.length === b.length;

/** Builds the plan of the vault settings */
const planVaults = (
  ctx: Ctx,
  vaults: ConfigVault[],
  networkPlan: PlanObject,
  pausedContracts: Map<string, boolean>,
) => {
  const { report, current } = ctx;
  const postDeploy = () => planPath(networkPlan, 'postDeploy');

  const paymentTokens: ByType<Loose> = new Map();
  const aaveConfigs: ByType<Loose> = new Map();
  const morphoConfigs: ByType<Loose> = new Map();

  for (const vault of vaults) {
    const { label, type, settings } = vault;
    const handled = new Set<string>();
    const take = <K extends keyof ConfigVault['settings']>(key: K) => {
      handled.add(key);
      return settings[key];
    };
    const sectionKey = sectionKeys[type];
    // only v2 configs are imported: a v1 section left under the key is of
    // no use and is replaced by the v2 one, as if the key had no section
    const existingSection = current?.[sectionKey] as Loose | undefined;
    const isV1Section = !!existingSection && existingSection.version !== 'v2';
    const currentSection = isV1Section ? undefined : existingSection;

    const section = planPath(networkPlan, sectionKey);
    if (isV1Section) {
      section.replace = true;
      report.warn(
        `${label}: networkConfigs.${sectionKey} is a v1 config, replaced by the v2 one`,
      );
    }
    const set = (key: string, value: unknown, valueCode: string) => {
      section.props[key] = planValue(value, valueCode);
    };
    /** A setting that takes an address only: an unresolved reference is reported */
    const addressOnly = <K extends keyof ConfigVault['settings']>(key: K) => {
      const value = take(key);
      if (!isReference(value)) return value;
      unsupportedReference(ctx, `${label}.${String(key)}`, value);
      return undefined;
    };
    const units = (key: string, value: string | undefined, decimals = 2) => {
      if (value !== undefined) set(key, value, code.units(value, decimals));
    };
    const address = (key: string, value: string | undefined) => {
      if (value !== undefined) set(key, value, code.address(value));
    };
    const bool = (key: string, value: 'true' | 'false' | undefined) => {
      if (value !== undefined) set(key, value === 'true', String(value));
    };

    // not a deployment setting, nothing to import
    take('skipAttestation');

    set('version', 'v2', code.str('v2'));
    if (!currentSection || currentSection.type !== undefined) {
      set('type', sectionTypes[type], code.str(sectionTypes[type]));
    }

    const tokensReceiver = take('tokensReceiver');
    // a redemption vault of the product not deployed yet: its type name,
    // which only the deposit vault configs accept
    const receiverName =
      isReference(tokensReceiver) && isDepositVault(type)
        ? ownVaultName(ctx, tokensReceiver, ['redemption'])
        : undefined;
    if (receiverName) {
      set('tokensReceiver', receiverName, code.str(receiverName));
    } else if (isReference(tokensReceiver)) {
      unsupportedReference(ctx, `${label}.tokensReceiver`, tokensReceiver);
    } else if (tokensReceiver) {
      const currentReceiver = currentSection?.tokensReceiver as
        | string
        | undefined;
      const resolved =
        currentReceiver && !currentReceiver.startsWith('0x')
          ? v2VaultAddress(ctx.tokenAddresses, currentReceiver as V2VaultType)
          : currentReceiver;
      if (!sameAddress(resolved, tokensReceiver)) {
        address('tokensReceiver', tokensReceiver);
      }
    }

    const sanctionsList = addressOnly('sanctionsList');
    if (sanctionsList) {
      if (isZeroAddress(sanctionsList)) {
        bool('enableSanctionsList', 'false');
      } else if (
        sameAddress(sanctionListContracts[ctx.chainId], sanctionsList)
      ) {
        bool('enableSanctionsList', 'true');
      } else {
        report.error(
          `${label}.sanctionsList`,
          `${sanctionsList} is neither zero nor the ${
            ctx.network
          } sanctions list in addresses.ts (${
            sanctionListContracts[ctx.chainId] ?? 'not set'
          })`,
        );
      }
    }

    units('variationTolerance', take('variationTolerance'));
    units('minAmount', take('minAmount'), 18);
    units('minInstantFee', take('minInstantFee'));
    units('maxInstantFee', take('maxInstantFee'));
    units('maxInstantShare', take('maxInstantShare'));
    bool('sequentialRequestProcessing', take('sequentialRequestProcessing'));

    if (isDepositVault(type)) {
      units('instantFee', take('instantFee'));
      units(
        'minMTokenAmountForFirstDeposit',
        take('minMTokenAmountForFirstDeposit'),
        18,
      );
      units('maxAmountPerRequest', take('maxAmountPerRequest'), 18);
    } else {
      units('instantFee', take('instantRedeemFee'));
      address('requestRedeemer', addressOnly('requestRedeemer'));
    }

    if (type === 'depositVaultMToken') {
      address('mTokenDepositVault', addressOnly('mTokenDepositVault'));
    }
    if (type === 'redemptionVaultMToken') {
      address('redemptionVault', addressOnly('redemptionVault'));
    }

    // loan config (deploy-time only, not synced)
    if (!isDepositVault(type)) {
      const loan = {
        loanLp: take('loanLp'),
        loanRepaymentAddress: take('loanRepaymentAddress'),
        loanSwapperVault: take('loanSwapperVault'),
        loanApr: take('loanApr'),
      };
      const given = Object.values(loan).filter((v) => v !== undefined);
      // a swapper vault not deployed yet is written as `{ mToken, redemptionVaultType }`
      const swapperReference =
        loan.loanSwapperVault && isReference(loan.loanSwapperVault)
          ? vaultReference(loan.loanSwapperVault)
          : undefined;
      const unsupportedLoan = (
        ['loanLp', 'loanRepaymentAddress', 'loanSwapperVault'] as const
      ).filter(
        (key) =>
          isReference(loan[key]) &&
          !(
            key === 'loanSwapperVault' &&
            swapperReference?.type.startsWith('redemptionVault')
          ),
      );

      if (unsupportedLoan.length) {
        for (const key of unsupportedLoan)
          unsupportedReference(ctx, `${label}.${key}`, loan[key]!);
      } else if (given.length && given.length < 4) {
        report.error(
          label,
          'loanLp, loanRepaymentAddress, loanSwapperVault and loanApr must be set together',
        );
      } else if (given.length && given.every(isDefaultValue)) {
        if (currentSection?.loanConfig) section.props.loanConfig = planRemove;
      } else if (given.length) {
        const swapper = swapperReference
          ? {
              mToken: swapperReference.mToken,
              redemptionVaultType: swapperReference.type,
            }
          : findRedemptionVault(ctx, loan.loanSwapperVault!);
        if (!swapper) {
          report.error(
            `${label}.loanSwapperVault`,
            `${loan.loanSwapperVault} is not a v2 redemption vault of ${ctx.network} in addresses.ts`,
          );
        } else {
          const loanConfig = planPath(section, 'loanConfig');
          loanConfig.props.loanLp = planValue(
            loan.loanLp,
            code.address(loan.loanLp!),
          );
          loanConfig.props.loanRepaymentAddress = planValue(
            loan.loanRepaymentAddress,
            code.address(loan.loanRepaymentAddress!),
          );
          loanConfig.props.loanApr = planValue(
            loan.loanApr,
            code.units(loan.loanApr!, 2),
          );
          loanConfig.props.loanSwapperVault = planValue(
            swapper,
            code.object({
              mToken: code.str(swapper.mToken),
              redemptionVaultType: code.str(swapper.redemptionVaultType),
            }),
          );
        }
      }
    }

    // ── post deploy ──

    const greenlistEnabled = take('greenlistEnabled');
    if (greenlistEnabled !== undefined) {
      planPath(networkPlan, 'postDeploy', 'greenlist').props[type] = planValue(
        greenlistEnabled === 'true',
        greenlistEnabled,
      );
    }

    const preferLoanLiquidity = take('preferLoanLiquidity');
    if (preferLoanLiquidity !== undefined) {
      planPath(networkPlan, 'postDeploy', 'preferLoanLiquidity').props[type] =
        planValue(preferLoanLiquidity === 'true', preferLoanLiquidity);
    }

    const instantLimits = take('instantLimits');
    if (instantLimits !== undefined) {
      const windows = Object.entries(instantLimits)
        .sort(([a], [b]) => BigNumber.from(a).sub(b).toNumber())
        .map(([window, limit]) => ({ window, limit }));
      planPath(networkPlan, 'postDeploy', 'instantLimits').props[type] =
        planValue(
          windows,
          code.array(
            windows.map((w) =>
              code.object({
                window: code.num(w.window),
                limit: code.units(w.limit, 18),
              }),
            ),
          ),
          true,
        );
    }

    const tokens = take('paymentTokens');
    if (tokens !== undefined) {
      const names = tokens
        .map((t, i) => paymentTokenName(ctx, t, `${label}.paymentTokens[${i}]`))
        .filter((n): n is PaymentTokenName => !!n);

      const prev = (
        current?.postDeploy?.addPaymentTokens?.vaults as Loose[] | undefined
      )?.find((v) => v.type === type);
      const prevTokens = (prev?.paymentTokens ?? []) as Loose[];
      const prevNames = prevTokens.map((t) => t.token as string);

      paymentTokens.set(type, {
        value: sameSet(prevNames, names)
          ? prev!
          : {
              type,
              paymentTokens: names.map(
                (n) => prevTokens.find((t) => t.token === n) ?? { token: n },
              ),
            },
        code: (node) => {
          const prevArray = node
            ? getArrayLiteral(
                getPropertyAssignment(
                  node,
                  'paymentTokens',
                  `${label}.paymentTokens`,
                )?.getInitializer(),
                `addPaymentTokens ${type}`,
                prevTokens.length,
              )
            : undefined;
          // the source of kept tokens is reused (allowance, fee, ...)
          const tokensCode = code.array(
            names.map((n) => {
              const i = prevNames.indexOf(n);
              return i >= 0 && prevArray
                ? prevArray.getElements()[i].getText()
                : code.object({ token: code.str(n) });
            }),
          );

          if (!node || !prevArray) {
            return code.object({
              type: code.str(type),
              paymentTokens: tokensCode,
            });
          }

          // only the token list of the existing entry is replaced
          const text = node.getText();
          const start = prevArray.getStart() - node.getStart();
          const end = prevArray.getEnd() - node.getStart();
          return text.slice(0, start) + tokensCode + text.slice(end);
        },
      });
    }

    // aave / morpho / mToken / USTB vault settings
    const aavePools = take('aavePools');
    const morphoVaults = take('morphoVaults');
    const aaveDepositsEnabled = take('aaveDepositsEnabled');
    const morphoDepositsEnabled = take('morphoDepositsEnabled');
    const autoInvestFallbackEnabled = take('autoInvestFallbackEnabled');
    const mTokenDepositsEnabled = take('mTokenDepositsEnabled');
    const ustbDepositsEnabled = take('ustbDepositsEnabled');

    const isAave = type.endsWith('Aave');
    const isMorpho = type.endsWith('Morpho');

    const protocolConfig = (
      configs: ByType<Loose>,
      configKey: 'setAaveConfig' | 'setMorphoConfig',
      listKey: 'pools' | 'vaults',
      targetKey: 'aavePool' | 'morphoVault',
      targets: Record<string, string> | undefined,
      depositsEnabled: 'true' | 'false' | undefined,
    ) => {
      const prev = (
        current?.postDeploy?.[configKey] as Loose[] | undefined
      )?.find((v) => v.type === type);
      const unresolvedTargets = Object.entries(targets ?? {}).filter(
        ([, target]) => isReference(target),
      );
      for (const [token, target] of unresolvedTargets) {
        unsupportedReference(ctx, `${label}.${listKey}.${token}`, target);
      }
      // a partial list would replace the current one: the list is not
      // imported when a target is unresolved
      if (unresolvedTargets.length) {
        report.notSupported(
          `${label}.${listKey}`,
          'has targets that are not in addresses.ts: the list is not imported',
        );
      }
      const list =
        targets && !unresolvedTargets.length
          ? Object.entries(targets)
              .map(([token, target]) => ({
                token: paymentTokenName(ctx, token, `${label}.${listKey}`),
                [targetKey]: target,
              }))
              .filter((e) => !!e.token)
          : undefined;
      const value: Loose = {
        type,
        [listKey]:
          !list || (prev && isSameValue(prev[listKey], list, true))
            ? prev?.[listKey] ?? []
            : list,
        depositsEnabled:
          depositsEnabled !== undefined
            ? depositsEnabled === 'true'
            : prev?.depositsEnabled,
        autoInvestFallbackEnabled:
          autoInvestFallbackEnabled !== undefined && isDepositVault(type)
            ? autoInvestFallbackEnabled === 'true'
            : prev?.autoInvestFallbackEnabled,
      };
      configs.set(type, {
        value: prev && isSameValue(prev, value) ? prev : value,
        code: () =>
          code.object({
            type: code.str(type),
            [listKey]: code.array(
              (value[listKey] as Loose[]).map((e) =>
                code.object({
                  token: code.str(e.token),
                  [targetKey]: code.address(e[targetKey]),
                }),
              ),
            ),
            depositsEnabled:
              value.depositsEnabled === undefined
                ? undefined
                : String(value.depositsEnabled),
            autoInvestFallbackEnabled:
              value.autoInvestFallbackEnabled === undefined
                ? undefined
                : String(value.autoInvestFallbackEnabled),
          }),
      });
    };

    if (isAave) {
      if (
        aavePools !== undefined ||
        aaveDepositsEnabled !== undefined ||
        autoInvestFallbackEnabled !== undefined
      ) {
        protocolConfig(
          aaveConfigs,
          'setAaveConfig',
          'pools',
          'aavePool',
          aavePools,
          aaveDepositsEnabled,
        );
      }
    } else if (isMorpho) {
      if (
        morphoVaults !== undefined ||
        morphoDepositsEnabled !== undefined ||
        autoInvestFallbackEnabled !== undefined
      ) {
        protocolConfig(
          morphoConfigs,
          'setMorphoConfig',
          'vaults',
          'morphoVault',
          morphoVaults,
          morphoDepositsEnabled,
        );
      }
    } else if (type === 'depositVaultMToken') {
      const mTokenConfig = () =>
        planPath(networkPlan, 'postDeploy', 'setMTokenConfig');
      if (mTokenDepositsEnabled !== undefined) {
        mTokenConfig().props.depositsEnabled = planValue(
          mTokenDepositsEnabled === 'true',
          mTokenDepositsEnabled,
        );
      }
      if (autoInvestFallbackEnabled !== undefined) {
        mTokenConfig().props.autoInvestFallbackEnabled = planValue(
          autoInvestFallbackEnabled === 'true',
          autoInvestFallbackEnabled,
        );
      }
    } else if (
      type === 'depositVaultUstb' &&
      ustbDepositsEnabled !== undefined
    ) {
      planPath(
        networkPlan,
        'postDeploy',
        'setUstbConfig',
      ).props.depositsEnabled = planValue(
        ustbDepositsEnabled === 'true',
        ustbDepositsEnabled,
      );
    }

    // protocol settings of the other vault types are reported as unsupported
    const protocolSupport: Record<string, boolean> = {
      aavePools: isAave,
      aaveDepositsEnabled: isAave,
      morphoVaults: isMorpho,
      morphoDepositsEnabled: isMorpho,
      autoInvestFallbackEnabled:
        isAave || isMorpho || type === 'depositVaultMToken',
      mTokenDepositsEnabled: type === 'depositVaultMToken',
      ustbDepositsEnabled: type === 'depositVaultUstb',
    };
    for (const [key, supported] of Object.entries(protocolSupport)) {
      if (!supported) handled.delete(key);
    }

    const paused = take('paused');
    if (paused !== undefined) pausedContracts.set(type, paused === 'true');

    if (vault.pausedFunctions) {
      planPausedFunctions(
        ctx,
        networkPlan,
        type,
        vault.pausedFunctions,
        vaultFunctionNames,
        `${label}.pausedFunctions`,
      );
    }

    for (const [key, value] of Object.entries(settings)) {
      if (handled.has(key) || value === undefined) continue;
      if (isDefaultValue(value)) continue;
      report.notSupported(
        `${label}.${key}`,
        `${JSON.stringify(value)} is not supported for ${type}`,
      );
    }

    if (!currentSection) {
      const missing = [
        'variationTolerance',
        'instantFee',
        ...(requiredSectionFields[type] ?? []),
      ].filter((key) => !section.props[key]);
      if (missing.length) {
        report.error(
          label,
          `networkConfigs.${sectionKey} does not exist and cannot be created: ${missing.join(
            ', ',
          )} missing in the config`,
        );
      }
    }
  }

  if (paymentTokens.size) {
    planPath(networkPlan, 'postDeploy', 'addPaymentTokens').props.vaults =
      typeKeyedArray(
        current?.postDeploy?.addPaymentTokens?.vaults,
        paymentTokens,
        'postDeploy.addPaymentTokens.vaults',
      );
  }
  if (aaveConfigs.size) {
    postDeploy().props.setAaveConfig = typeKeyedArray(
      current?.postDeploy?.setAaveConfig,
      aaveConfigs,
      'postDeploy.setAaveConfig',
    );
  }
  if (morphoConfigs.size) {
    postDeploy().props.setMorphoConfig = typeKeyedArray(
      current?.postDeploy?.setMorphoConfig,
      morphoConfigs,
      'postDeploy.setMorphoConfig',
    );
  }
};

// ─── Feeds ───────────────────────────────────────────────────────────────────

const planFeeds = (ctx: Ctx, cfg: ChainConfig, genericPlan: PlanObject) => {
  const { report, tokenAddresses } = ctx;
  const generic = ctx.config.genericConfigs as Loose;

  const oracles = [
    ['oracle', cfg.oracle, 'customFeed', 'REGULAR'],
    ['oracleGrowth', cfg.oracleGrowth, 'customFeedGrowth', 'GROWTH'],
  ] as const;

  for (const [key, oracle, feedKey, aggregatorType] of oracles) {
    if (!oracle) continue;

    if (!tokenAddresses[feedKey]) {
      report.warn(
        `${key}: ${ctx.mToken} has no ${feedKey} on ${ctx.network} in addresses.ts yet, imported for its deployment`,
      );
    }

    const aggregator = generic.customAggregator as Loose | undefined;
    if (!aggregator) {
      report.error(
        key,
        'genericConfigs.customAggregator is not configured, add it first (it needs a description)',
      );
      continue;
    }

    const currentType = aggregator.type ?? 'REGULAR';
    if (currentType !== aggregatorType) {
      report.notSupported(
        key,
        `genericConfigs.customAggregator is ${currentType}, the config describes a ${aggregatorType} feed`,
      );
      continue;
    }

    const plan = planPath(genericPlan, 'customAggregator');
    plan.props.maxAnswerDeviation = planValue(
      oracle.tolerance,
      code.units(oracle.tolerance, 8),
    );
    if (oracle.minAnswer !== undefined)
      plan.props.minAnswer = planValue(
        oracle.minAnswer,
        code.units(oracle.minAnswer, 8),
      );
    if (oracle.maxAnswer !== undefined)
      plan.props.maxAnswer = planValue(
        oracle.maxAnswer,
        code.units(oracle.maxAnswer, 8),
      );
  }

  if (cfg.adjustedOracle) {
    if (!tokenAddresses.customFeedAdjusted) {
      report.warn(
        `adjustedOracle: ${ctx.mToken} has no customFeedAdjusted on ${ctx.network} in addresses.ts yet, imported for its deployment`,
      );
    }
    if (!generic.customAggregatorAdjusted) {
      report.error(
        'adjustedOracle',
        'genericConfigs.customAggregatorAdjusted is not configured, add it first (it needs an underlyingFeed)',
      );
    } else {
      const { adjustmentPercentage } = cfg.adjustedOracle;
      planPath(
        genericPlan,
        'customAggregatorAdjusted',
      ).props.adjustmentPercentage = planValue(
        adjustmentPercentage,
        code.units(adjustmentPercentage, 8),
      );
    }
  }

  if (!cfg.dataFeed) return;
  // the settings of a v2 data feed: the base ones with `v2` on top
  const { v2: dataFeedV2, ...dataFeedBase } = cfg.dataFeed;
  const dataFeed = { ...dataFeedBase, ...dataFeedV2 };
  /** path of the setting in the layer it comes from */
  const feedLabel = (key: keyof typeof dataFeed) =>
    dataFeedV2?.[key] !== undefined ? `dataFeed.v2.${key}` : `dataFeed.${key}`;

  const ownFeeds = ['customFeedAdjusted', 'customFeedGrowth', 'customFeed'];
  if (isReference(dataFeed.aggregator)) {
    // a feed of the product not deployed yet
    if (!ownFeeds.some((f) => dataFeed.aggregator === `${ctx.mToken}.${f}`)) {
      report.error(
        feedLabel('aggregator'),
        `${dataFeed.aggregator} is not in addresses.ts, nor a ${ctx.mToken} custom feed`,
      );
    }
  } else if (dataFeed.aggregator !== undefined) {
    const expected =
      tokenAddresses.customFeedAdjusted ??
      tokenAddresses.customFeedGrowth ??
      tokenAddresses.customFeed;
    if (!expected) {
      // nothing to compare the address with before the feed is deployed
      report.warn(
        `${feedLabel('aggregator')}: ${ctx.mToken} has no custom feed on ${
          ctx.network
        } in addresses.ts yet, ${dataFeed.aggregator} is not validated`,
      );
    } else if (!sameAddress(expected, dataFeed.aggregator)) {
      report.error(
        feedLabel('aggregator'),
        `${dataFeed.aggregator} is not the ${ctx.mToken} aggregator in addresses.ts (${expected})`,
      );
    }
  }

  const currentFeed = generic.dataFeed as Loose | undefined;
  if (currentFeed?.numerator) {
    report.notSupported(
      'dataFeed',
      'genericConfigs.dataFeed is a composite feed config',
    );
    return;
  }

  const plan = planPath(genericPlan, 'dataFeed');
  if (dataFeed.minExpectedAnswer !== undefined)
    plan.props.minAnswer = planValue(
      dataFeed.minExpectedAnswer,
      code.units(dataFeed.minExpectedAnswer, 8),
    );
  if (dataFeed.maxExpectedAnswer !== undefined)
    plan.props.maxAnswer = planValue(
      dataFeed.maxExpectedAnswer,
      code.units(dataFeed.maxExpectedAnswer, 8),
    );
  if (dataFeed.healthyDiff !== undefined)
    plan.props.healthyDiff = planValue(
      dataFeed.healthyDiff,
      code.uint(dataFeed.healthyDiff),
    );

  if (isReference(dataFeed.sequencerUptimeAggregator)) {
    unsupportedReference(
      ctx,
      'dataFeed.v2.sequencerUptimeAggregator',
      dataFeed.sequencerUptimeAggregator,
    );
  } else if (dataFeed.sequencerUptimeAggregator !== undefined) {
    const expected =
      currentFeed?.sequencerUptimeAggregator ??
      networkUptimeFeeds[ctx.network] ??
      constants.AddressZero;
    if (!sameAddress(expected, dataFeed.sequencerUptimeAggregator)) {
      report.notSupported(
        'dataFeed.v2.sequencerUptimeAggregator',
        `${dataFeed.sequencerUptimeAggregator} differs from the repo value ${expected} (per-network feeds come from networkUptimeFeeds in addresses.ts, genericConfigs.dataFeed is shared by all networks)`,
      );
    }
  }
};

// ─── mToken ──────────────────────────────────────────────────────────────────

const planMToken = (
  ctx: Ctx,
  cfg: ChainConfig,
  networkPlan: PlanObject,
  pausedContracts: Map<string, boolean>,
) => {
  const { report, current } = ctx;
  // every mToken setting is a v2 one
  const token = cfg.mToken?.v2;

  if (cfg.pausedFunctions?.mToken) {
    planPausedFunctions(
      ctx,
      networkPlan,
      'token',
      cfg.pausedFunctions.mToken,
      mTokenFunctionNames,
      'pausedFunctions.mToken',
    );
  }

  if (!token) return;

  if (token.paused !== undefined) {
    pausedContracts.set('token', token.paused === 'true');
  }

  const tokenConfig = () => planPath(networkPlan, 'postDeploy', 'tokenConfig');

  if (token.maxSupplyCap !== undefined) {
    tokenConfig().props.maxSupplyCap = planValue(
      token.maxSupplyCap,
      code.units(token.maxSupplyCap, 18),
    );
  }
  if (isReference(token.clawbackReceiver)) {
    unsupportedReference(
      ctx,
      'mToken.v2.clawbackReceiver',
      token.clawbackReceiver,
    );
  } else if (token.clawbackReceiver !== undefined) {
    tokenConfig().props.clawbackReceiver = planValue(
      token.clawbackReceiver,
      code.address(token.clawbackReceiver),
    );
  }

  const metadata = mTokensMetadata[ctx.mToken];
  const flags = [
    ['isPermissioned', token.isPermissioned, !!metadata?.isPermissioned],
    [
      'isMinHoldingBalanceEnforced',
      token.isMinHoldingBalanceEnforced,
      !!metadata?.isMinBalance,
    ],
  ] as const;
  for (const [key, value, repoValue] of flags) {
    if (value !== undefined && (value === 'true') !== repoValue) {
      report.notSupported(
        `mToken.v2.${key}`,
        `${value} differs from helpers/mtokens-metadata.ts (${repoValue}), not a per-network setting`,
      );
    }
  }

  if (token.walletBuckets) {
    const currentBuckets = (current?.postDeploy?.mintRateLimits
      ?.walletBuckets ?? []) as Loose[];
    const resolve = (wallet: string) =>
      wallet.startsWith('0x')
        ? wallet
        : v2VaultAddress(ctx.tokenAddresses, wallet as V2VaultType);

    const entries = Object.entries(token.walletBuckets).flatMap(
      ([key, bucketId]) => {
        // a vault of the product not deployed yet: its type name
        const wallet = isReference(key) ? ownVaultName(ctx, key) : key;
        if (!wallet) {
          unsupportedReference(ctx, `mToken.v2.walletBuckets.${key}`, key);
          return [];
        }
        if (Number(bucketId) > 255) {
          report.error(
            `mToken.v2.walletBuckets.${wallet}`,
            `bucket id ${bucketId} is not a uint8`,
          );
        }
        const existing = currentBuckets.find(
          (b) =>
            (b.wallet === wallet || sameAddress(resolve(b.wallet), wallet)) &&
            String(b.bucketId) === bucketId,
        );
        return [
          existing ?? {
            wallet: productVaultType(ctx, wallet) ?? wallet,
            bucketId: Number(bucketId),
          },
        ];
      },
    );

    planPath(networkPlan, 'postDeploy', 'mintRateLimits').props.walletBuckets =
      planValue(
        entries,
        code.array(
          entries.map((e) =>
            code.object({
              wallet: e.wallet.startsWith('0x')
                ? code.address(e.wallet)
                : code.str(e.wallet),
              bucketId: code.num(e.bucketId),
            }),
          ),
        ),
        true,
      );
  }

  if (token.mintRateLimits) {
    const buckets = Object.entries(token.mintRateLimits)
      .flatMap(([bucketId, windows]) =>
        Object.entries(windows).map(([window, limit]) => ({
          bucketId: Number(bucketId),
          window,
          limit,
        })),
      )
      .sort(
        (a, b) =>
          a.bucketId - b.bucketId ||
          BigNumber.from(a.window).sub(b.window).toNumber(),
      );

    for (const { bucketId } of buckets) {
      if (bucketId > 255) {
        report.error(
          `mToken.v2.mintRateLimits.${bucketId}`,
          `bucket id ${bucketId} is not a uint8`,
        );
      }
    }

    planPath(networkPlan, 'postDeploy', 'mintRateLimits').props.buckets =
      planValue(
        buckets,
        code.array(
          buckets.map((b) =>
            code.object({
              bucketId: code.num(b.bucketId),
              window: code.num(b.window),
              limit: code.units(b.limit, 18),
            }),
          ),
        ),
        true,
      );
  }
};

// ─── Roles ───────────────────────────────────────────────────────────────────

/**
 * Plans `postDeploy.grantRoles` from the expected role holders: holders that
 * the grant step does not cover (managers, vault minter / burner) go to
 * `extraRoles`, min balance exempt holders to `minBalanceExemptAddresses`,
 * granular roles to `functionRoles`
 */
const planRoles = (
  ctx: Ctx,
  section: string,
  roles: ExpectedRoles,
  delays: RoleDelays,
  paths: RolePaths,
  networkPlan: PlanObject,
) => {
  const { report, mToken, tokenAddresses } = ctx;
  const names = getRolesNamesForToken(mToken);
  const hashes = getRolesForToken(mToken);
  const roleKeys = Object.keys(names) as (keyof TokenRoles)[];
  const keyOf = (role: string) =>
    roleKeys.find(
      (k) =>
        names[k] === role || hashes[k]?.toLowerCase() === role.toLowerCase(),
    );

  const grantRoles = ctx.current?.postDeploy?.grantRoles as
    | GrantAllTokenRolesConfig
    | undefined;

  // a vault not deployed yet matches by its type name, the form its
  // reference is imported in
  const vaultHolders = (prefix: string): DefaultHolder[] =>
    v2VaultTypes
      .filter((t) => t.startsWith(prefix))
      .flatMap((t) => {
        const address = v2VaultAddress(tokenAddresses, t);
        if (address) return [{ address, name: t, source: `${t}V2` }];
        return ctx.configVaultTypes.has(t)
          ? [{ name: t, source: `${t}V2, not deployed yet` }]
          : [];
      });
  const manager = (key: keyof GrantAllTokenRolesConfig): DefaultHolder[] => {
    const address = grantRoles?.[key] as string | undefined;
    return address ? [{ address, source: `grantRoles.${key}` }] : [];
  };
  const defaults: Partial<Record<keyof TokenRoles, DefaultHolder[]>> = {
    minter: [...manager('tokenManagerAddress'), ...vaultHolders('deposit')],
    burner: [...manager('tokenManagerAddress'), ...vaultHolders('redemption')],
    tokenManager: manager('tokenManagerAddress'),
    depositVaultAdmin: manager('vaultsManagerAddress'),
    redemptionVaultAdmin: manager('vaultsManagerAddress'),
    customFeedAdmin: manager('oracleManagerAddress'),
  };

  const extra: ({ address: string } & ExtraRole<keyof TokenRoles>)[] = [];
  let minBalanceExempt: string[] | undefined;

  for (const [role, holders] of Object.entries(roles.masterRoles ?? {})) {
    const label = paths[role] ?? `${section}.masterRoles.${role}`;
    const key = keyOf(role);
    // the effective delay: only one other than the default delay is written
    let delay =
      delays[role] !== undefined && delays[role] !== ctx.defaultDelay
        ? delays[role]
        : undefined;

    if (!key) {
      report.notSupported(
        label,
        `not a ${mToken} role of helpers/roles.ts, holders not imported`,
      );
      continue;
    }

    // 0 in the deploy config is "no delay of its own" (the default one): a
    // role without delay under a default delay takes `NO_DELAY`
    if (delay === 0) {
      report.notSupported(
        `${label}.delay`,
        `0 differs from the default delay (${ctx.defaultDelay}): it takes \`delay: NO_DELAY\` on an extraRoles entry of the role, add it manually`,
      );
      delay = undefined;
    }

    if (key === 'minBalanceExempt') {
      minBalanceExempt = holders;
      if (delay !== undefined)
        report.notSupported(
          `${label}.delay`,
          `${delay} differs from the default delay (${ctx.defaultDelay}): no delay for minBalanceExemptAddresses in the deploy config`,
        );
      continue;
    }

    const extraOfRole = extraHolders(
      report,
      label,
      holders,
      defaults[key] ?? [],
    );
    // a role delay is carried by its `extraRoles` entries
    if (delay !== undefined && !extraOfRole.length)
      report.notSupported(
        `${label}.delay`,
        `${delay} differs from the default delay (${ctx.defaultDelay}), but every holder is granted by default: a delay goes with an extraRoles entry, add it manually`,
      );
    for (const address of extraOfRole) {
      extra.push({ address, role: key, delay });
    }
  }

  let changed = false;
  const setGrantRoles = (key: string, node: PlanNode | undefined) => {
    if (!node) return;
    planPath(networkPlan, 'postDeploy', 'grantRoles').props[key] = node;
    changed = true;
  };

  // an `extraRoles` list with entries that cannot be regenerated is
  // compared, but never rewritten: raw role names, `NO_DELAY` delays (the
  // imported delay is the effective one, 0 for both `NO_DELAY` and a default
  // delay of 0) and default holders listed only to carry a role delay (the
  // imported holders that are granted by default are not written). A vault
  // reference is compared by its address, or by its type name while the
  // vault is not deployed
  let manualExtraRoles = false;
  const currentExtraRoles = grantRoles?.extraRoles?.map(
    ({ address, roles }) => {
      const account = address.startsWith('0x')
        ? address
        : v2VaultAddress(tokenAddresses, address as V2VaultType) ?? address;
      return {
        address: account,
        roles: (roles as (string | { role: string; delay: number })[]).map(
          (entry): ExtraRole => {
            const role = typeof entry === 'string' ? entry : entry.role;
            const key = role in names ? role : keyOf(role);
            const delay =
              typeof entry === 'string' || !entry.delay
                ? undefined
                : entry.delay;
            const carriesDelay =
              delay !== undefined &&
              !!key &&
              (defaults[key as keyof TokenRoles] ?? []).some((d) =>
                isDefaultHolder(account, d),
              );
            if (!key || delay === NO_DELAY || carriesDelay)
              manualExtraRoles = true;
            return { role: key ?? role, delay };
          },
        ),
      };
    },
  );
  const extraRolesPlan = planExtraRoles(
    currentExtraRoles,
    groupByAddress(extra),
  );

  if (extraRolesPlan && manualExtraRoles) {
    report.notSupported(
      'postDeploy.grantRoles.extraRoles',
      'differs from the imported config, but has raw roles, NO_DELAY delays or default holders listed for a role delay: not rewritten, update it manually',
    );
  } else {
    setGrantRoles('extraRoles', extraRolesPlan);
  }

  if (minBalanceExempt) {
    const lower = (list: string[]) => list.map((a) => a.toLowerCase());
    const current = (grantRoles?.minBalanceExemptAddresses ?? []).map((a) =>
      a.startsWith('0x')
        ? a
        : v2VaultAddress(tokenAddresses, a as V2VaultType) ?? a,
    );
    if (!sameSet(lower(current), lower(minBalanceExempt))) {
      const list = minBalanceExempt.map((a) => productVaultType(ctx, a) ?? a);
      setGrantRoles(
        'minBalanceExemptAddresses',
        list.length
          ? planValue(
              list,
              code.array(
                list.map((a) =>
                  a.startsWith('0x') ? code.address(a) : code.str(a),
                ),
              ),
            )
          : planRemove,
      );
    }
  }

  setGrantRoles(
    'functionRoles',
    planFunctionRoles(report, section, grantRoles?.functionRoles, roles),
  );

  // the grant step falls back to the deployer for the vault admin roles
  if (changed && !grantRoles?.vaultsManagerAddress) {
    report.warn(
      'postDeploy.grantRoles has no vaultsManagerAddress: deploy:post:grant:roles also grants the vault admin roles to the deployer',
    );
  }
};

// ─── Entry ───────────────────────────────────────────────────────────────────

/** Source file of the default deployment config of the product */
const findConfigFile = (root: string, varName: string) => {
  const configsDir = path.join(root, 'scripts/deploy/configs');
  const index = new Project().addSourceFileAtPath(
    path.join(configsDir, 'index.ts'),
  );
  const declaration = index
    .getImportDeclarations()
    .find((d) => d.getNamedImports().some((n) => n.getName() === varName));

  if (!declaration) {
    return abort(
      `${varName} is not imported in scripts/deploy/configs/index.ts, run deploy:generate:config first`,
    );
  }

  return path.join(configsDir, `${declaration.getModuleSpecifierValue()}.ts`);
};

/**
 * Imports a v2 mToken config of one network
 * into the product deployment config
 */
export const importMTokenConfig = async (hre: HardhatRuntimeEnvironment) => {
  const root = hre.config.paths.root;
  // explicitly typed for the `never` narrowing of printErrorsAndAbort
  const report: Report = new Report();

  const { text, data } = await readPastedJson('mToken');

  for (const duplicate of duplicateJsonKeys(text)) {
    report.error(duplicate, 'duplicate key');
  }

  const parsed = chainConfigSchema.safeParse(data);
  if (!parsed.success) {
    reportZodIssues(report, parsed.error);
    report.printErrorsAndAbort();
  }
  const parsedConfig = parsed.data;

  if (!parsedConfig._meta) {
    report.error('_meta', 'token and chainId are required');
    report.printErrorsAndAbort();
  }

  const { token, chainId: chainIdString } = parsedConfig._meta;
  const chainId = Number(chainIdString);
  const network = chainIdToNetwork[chainId];

  if (!isMTokenName(token)) {
    report.error('_meta.token', `${token} is not a known mToken`);
  }
  if (!network) {
    report.error('_meta.chainId', `${chainIdString} is not a known network`);
  }
  if (report.errors.length) report.printErrorsAndAbort();

  const mToken = token as MTokenName;
  const addresses = midasAddressesPerNetwork[network!];
  const config = configsPerToken[mToken];

  if (!addresses) {
    report.error('_meta', `${network} has no addresses in addresses.ts`);
  }
  // a product not deployed on the network yet: its contracts are all
  // treated as not deployed
  const tokenAddresses = addresses?.[mToken] ?? ({} as TokenAddresses);
  if (addresses && !addresses[mToken]) {
    report.warn(
      `${mToken} has no addresses on ${network} in addresses.ts yet: every product contract is imported as not deployed`,
    );
  }
  if (!config) {
    report.error(
      '_meta',
      `${mToken} has no deployment config, run deploy:generate:config first`,
    );
  }
  if (report.errors.length) report.printErrorsAndAbort();

  console.log(`\nImporting ${mToken} config of ${network} (${chainId})`);

  // registry references (`mTBILL.depositVaultV2`) of deployed contracts are
  // replaced with their addresses; the others are imported in their symbolic
  // form where the deploy config has one, reported otherwise
  const { value: cfg, unresolved } = resolveReferences(
    parsedConfig,
    tokenConfigSlots(
      parsedConfig as Record<string, unknown>,
      (key) =>
        (DV_KEYS as readonly string[]).includes(key) ||
        (RV_KEYS as readonly string[]).includes(key),
    ),
    addresses,
  );
  for (const { path: refPath, reference } of unresolved) {
    console.log(`  ${refPath}: ${reference} is not in addresses.ts yet`);
  }

  const ctx: Ctx = {
    report,
    mToken,
    chainId,
    network: network!,
    addresses: addresses!,
    tokenAddresses,
    config,
    current: config.networkConfigs[chainId] as Loose | undefined,
    configVaultTypes: new Set(
      [...DV_KEYS, ...RV_KEYS]
        .filter((key) => key.endsWith('V2') && cfg[key])
        .map((key) => key.replace(/V2$/, '') as V2VaultType),
    ),
    defaultDelay:
      networkDeploymentConfigs[chainId]?.accessControl?.defaultDelay ?? 0,
  };

  const networkPlan = planObject();
  const genericPlan = planObject();

  const pausedContracts = new Map<string, boolean>();
  planVaults(ctx, collectVaults(ctx, cfg), networkPlan, pausedContracts);
  planFeeds(ctx, cfg, genericPlan);
  planMToken(ctx, cfg, networkPlan, pausedContracts);
  planPauseContracts(ctx, networkPlan, pausedContracts);
  // the import is v2 only: the roles of a v2 AccessControl, the base ones
  // extended by `expectedRoles.v2`
  if (cfg.expectedRoles) {
    const label = 'expectedRoles';
    const { roles, delays, paths } = toHolderRoles(
      report,
      label,
      cfg.expectedRoles,
      ctx.defaultDelay,
      (reference) => ownVaultName(ctx, reference),
    );
    planRoles(ctx, label, roles, delays, paths, networkPlan);
  }

  if (cfg.oft) {
    report.notSupported('oft', 'LayerZero OFT settings are not imported');
  }

  if (report.errors.length) report.printErrorsAndAbort();

  const varName = `${mToken}DeploymentConfig`;
  const configPath = findConfigFile(root, varName);
  const relativePath = path.relative(root, configPath);

  ensureGitClean(root, configPath);

  const file = new Project().addSourceFileAtPath(configPath);
  const configObject = getObjectLiteral(
    file.getVariableDeclarationOrThrow(varName).getInitializer(),
    varName,
  );
  const networkKey = `[chainIds.${network}]`;

  try {
    applyPlan(
      configObject,
      planObject({
        genericConfigs: genericPlan,
        networkConfigs: planObject({ [networkKey]: networkPlan }),
      }),
      {
        genericConfigs: config.genericConfigs,
        networkConfigs: { [networkKey]: ctx.current },
      },
      '',
      report,
    );
  } catch (e) {
    report.error('update', e instanceof Error ? e.message : String(e));
    report.printErrorsAndAbort();
  }

  const genericChanges = report.changes.filter((c) =>
    c.startsWith('genericConfigs'),
  );
  if (genericChanges.length) {
    report.warn(
      `genericConfigs are shared by all the networks of ${mToken}: ${genericChanges.length} change(s) apply to every network`,
    );
  }

  if (report.changes.length) {
    ensureImports(file);
    file.saveSync();
    try {
      lintAndFormatTs(configPath);
    } catch {
      report.warn(`prettier/eslint failed on ${relativePath}, check the file`);
    }
  }

  report.printSummary(relativePath);
};
