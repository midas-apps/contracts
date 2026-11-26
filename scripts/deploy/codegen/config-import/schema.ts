import { utils } from 'ethers';
import { z } from 'zod';

/**
 * zod schemas of the imported configs: the mToken config of one network and
 * the network configs (`{ "<chainId>": { ... } }`)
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

const dataFeed = z
  .object({
    aggregator: address.optional(),
    minExpectedAnswer: int.optional(),
    maxExpectedAnswer: int.optional(),
    healthyDiff: uint.optional(),
    sequencerUptimeAggregator: address.optional(),
  })
  .strict();

const vaultCommon = {
  oracle: oracle.optional(),
  adjustedOracle: adjustedOracle.optional(),
  dataFeed: dataFeed.optional(),
  tokensReceiver: address.optional(),
  sanctionsList: address.optional(),
  greenlistEnabled: boolString.optional(),
  variationTolerance: uint.optional(),
  minAmount: uint.optional(),
  paymentTokens: z.array(address).optional(),
  aavePools: z.record(address, address).optional(),
  paused: boolString.optional(),
  feeRecipient: address.optional(),
  instantDailyLimit: uint.optional(),
  minInstantFee: uint.optional(),
  maxInstantFee: uint.optional(),
  maxInstantShare: uint.optional(),
  sequentialRequestProcessing: boolString.optional(),
  instantLimits: rateLimitWindows.optional(),
  morphoVaults: z.record(address, address).optional(),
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
  mTokenDepositVault: address.optional(),
  mTokenDepositsEnabled: boolString.optional(),
  ustbDepositsEnabled: boolString.optional(),
  usycTeller: address.optional(),
  usycDepositsEnabled: boolString.optional(),
  anticipatedFeeRate: uint.optional(),
  redemptionVault: address.optional(),
};

const rvFields = {
  ...vaultCommon,
  requestRedeemer: address.optional(),
  instantRedeemFee: uint.optional(),
  fiatFlatFee: uint.optional(),
  fiatAdditionalFee: uint.optional(),
  liquidityProvider: address.optional(),
  loanLp: address.optional(),
  loanRepaymentAddress: address.optional(),
  loanSwapperVault: address.optional(),
  loanApr: uint.optional(),
  preferLoanLiquidity: boolString.optional(),
  redemptionVault: address.optional(),
  usycTeller: address.optional(),
  anticipatedFeeRate: uint.optional(),
  depositVault: address.optional(),
};

const dvConfig = z.object(dvFields).strict();
const rvConfig = z.object(rvFields).strict();

const vaultVersion = z.enum(['v1', 'v2']);

/** Selector → paused */
const fnPaused = z.record(selector, z.boolean());

// prettier-ignore
export const DV_VAULT_TYPES = ['depositVault', 'depositVaultAave', 'depositVaultUstb', 'depositVaultMorpho', 'depositVaultMToken', 'depositVaultUsyc'] as const;
// prettier-ignore
export const RV_VAULT_TYPES = ['redemptionVault', 'redemptionVaultAave', 'redemptionVaultMorpho', 'redemptionVaultSwapper', 'redemptionVaultBuidl', 'redemptionVaultUstb', 'redemptionVaultMToken', 'redemptionVaultUsyc'] as const;
const V2_ONLY_VAULT_TYPES: ReadonlySet<string> = new Set([
  'depositVaultUsyc',
  'redemptionVaultUsyc',
]);

const vaultEntryFields = {
  version: vaultVersion.optional(),
  pausedFunctions: fnPaused.optional(),
};
const dvEntry = z
  .object({
    type: z.enum(DV_VAULT_TYPES).optional(),
    ...dvFields,
    ...vaultEntryFields,
  })
  .strict();
const rvEntry = z
  .object({
    type: z.enum(RV_VAULT_TYPES).optional(),
    ...rvFields,
    ...vaultEntryFields,
  })
  .strict();

// prettier-ignore
const DV_V1_ONLY_FIELDS = ['feeRecipient', 'maxSupplyCap', 'instantDailyLimit'] as const;
// prettier-ignore
const RV_V1_ONLY_FIELDS = ['feeRecipient', 'instantDailyLimit', 'fiatFlatFee', 'fiatAdditionalFee', 'liquidityProvider'] as const;
// prettier-ignore
const VAULT_V2_ONLY_FIELDS = ['minInstantFee', 'maxInstantFee', 'maxInstantShare', 'sequentialRequestProcessing', 'instantLimits'] as const;
// prettier-ignore
const DV_V2_ONLY_FIELDS = [...VAULT_V2_ONLY_FIELDS, 'maxAmountPerRequest', 'autoInvestFallbackEnabled', 'morphoDepositsEnabled', 'mTokenDepositVault', 'mTokenDepositsEnabled', 'ustbDepositsEnabled', 'usycTeller', 'usycDepositsEnabled', 'anticipatedFeeRate', 'redemptionVault'] as const;
// prettier-ignore
const RV_V2_ONLY_FIELDS = [...VAULT_V2_ONLY_FIELDS, 'loanLp', 'loanRepaymentAddress', 'loanSwapperVault', 'loanApr', 'preferLoanLiquidity', 'redemptionVault', 'usycTeller', 'anticipatedFeeRate', 'depositVault'] as const;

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
] as const;

const mTokenConfig = z
  .object({
    maxSupplyCap: uint.optional(),
    isPermissioned: boolString.optional(),
    isMinHoldingBalanceEnforced: boolString.optional(),
    clawbackReceiver: address.optional(),
    paused: boolString.optional(),
    walletBuckets: z.record(address, uint).optional(),
    mintRateLimits: z.record(uint, rateLimitWindows).optional(),
  })
  .strict();

const holders = z.array(address);

const expectedRoles = z
  .object({
    masterRoles: z.record(roleKey, holders).optional(),
    granularOperatorRoles: z
      .record(roleKey, z.record(address, z.record(functionKey, holders)))
      .optional(),
    granularPermissionRoles: z
      .record(roleKey, z.record(address, z.record(functionKey, holders)))
      .optional(),
    skipRoles: z
      .record(roleKey, z.string().trim().min(1, 'a reason is required'))
      .optional(),
  })
  .strict()
  .superRefine((roles, ctx) => {
    const expected = new Set(
      Object.keys(roles.masterRoles ?? {}).map(roleHash),
    );
    for (const key of Object.keys(roles.skipRoles ?? {}))
      if (expected.has(roleHash(key)))
        ctx.addIssue({
          code: 'custom',
          path: ['skipRoles', key],
          message: 'role is both expected (masterRoles) and skipped',
        });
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
    ...(Object.fromEntries(
      DV_KEYS.map((k) => [k, dvConfig.optional()]),
    ) as Record<(typeof DV_KEYS)[number], z.ZodOptional<typeof dvConfig>>),
    ...(Object.fromEntries(
      RV_KEYS.map((k) => [k, rvConfig.optional()]),
    ) as Record<(typeof RV_KEYS)[number], z.ZodOptional<typeof rvConfig>>),
    depositVaults: z.record(address, dvEntry).optional(),
    redemptionVaults: z.record(address, rvEntry).optional(),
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

/** Rules of the address-keyed vault mappings */
function checkVaultMappings(cfg: ChainConfigShape, ctx: z.RefinementCtx) {
  const sides = [
    {
      mapping: 'depositVaults',
      keys: DV_KEYS,
      v1Only: DV_V1_ONLY_FIELDS,
      v2Only: DV_V2_ONLY_FIELDS,
    },
    {
      mapping: 'redemptionVaults',
      keys: RV_KEYS,
      v1Only: RV_V1_ONLY_FIELDS,
      v2Only: RV_V2_ONLY_FIELDS,
    },
  ] as const;
  const seen = new Map<string, string>();
  for (const { mapping, keys, v1Only, v2Only } of sides) {
    const entries = cfg[mapping];
    if (!entries) continue;
    const message = `cannot be combined with \`${mapping}\`: move it under the vault address`;
    for (const key of keys) {
      if (cfg[key] !== undefined)
        ctx.addIssue({ code: 'custom', path: [key], message });
      if (cfg.pausedFunctions?.[key] !== undefined)
        ctx.addIssue({
          code: 'custom',
          path: ['pausedFunctions', key],
          message,
        });
    }
    for (const [addr, entry] of Object.entries(entries)) {
      const other = seen.get(addr.toLowerCase());
      if (other)
        ctx.addIssue({
          code: 'custom',
          path: [mapping, addr],
          message: `same vault as ${other}`,
        });
      else seen.set(addr.toLowerCase(), `${mapping}.${addr}`);

      const version = entry.version ?? 'v1';
      const hint =
        version === 'v1' ? ' (set "version": "v2" for a v2 vault)' : '';
      if (version === 'v1' && entry.type && V2_ONLY_VAULT_TYPES.has(entry.type))
        ctx.addIssue({
          code: 'custom',
          path: [mapping, addr, 'type'],
          message: `${entry.type} exists only as a v2 vault${hint}`,
        });
      const fields: readonly string[] = version === 'v1' ? v2Only : v1Only;
      for (const field of fields)
        if ((entry as Record<string, unknown>)[field] !== undefined)
          ctx.addIssue({
            code: 'custom',
            path: [mapping, addr, field],
            message: `not a ${version} setting${hint}`,
          });
      const selectors =
        version === 'v1' ? V2_ONLY_SELECTORS : V1_ONLY_SELECTORS;
      for (const sel of Object.keys(entry.pausedFunctions ?? {})) {
        const name = selectors[sel.toLowerCase()];
        if (name)
          ctx.addIssue({
            code: 'custom',
            path: [mapping, addr, 'pausedFunctions', sel],
            message: `${name} does not exist on a ${version} vault${hint}`,
          });
      }
    }
  }
}

export const chainConfigSchema =
  chainConfigObject.superRefine(checkVaultMappings);

// ─── Network config ──────────────────────────────────────────────────────────

const acNetworkConfig = z
  .object({
    defaultDelay: uint.optional(),
    expectedRoles: expectedRoles.optional(),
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
    securityCouncil: z.array(address).optional(),
  })
  .strict();

export const networkConfigSchema = z
  .object({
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
