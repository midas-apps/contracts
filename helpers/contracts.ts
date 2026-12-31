import { MTokenName } from '../config';
import { VaultType } from '../config/constants/addresses';

export type TokenContractNames = {
  dv: string;
  dvUstb: string;
  dvAave: string;
  dvMorpho: string;
  dvMToken: string;
  rv: string;
  rvSwapper: string;
  rvMToken: string;
  rvBuidl: string;
  rvUstb: string;
  rvAave: string;
  rvMorpho: string;
  dataFeed?: string;
  dataFeedComposite?: string;
  dataFeedMultiply?: string;
  customAggregator?: string;
  customAggregatorGrowth?: string;
  token: string;
  roles: string;
};

type CommonContractNames = Omit<TokenContractNames, 'token'> & {
  ac: string;
  customAggregator: string;
  customAggregatorAdjusted: string;
  layerZero: {
    oftAdapter: string;
    vaultComposer: string;
  };
};

const vaultTypeToContractNameMap: Record<VaultType, string> = {
  redemptionVault: 'rv',
  redemptionVaultSwapper: 'rvSwapper',
  redemptionVaultMToken: 'rvMToken',
  redemptionVaultUstb: 'rvUstb',
  depositVault: 'dv',
  depositVaultUstb: 'dvUstb',
  depositVaultAave: 'dvAave',
  depositVaultMorpho: 'dvMorpho',
  depositVaultMToken: 'dvMToken',
  redemptionVaultBuidl: 'rvBuidl',
  redemptionVaultAave: 'rvAave',
  redemptionVaultMorpho: 'rvMorpho',
};

export const vaultTypes = Object.keys(
  vaultTypeToContractNameMap,
) as VaultType[];

export const vaultTypeToContractName = (
  vaultType: VaultType,
): string | undefined => {
  return vaultTypeToContractNameMap[vaultType];
};

export const contractNameToVaultType = (
  contractName: string,
): VaultType | undefined => {
  return Object.entries(vaultTypeToContractNameMap).find(
    ([, value]) => value === contractName,
  )?.[0] as VaultType | undefined;
};

export const contractNamesPrefixes: Record<MTokenName, string> = {
  mTBILL: 'MTBill',
  mBASIS: 'MBasis',
  mBTC: 'MBtc',
  mEDGE: 'MEdge',
  mRE7: 'MRe7',
  mRE7SOL: 'MRe7Sol',
  mMEV: 'MMev',
  mSL: 'MSl',
  mFONE: 'MFOne',
  mHYPER: 'MHyper',
  mAPOLLO: 'MApollo',
  hbUSDT: 'HBUsdt',
  hbXAUt: 'HBXaut',
  mLIQUIDITY: 'MLiquidity',
  hypeETH: 'HypeEth',
  hypeBTC: 'HypeBtc',
  hypeUSD: 'HypeUsd',
  TACmBTC: 'TACmBtc',
  TACmEDGE: 'TACmEdge',
  TACmMEV: 'TACmMev',
  tETH: 'TEth',
  tUSDe: 'TUsde',
  tBTC: 'TBtc',
  mevBTC: 'MevBtc',
  lstHYPE: 'LstHype',
  liquidHYPE: 'LiquidHype',
  hbUSDC: 'HBUsdc',
  mFARM: 'MFarm',
  wVLP: 'WVLP',
  dnHYPE: 'DnHype',
  kmiUSD: 'KmiUsd',
  msyrupUSD: 'MSyrupUsd',
  msyrupUSDp: 'MSyrupUsdp',
  dnPUMP: 'DnPump',
  zeroGUSDV: 'ZeroGUsdv',
  zeroGETHV: 'ZeroGEthv',
  zeroGBTCV: 'ZeroGBtcv',
  JIV: 'Jiv',
  mRE7BTC: 'MRe7Btc',
  kitUSD: 'KitUsd',
  kitHYPE: 'KitHype',
  kitBTC: 'KitBtc',
  dnFART: 'DnFart',
  mXRP: 'MXrp',
  mWildUSD: 'MWildUsd',
  plUSD: 'PlUsd',
  splUSD: 'SplUsd',
  tacTON: 'TacTon',
  wNLP: 'WNlp',
  dnETH: 'DnEth',
  dnTEST: 'DnTest',
  acremBTC1: 'AcreMBtc1',
  obeatUSD: 'ObeatUsd',
  mEVUSD: 'MEvUsd',
  cUSDO: 'CUsdo',
  mHyperETH: 'MHyperEth',
  mHyperBTC: 'MHyperBtc',
  mPortofino: 'MPortofino',
  liquidRESERVE: 'LiquidReserve',
  mKRalpha: 'MKRalpha',
  sLINJ: 'SLInj',
  mROX: 'MRox',
  weEUR: 'WeEur',
  mTU: 'MTu',
  mM1USD: 'MM1Usd',
  mRe7ETH: 'MRe7Eth',
  mGLOBAL: 'MGlobal',
  bondUSD: 'BondUsd',
  bondETH: 'BondEth',
  bondBTC: 'BondBtc',
  mTEST: 'MTest',
  stockMarketTRBasisTrade: 'StockMarketTRBasisTrade',
  carryTradeUSDTRYLeverage: 'CarryTradeUsdTryLeverage',
  mEVETH: 'MEvEth',
  liquidRWA: 'LiquidRwa',
  mWIN: 'MWin',
  qHVNUSD: 'QHVNUsd',
  mGLO: 'MGlo',
  sGold: 'SGold',
  turtlePST: 'TurtlePst',
  mM1BTC: 'MM1Btc',
  mGLOeuro: 'MGloEuro',
  mALPHA: 'MAlpha',
  Re7YIELD: 'Re7YIELD',
  Re7BTC: 'Re7BTC',
  Re7ETH: 'Re7ETH',
  mArb: 'MArb',
  mArbBTC: 'MArbBTC',
  mArbETH: 'MArbETH',
  mFTAC: 'MFTac',
  moriniGoldYield: 'MoriniGoldYield',
  moriniBTCYield: 'MoriniBTCYield',
  radUSD: 'RadUsd',
  radYC: 'RadYc',
  dvUSD: 'DvUsd',
  sdvUSD: 'SdvUsd',
  liquidDeFi: 'LiquidDefi',
};

export const getCommonContractNames = (): CommonContractNames => {
  return {
    ac: 'MidasAccessControl',
    dv: 'DepositVault',
    dvUstb: 'DepositVaultWithUSTB',
    dvAave: 'DepositVaultWithAave',
    dvMorpho: 'DepositVaultWithMorpho',
    dvMToken: 'DepositVaultWithMToken',
    rv: 'RedemptionVault',
    rvSwapper: 'RedemptionVaultWithSwapper',
    rvMToken: 'RedemptionVaultWithMToken',
    rvBuidl: 'RedemptionVaultWIthBUIDL',
    rvUstb: 'RedemptionVaultWithUSTB',
    rvAave: 'RedemptionVaultWithAave',
    rvMorpho: 'RedemptionVaultWithMorpho',
    dataFeed: 'DataFeed',
    customAggregator: 'CustomAggregatorV3CompatibleFeed',
    customAggregatorGrowth: 'CustomAggregatorV3CompatibleFeedGrowth',
    customAggregatorAdjusted: 'CustomAggregatorV3CompatibleFeedAdjusted',
    roles: 'MidasAccessControlRoles',
    dataFeedComposite: 'CompositeDataFeed',
    dataFeedMultiply: 'CompositeDataFeedMultiply',
    layerZero: {
      oftAdapter: 'MidasLzMintBurnOFTAdapter',
      vaultComposer: 'MidasLzVaultComposerSync',
    },
  };
};

export const getTokenContractNames = (
  token: MTokenName,
): TokenContractNames => {
  const commonContractNames = getCommonContractNames();
  const prefix = contractNamesPrefixes[token];

  const isMtbill = token === 'mTBILL';
  const isTac = token.startsWith('TAC');
  const tokenPrefix = isMtbill ? '' : prefix;

  return {
    dv: `${tokenPrefix}${commonContractNames.dv}`,
    dvUstb: `${tokenPrefix}${commonContractNames.dvUstb}`,
    dvAave: `${tokenPrefix}${commonContractNames.dvAave}`,
    dvMorpho: `${tokenPrefix}${commonContractNames.dvMorpho}`,
    dvMToken: `${tokenPrefix}${commonContractNames.dvMToken}`,
    rv: `${tokenPrefix}${commonContractNames.rv}`,
    rvSwapper: `${tokenPrefix}${commonContractNames.rvSwapper}`,
    rvMToken: `${tokenPrefix}${commonContractNames.rvMToken}`,
    rvBuidl: `${tokenPrefix}${commonContractNames.rvBuidl}`,
    rvUstb: `${tokenPrefix}${commonContractNames.rvUstb}`,
    rvAave: `${tokenPrefix}${commonContractNames.rvAave}`,
    rvMorpho: `${tokenPrefix}${commonContractNames.rvMorpho}`,
    dataFeed: isTac ? undefined : `${prefix}${commonContractNames.dataFeed}`,
    customAggregator: isTac ? undefined : `${prefix}CustomAggregatorFeed`,
    customAggregatorGrowth: isTac
      ? undefined
      : `${prefix}CustomAggregatorFeedGrowth`,
    token: `${token}`,
    roles: `${prefix}${commonContractNames.roles}`,
  };
};
