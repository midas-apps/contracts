import { utils } from 'ethers';
import { z } from 'zod';

import { ADDRESS_RE, REFERENCE_RE } from './references';

/**
 * zod schemas of the imported configs: the mToken config of one network and
 * the network configs (`{ "<chainId>": { ... } }`). Vaults are keyed by
 * registry key, and addresses may be registry references (`references.ts`)
 * for contracts not deployed yet. `skipAttestation` is not a deployment
 * setting: accepted and ignored.
 *
 * The settings of the contracts upgraded in place (data feeds, the mToken,
 * the AccessControl roles) are layered: the section itself is the base, its
 * `v2` key holds what a v2 contract adds or changes. The import is v2 only
 * and reads the base extended by `v2`
 */

// ─── Primitives ──────────────────────────────────────────────────────────────

const address = z
  .string()
  .regex(/^0x[0-9a-fA-F]{40}$/, 'expected a 0x-prefixed 20-byte address')
  .refine(
    (value) => {
      try {
        utils.getAddress(value);
        return true;
      } catch {
        return false;
      }
    },
    { message: 'invalid address checksum' },
  );
/** An address, or a registry reference to one (`mTBILL.depositVaultV2`) */
const addressRef = z.union([
  address,
  z.string().refine((s) => !ADDRESS_RE.test(s) && REFERENCE_RE.test(s), {
    message:
      'expected a 0x-prefixed 20-byte address or a registry reference (e.g. mTBILL.depositVaultV2)',
  }),
]);
const skipAttestation = z.boolean().optional();
const uint = z.string().regex(/^\d+$/, 'expected an unsigned integer string');
const int = z.string().regex(/^-?\d+$/, 'expected an integer string');
const boolString = z.enum(['true', 'false']);
const chainId = z.string().regex(/^\d+$/, 'expected a numeric chain id');
const selector = z
  .string()
  .regex(/^0x[0-9a-fA-F]{8}$/, 'expected a 4-byte selector (0x…)');
/** Selector or function signature such as `setInstantFee(uint256)` */
const functionKey = z.string().refine(
  (key) => {
    if (/^0x[0-9a-fA-F]{8}$/.test(key)) return true;
    try {
      utils.FunctionFragment.from(key);
      return true;
    } catch {
      return false;
    }
  },
  { message: 'expected a 4-byte selector (0x…) or a function signature' },
);
/** Role name (`M_TBILL_MINT_OPERATOR_ROLE`) or a raw bytes32 role hash */
const roleKey = z
  .string()
  .regex(
    /^([A-Z0-9_]+|0x[0-9a-fA-F]{64})$/,
    'expected a ROLE_NAME or a bytes32 role hash',
  );

const roleHash = (key: string) =>
  key.startsWith('0x')
    ? key.toLowerCase()
    : key === 'DEFAULT_ADMIN_ROLE'
    ? utils.hexZeroPad('0x', 32)
    : utils.id(key);

/** Window length in seconds → limit */
const rateLimitWindows = z.record(uint, uint);

// ─── Token config ────────────────────────────────────────────────────────────

const meta = z
  .object({ exportedAt: z.string(), token: z.string(), chainId: z.string() })
  .strict();

const oracle = z
  .object({
    tolerance: uint,
    minAnswer: uint.optional(),
    maxAnswer: uint.optional(),
  })
  .strict();

/** Percentage with 8 decimals, e.g. "50000000" = +0.5% */
const adjustedOracle = z.object({ adjustmentPercentage: int }).strict();

const dataFeedFields = {
  aggregator: addressRef.optional(),
  minExpectedAnswer: int.optional(),
  maxExpectedAnswer: int.optional(),
  healthyDiff: uint.optional(),
};

/**
 * `v2`: the settings of a v2 data feed, on top of the base ones. The
 * sequencer uptime feed exists on v2 only
 */
const dataFeed = z
  .object({
    ...dataFeedFields,
    v2: z
      .object({
        ...dataFeedFields,
        sequencerUptimeAggregator: addressRef.optional(),
      })
      .strict()
      .optional(),
  })
  .strict();

const vaultCommon = {
  skipAttestation,
  oracle: oracle.optional(),
  adjustedOracle: adjustedOracle.optional(),
  dataFeed: dataFeed.optional(),
  tokensReceiver: addressRef.optional(),
  sanctionsList: addressRef.optional(),
  greenlistEnabled: boolString.optional(),
  variationTolerance: uint.optional(),
  minAmount: uint.optional(),
  paymentTokens: z.array(addressRef).optional(),
  aavePools: z.record(addressRef, addressRef).optional(),
  paused: boolString.optional(),
  feeRecipient: addressRef.optional(),
  instantDailyLimit: uint.optional(),
  minInstantFee: uint.optional(),
  maxInstantFee: uint.optional(),
  maxInstantShare: uint.optional(),
  sequentialRequestProcessing: boolString.optional(),
  instantLimits: rateLimitWindows.optional(),
  morphoVaults: z.record(addressRef, addressRef).optional(),
};

const dvFields = {
  ...vaultCommon,
  instantFee: uint.optional(),
  minMTokenAmountForFirstDeposit: uint.optional(),
  aaveDepositsEnabled: boolString.optional(),
  maxSupplyCap: uint.optional(),
  maxAmountPerRequest: uint.optional(),
  autoInvestFallbackEnabled: boolString.optional(),
  morphoDepositsEnabled: boolString.optional(),
  mTokenDepositVault: addressRef.optional(),
  mTokenDepositsEnabled: boolString.optional(),
  ustbDepositsEnabled: boolString.optional(),
  usycTeller: addressRef.optional(),
  usycDepositsEnabled: boolString.optional(),
  usdc: addressRef.optional(),
  usdy: addressRef.optional(),
  usdyManager: addressRef.optional(),
  usdyDepositsEnabled: boolString.optional(),
  anticipatedFeeRate: uint.optional(),
  redemptionVault: addressRef.optional(),
};

const rvFields = {
  ...vaultCommon,
  requestRedeemer: addressRef.optional(),
  instantRedeemFee: uint.optional(),
  fiatFlatFee: uint.optional(),
  fiatAdditionalFee: uint.optional(),
  liquidityProvider: addressRef.optional(),
  loanLp: addressRef.optional(),
  loanRepaymentAddress: addressRef.optional(),
  loanSwapperVault: addressRef.optional(),
  loanApr: uint.optional(),
  preferLoanLiquidity: boolString.optional(),
  redemptionVault: addressRef.optional(),
  usycTeller: addressRef.optional(),
  usdc: addressRef.optional(),
  usdy: addressRef.optional(),
  usdyManager: addressRef.optional(),
  maxExtraUsdc: uint.optional(),
  anticipatedFeeRate: uint.optional(),
  depositVault: addressRef.optional(),
};

const dvConfig = z.object(dvFields).strict();
const rvConfig = z.object(rvFields).strict();

/** Selector → paused */
const fnPaused = z.record(selector, z.boolean());

// prettier-ignore
const DV_V1_ONLY_FIELDS = ['feeRecipient', 'maxSupplyCap', 'instantDailyLimit'] as const;
// prettier-ignore
const RV_V1_ONLY_FIELDS = ['feeRecipient', 'instantDailyLimit', 'fiatFlatFee', 'fiatAdditionalFee', 'liquidityProvider'] as const;
// prettier-ignore
const VAULT_V2_ONLY_FIELDS = ['minInstantFee', 'maxInstantFee', 'maxInstantShare', 'sequentialRequestProcessing', 'instantLimits'] as const;
// prettier-ignore
const DV_V2_ONLY_FIELDS = [...VAULT_V2_ONLY_FIELDS, 'maxAmountPerRequest', 'autoInvestFallbackEnabled', 'morphoDepositsEnabled', 'mTokenDepositVault', 'mTokenDepositsEnabled', 'ustbDepositsEnabled', 'usycTeller', 'usycDepositsEnabled', 'anticipatedFeeRate', 'redemptionVault', 'usdc', 'usdy', 'usdyManager', 'usdyDepositsEnabled'] as const;
// prettier-ignore
const RV_V2_ONLY_FIELDS = [...VAULT_V2_ONLY_FIELDS, 'loanLp', 'loanRepaymentAddress', 'loanSwapperVault', 'loanApr', 'preferLoanLiquidity', 'redemptionVault', 'usycTeller', 'anticipatedFeeRate', 'depositVault', 'usdc', 'usdy', 'usdyManager', 'maxExtraUsdc'] as const;

const selectorMap = (signatures: string[]): Record<string, string> =>
  Object.fromEntries(
    signatures.map((sig) => [utils.id(sig).slice(0, 10), sig]),
  );

const V1_ONLY_SELECTORS = selectorMap([
  'depositRequest(address,uint256,bytes32,address)',
  'redeemRequest(address,uint256,address)',
  'redeemFiatRequest(uint256)',
]);
const V2_ONLY_SELECTORS = selectorMap([
  'depositRequest(address,uint256,bytes32,address,uint256,uint256,address)',
  'redeemRequest(address,uint256,address,uint256,uint256,address)',
]);

/** Registry vault keys of the per-type vault sections */
export const DV_KEYS = [
  'depositVault',
  'depositVaultAave',
  'depositVaultUstb',
  'depositVaultMorpho',
  'depositVaultMToken',
  'depositVaultV2',
  'depositVaultAaveV2',
  'depositVaultUstbV2',
  'depositVaultMorphoV2',
  'depositVaultMTokenV2',
  'depositVaultUsycV2',
  'depositVaultUsdyV2',
] as const;
export const RV_KEYS = [
  'redemptionVault',
  'redemptionVaultAave',
  'redemptionVaultMorpho',
  'redemptionVaultSwapper',
  'redemptionVaultBuidl',
  'redemptionVaultUstb',
  'redemptionVaultMToken',
  'redemptionVaultV2',
  'redemptionVaultAaveV2',
  'redemptionVaultMorphoV2',
  'redemptionVaultUstbV2',
  'redemptionVaultMTokenV2',
  'redemptionVaultUsycV2',
  'redemptionVaultUsdyV2',
] as const;

/** Every mToken setting is a v2 one: there are no base settings */
const mTokenConfig = z
  .object({
    v2: z
      .object({
        maxSupplyCap: uint.optional(),
        isPermissioned: boolString.optional(),
        isMinHoldingBalanceEnforced: boolString.optional(),
        clawbackReceiver: addressRef.optional(),
        paused: boolString.optional(),
        walletBuckets: z.record(addressRef, uint).optional(),
        mintRateLimits: z.record(uint, rateLimitWindows).optional(),
      })
      .strict()
      .optional(),
  })
  .strict();

/** Timelock delay of the role in seconds (the effective one) and its holders */
const roleEntry = z
  .object({
    delay: z.number().int().min(0).max(0xffffffff),
    holders: z.array(addressRef),
  })
  .strict();

const rolesLayerFields = {
  masterRoles: z.record(roleKey, roleEntry).optional(),
  granularOperatorRoles: z
    .record(roleKey, z.record(addressRef, z.record(functionKey, roleEntry)))
    .optional(),
  granularPermissionRoles: z
    .record(roleKey, z.record(addressRef, z.record(functionKey, roleEntry)))
    .optional(),
  skipRoles: z
    .record(roleKey, z.string().trim().min(1, 'a reason is required'))
    .optional(),
};

/**
 * Expected roles: the base ones and, under `v2`, what a v2 AccessControl
 * adds or changes (see `mergeRoleLayers` in `roles.ts`). Within a layer a
 * role is either expected or skipped; across the layers `v2` decides
 */
const expectedRoles = z
  .object({
    ...rolesLayerFields,
    v2: z.object(rolesLayerFields).strict().optional(),
  })
  .strict()
  .superRefine((roles, ctx) => {
    const layers = [
      [[], roles],
      [['v2'], roles.v2 ?? {}],
    ] as const;
    for (const [path, layer] of layers) {
      const expected = new Set(
        Object.keys(layer.masterRoles ?? {}).map(roleHash),
      );
      for (const key of Object.keys(layer.skipRoles ?? {}))
        if (expected.has(roleHash(key)))
          ctx.addIssue({
            code: 'custom',
            path: [...path, 'skipRoles', key],
            message: 'role is both expected (masterRoles) and skipped',
          });
    }
  });

const oft = z
  .object({
    sharedDecimals: uint.optional(),
    owner: address.optional(),
    minterBurner: address.optional(),
    endpoint: address.optional(),
    preCrime: address.optional(),
    msgInspector: address.optional(),
    peers: z.record(uint, address),
    rateLimits: z
      .record(uint, z.object({ limit: uint, window: uint }).strict())
      .optional(),
  })
  .strict();

const pausedFunctionsKey = z.enum([...DV_KEYS, ...RV_KEYS, 'mToken']);

const chainConfigObject = z
  .object({
    _meta: meta.optional(),
    skipAttestation,
    ...(Object.fromEntries(
      DV_KEYS.map((k) => [k, dvConfig.optional()]),
    ) as Record<(typeof DV_KEYS)[number], z.ZodOptional<typeof dvConfig>>),
    ...(Object.fromEntries(
      RV_KEYS.map((k) => [k, rvConfig.optional()]),
    ) as Record<(typeof RV_KEYS)[number], z.ZodOptional<typeof rvConfig>>),
    oracle: oracle.optional(),
    oracleGrowth: oracle.optional(),
    adjustedOracle: adjustedOracle.optional(),
    dataFeed: dataFeed.optional(),
    mToken: mTokenConfig.optional(),
    expectedRoles: expectedRoles.optional(),
    pausedFunctions: z.record(pausedFunctionsKey, fnPaused).optional(),
    oft: oft.optional(),
  })
  .strict();

type ChainConfigShape = z.infer<typeof chainConfigObject>;

const isV2Key = (key: string) => key.endsWith('V2');

/**
 * A vault section holds only settings of its version, which comes from its
 * key (`V2` keys are v2 vaults), and so do its paused functions
 */
function checkVaultVersions(cfg: ChainConfigShape, ctx: z.RefinementCtx) {
  const sections = cfg as Record<string, unknown>;
  for (const key of [...DV_KEYS, ...RV_KEYS]) {
    const version = isV2Key(key) ? 'v2' : 'v1';
    const isDv = key.startsWith('depositVault');
    const section = sections[key] as Record<string, unknown> | undefined;
    const fields: readonly string[] =
      version === 'v1'
        ? isDv
          ? DV_V2_ONLY_FIELDS
          : RV_V2_ONLY_FIELDS
        : isDv
        ? DV_V1_ONLY_FIELDS
        : RV_V1_ONLY_FIELDS;
    for (const field of fields)
      if (section?.[field] !== undefined)
        ctx.addIssue({
          code: 'custom',
          path: [key, field],
          message: `not a ${version} setting`,
        });
    const selectors = version === 'v1' ? V2_ONLY_SELECTORS : V1_ONLY_SELECTORS;
    for (const sel of Object.keys(cfg.pausedFunctions?.[key] ?? {})) {
      const name = selectors[sel.toLowerCase()];
      if (name)
        ctx.addIssue({
          code: 'custom',
          path: ['pausedFunctions', key, sel],
          message: `${name} does not exist on a ${version} vault`,
        });
    }
  }
}

export const chainConfigSchema =
  chainConfigObject.superRefine(checkVaultVersions);

// ─── Network config ──────────────────────────────────────────────────────────

const acNetworkConfig = z
  .object({
    defaultDelay: uint.optional(),
  })
  .strict();

const pauseManagerNetworkConfig = z
  .object({
    pauseDelay: uint.optional(),
    unpauseDelay: uint.optional(),
    globalPaused: boolString.optional(),
  })
  .strict();

const timelockManagerNetworkConfig = z
  .object({
    maxPendingOperationsPerProposer: uint.optional(),
    securityCouncil: z.array(addressRef).optional(),
  })
  .strict();

export const networkConfigSchema = z
  .object({
    skipAttestation,
    /** network wide roles of the AccessControl */
    expectedRoles: expectedRoles.optional(),
    acConfig: acNetworkConfig.optional(),
    pauseManagerConfig: pauseManagerNetworkConfig.optional(),
    timelockManagerConfig: timelockManagerNetworkConfig.optional(),
  })
  .strict();

export const networkConfigsSchema = z.record(chainId, networkConfigSchema);

// ─── Types ───────────────────────────────────────────────────────────────────

export type ChainConfig = z.infer<typeof chainConfigSchema>;
export type DvConfig = z.infer<typeof dvConfig>;
export type RvConfig = z.infer<typeof rvConfig>;
export type NetworkConfig = z.infer<typeof networkConfigSchema>;
export type ExpectedRolesConfig = z.infer<typeof expectedRoles>;
