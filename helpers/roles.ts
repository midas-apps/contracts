import { constants } from 'ethers';
import { solidityKeccak256 } from 'ethers/lib/utils';

import { MTokenName } from '../config';

export const prefixes: Record<MTokenName, string> = {
  mTBILL: 'M_TBILL',
  mBASIS: 'M_BASIS',
  mBTC: 'M_BTC',
  mEDGE: 'M_EDGE',
  mMEV: 'M_MEV',
  mRE7: 'M_RE7',
  mRE7SOL: 'M_RE7SOL',
  mSL: 'M_SL',
  hbUSDT: 'HB_USDT',
  hbXAUt: 'HB_XAUT',
  mFONE: 'M_FONE',
  mHYPER: 'M_HYPER',
  mAPOLLO: 'M_APOLLO',
  mLIQUIDITY: 'M_LIQUIDITY',
  hypeETH: 'HYPE_ETH',
  hypeBTC: 'HYPE_BTC',
  hypeUSD: 'HYPE_USD',
  tETH: 'T_ETH',
  tUSDe: 'T_USDE',
  tBTC: 'T_BTC',
  mevBTC: 'MEV_BTC',
  lstHYPE: 'LST_HYPE',
  liquidHYPE: 'LIQUID_HYPE',
  TACmBTC: 'TAC_M_BTC',
  TACmEDGE: 'TAC_M_EDGE',
  TACmMEV: 'TAC_M_MEV',
  hbUSDC: 'HB_USDC',
  mFARM: 'M_FARM',
  wVLP: 'W_VLP',
  dnHYPE: 'DN_HYPE',
  kmiUSD: 'KMI_USD',
  msyrupUSD: 'M_SYRUP_USD',
  msyrupUSDp: 'M_SYRUP_USDP',
  dnPUMP: 'DN_PUMP',
  zeroGUSDV: 'ZEROG_USDV',
  zeroGETHV: 'ZEROG_ETHV',
  zeroGBTCV: 'ZEROG_BTCV',
  JIV: 'JIV',
  mRE7BTC: 'M_RE7BTC',
  kitUSD: 'KIT_USD',
  kitHYPE: 'KIT_HYPE',
  kitBTC: 'KIT_BTC',
  dnFART: 'DN_FART',
  mXRP: 'M_XRP',
  mWildUSD: 'M_WILD_USD',
  plUSD: 'PL_USD',
  splUSD: 'SPL_USD',
  tacTON: 'TAC_TON',
  wNLP: 'W_NLP',
  dnETH: 'DN_ETH',
  dnTEST: 'DN_TEST',
  // keeping an old naming as the name of token changed
  acremBTC1: 'ACRE_BTC',
  obeatUSD: 'OBEAT_USD',
  mEVUSD: 'M_EV_USD',
  cUSDO: 'C_USDO',
  mHyperETH: 'M_HYPER_ETH',
  mHyperBTC: 'M_HYPER_BTC',
  mPortofino: 'M_PORTOFINO',
  liquidRESERVE: 'LIQUID_RESERVE',
  mKRalpha: 'M_KRALPHA',
  sLINJ: 'SL_INJ',
  mROX: 'M_ROX',
  weEUR: 'WE_EUR',
  mTU: 'M_TU',
  mM1USD: 'M_M1_USD',
  mRe7ETH: 'M_RE7ETH',
  mGLOBAL: 'M_GLOBAL',
  bondUSD: 'BOND_USD',
  bondETH: 'BOND_ETH',
  bondBTC: 'BOND_BTC',
  mTEST: 'M_TEST',
  stockMarketTRBasisTrade: 'STOCK_MARKET_TR_BASIS_TRADE',
  carryTradeUSDTRYLeverage: 'CARRY_TRADE_USD_TRY_LEVERAGE',
  mEVETH: 'M_EV_ETH',
  liquidRWA: 'LIQUID_RWA',
  mWIN: 'M_WIN',
  qHVNUSD: 'Q_HVN_USD',
  mGLO: 'M_GLO',
  sGold: 'S_GOLD',
  turtlePST: 'TURTLE_PST',
  mM1BTC: 'M_M1_BTC',
  mGLOeuro: 'M_GLO_EURO',
  mALPHA: 'M_ALPHA',
  Re7YIELD: 'RE7_YIELD',
  Re7BTC: 'RE7_BTC',
  Re7ETH: 'RE7_ETH',
  mArb: 'M_ARB',
  mArbBTC: 'M_ARB_BTC',
  mArbETH: 'M_ARB_ETH',
  mFTAC: 'M_FTAC',
  moriniGoldYield: 'MORINI_GOLD_YIELD',
  moriniBTCYield: 'MORINI_BTC_YIELD',
  radUSD: 'RAD_USD',
  radYC: 'RAD_YC',
  dvUSD: 'DV_USD',
};

const mappedTokenNames: Partial<Record<MTokenName, string>> = {
  mFONE: 'mF-ONE',
};

/**
 * Products whose vaults use a product-specific (a.k.a. "separated")
 * greenlist role `<PREFIX>_GREENLISTED_ROLE` instead of the shared common
 * `GREENLISTED_ROLE`. v2 vaults receive it as the `greenlistedRole`
 * constructor arg (see `getRolesNamesForToken().greenlisted`).
 */
export const tokenLevelGreenlistTokens: MTokenName[] = [
  'mGLOBAL',
  'mTEST',
  'mWIN',
  'qHVNUSD',
  'mGLO',
  'mGLOeuro',
  'mArb',
  'mArbBTC',
  'mArbETH',
  'mFTAC',
  'radUSD',
  'radYC',
];

/**
 * Products that intentionally REUSE another product's greenlist role rather
 * than minting their own. The greenlist role name is derived from the source
 * token's prefix, while every other role stays on the token's own prefix.
 *
 * mGLO shares mGLOBAL's greenlist (`M_GLOBAL_GREENLISTED_ROLE`).
 */
export const sharedGreenlistRoleSource: Partial<
  Record<MTokenName, MTokenName>
> = {
  mGLO: 'mGLOBAL',
  mGLOeuro: 'mGLOBAL',
  mArbBTC: 'mArb',
  mArbETH: 'mArb',
  mFTAC: 'mGLOBAL',
  radYC: 'radUSD',
};

export const customGreenlistRoleNames: Partial<Record<MTokenName, string>> = {
  radUSD: 'RADIAL_GREENLISTED_ROLE',
};

/** Products that have a full redemption vault. Only they have the role `fullRedemptionVaultAdmin` */
export const fullRedemptionVaultTokens: MTokenName[] = [];

/**
 * Operator (role admin) of a token-level greenlist role. Keyed by the
 * greenlist role source token, so the products sharing the greenlist role
 * share its operator too (radYC -> radUSD). Token-level greenlist roles
 * not listed here stay administered by `DEFAULT_ADMIN_ROLE`
 */
export const customGreenlistOperatorRoleNames: Partial<
  Record<MTokenName, string>
> = {
  radUSD: 'RADIAL_GREENLIST_OPERATOR_ROLE',
};

const getGreenlistRoleSource = (token: MTokenName): MTokenName =>
  sharedGreenlistRoleSource[token] ?? token;

/**
 * Greenlist role of a product: the common `GREENLISTED_ROLE` unless the
 * product is listed in `tokenLevelGreenlistTokens`
 */
const getGreenlistRoleName = (token: MTokenName): string => {
  if (!tokenLevelGreenlistTokens.includes(token)) {
    return getRolesNamesCommon().greenlisted;
  }

  const greenlistToken = getGreenlistRoleSource(token);
  if (customGreenlistRoleNames[greenlistToken]) {
    return customGreenlistRoleNames[greenlistToken]!;
  }
  const restPrefix =
    greenlistToken === 'mTBILL' ? '' : prefixes[greenlistToken] + '_';
  return `${restPrefix}GREENLISTED_ROLE`;
};

/**
 * Dedicated operator of the product token-level greenlist role, if any
 */
const getGreenlistOperatorRoleName = (
  token: MTokenName,
): string | undefined => {
  if (!tokenLevelGreenlistTokens.includes(token)) return undefined;

  return customGreenlistOperatorRoleNames[getGreenlistRoleSource(token)];
};

type TokenRoles = {
  minter: string;
  burner: string;
  tokenManager: string;
  depositVaultAdmin: string;
  redemptionVaultAdmin: string;
  fullRedemptionVaultAdmin?: string;
  customFeedAdmin: string;
  greenlisted: string;
  /** set only for the products with a dedicated greenlist operator role */
  greenlistedOperator?: string;
  minBalanceExempt: string;
};

type CommonRoles = {
  blacklisted: string;
  greenlisted: string;
  greenlistedOperator: string;
  blacklistedOperator: string;
  defaultAdmin: string;
  pauseAdmin: string;
  securityCouncilManager: string;
  timelockOperationPauser: string;
};

type IntegrationRoles = {
  infinifiMGCustomFeedAdmin: string;
};

type AllRoles = {
  common: CommonRoles;
  tokenRoles: Record<MTokenName, TokenRoles>;
  integration: IntegrationRoles;
};

const keccak256 = (role: string) => {
  return solidityKeccak256(['string'], [role]);
};

export const getRolesNamesForToken = (token: MTokenName): TokenRoles => {
  const isMTBILL = token === 'mTBILL';
  const isTAC = token.startsWith('TAC');

  const tokenPrefix = prefixes[token];
  const restPrefix = isMTBILL ? '' : tokenPrefix + '_';
  const greenlistedOperator = getGreenlistOperatorRoleName(token);

  return {
    minter: `${tokenPrefix}_MINT_OPERATOR_ROLE`,
    burner: `${tokenPrefix}_BURN_OPERATOR_ROLE`,
    tokenManager: `${tokenPrefix}_TOKEN_MANAGER_ROLE`,
    customFeedAdmin: `${tokenPrefix}_CUSTOM_AGGREGATOR_FEED_ADMIN_ROLE`,
    depositVaultAdmin: `${restPrefix}DEPOSIT_VAULT_ADMIN_ROLE`,
    redemptionVaultAdmin: `${restPrefix}REDEMPTION_VAULT_ADMIN_ROLE`,
    ...(fullRedemptionVaultTokens.includes(token)
      ? {
          fullRedemptionVaultAdmin: `${restPrefix}FULL_REDEMPTION_VAULT_ADMIN_ROLE`,
        }
      : {}),
    greenlisted: getGreenlistRoleName(token),
    ...(greenlistedOperator ? { greenlistedOperator } : {}),
    minBalanceExempt: `${tokenPrefix}_MIN_BALANCE_EXEMPT_ROLE`,
  };
};
export const getRolesNamesCommon = (): CommonRoles => {
  return {
    defaultAdmin: 'DEFAULT_ADMIN_ROLE',
    greenlisted: 'GREENLISTED_ROLE',
    greenlistedOperator: 'GREENLIST_OPERATOR_ROLE',
    blacklisted: 'BLACKLISTED_ROLE',
    blacklistedOperator: 'BLACKLIST_OPERATOR_ROLE',
    pauseAdmin: 'PAUSE_ADMIN_ROLE',
    securityCouncilManager: 'SECURITY_COUNCIL_MANAGER_ROLE',
    timelockOperationPauser: 'TIMELOCK_OPERATION_PAUSER_ROLE',
  };
};

export const getRoleHashOrEmpty = (role: string | undefined | null) => {
  return role ? keccak256(role) : '-';
};

const getRolesHashes = (
  roles: Record<string, string | Record<string, string> | null>,
): Record<string, string | Record<string, string>> => {
  return Object.fromEntries(
    Object.entries(roles).map(([key, value]) => {
      return [
        key,
        typeof value === 'string' || value === null
          ? getRoleHashOrEmpty(value)
          : (getRolesHashes(value) as Record<string, string>),
      ];
    }),
  );
};

export const getRolesForToken = (token: MTokenName): TokenRoles => {
  const rolesNames = getRolesNamesForToken(token);
  return getRolesHashes(rolesNames) as TokenRoles;
};

/**
 * v1 product roles that have no use in v2. Kept out of `TokenRoles` so they
 * are never granted, dumped or passed to the contracts
 */
type LegacyTokenRoles = {
  /** replaced by the token manager role */
  pauser: string;
};

export const getLegacyRolesNamesForToken = (
  token: MTokenName,
): LegacyTokenRoles => {
  return {
    pauser: `${prefixes[token]}_PAUSE_OPERATOR_ROLE`,
  };
};

export const getLegacyRolesForToken = (token: MTokenName): LegacyTokenRoles => {
  return getRolesHashes(getLegacyRolesNamesForToken(token)) as LegacyTokenRoles;
};

export const getRolesNamesIntegration = (): IntegrationRoles => {
  return {
    infinifiMGCustomFeedAdmin: 'INFINIFI_MG_CUSTOM_AGGREGATOR_FEED_ADMIN_ROLE',
  };
};

export const getAllRoles = (): AllRoles => {
  const rolesNamesCommon = getRolesNamesCommon();
  const rolesNamesIntegration = getRolesNamesIntegration();
  return {
    common: {
      defaultAdmin: constants.HashZero,
      greenlisted: keccak256(rolesNamesCommon.greenlisted),
      greenlistedOperator: keccak256(rolesNamesCommon.greenlistedOperator),
      blacklisted: keccak256(rolesNamesCommon.blacklisted),
      blacklistedOperator: keccak256(rolesNamesCommon.blacklistedOperator),
      pauseAdmin: keccak256(rolesNamesCommon.pauseAdmin),
      securityCouncilManager: keccak256(
        rolesNamesCommon.securityCouncilManager,
      ),
      timelockOperationPauser: keccak256(
        rolesNamesCommon.timelockOperationPauser,
      ),
    },
    tokenRoles: Object.fromEntries(
      Object.keys(prefixes).map((token) => [
        mappedTokenNames[token as MTokenName] ?? token,
        getRolesForToken(token as MTokenName),
      ]),
    ) as Record<MTokenName, TokenRoles>,
    integration: {
      infinifiMGCustomFeedAdmin: keccak256(
        rolesNamesIntegration.infinifiMGCustomFeedAdmin,
      ),
    },
  };
};

/**
 * Roles that must be marked as user facing on MidasAccessControl on top of the
 * ones `initializeV2` always sets (common GREENLISTED_ROLE and BLACKLISTED_ROLE):
 * the greenlisted roles of the `tokenLevelGreenlistTokens` products and every
 * min balance exempt role. Derived from the generated role registry, so it is
 * the same on every network.
 */
export const getAllUserFacingRoles = (): string[] => {
  const { common, tokenRoles } = getAllRoles();

  const setByInitializer = new Set([common.greenlisted, common.blacklisted]);

  return [
    ...new Set(
      Object.values(tokenRoles).flatMap((roles) => [
        roles.greenlisted,
        roles.minBalanceExempt,
      ]),
    ),
  ].filter((role) => !setByInitializer.has(role));
};
