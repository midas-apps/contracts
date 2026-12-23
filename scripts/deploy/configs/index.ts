import { acremBTC1DeploymentConfig } from './acremBTC1';
import { bondBTCDeploymentConfig } from './bondBTC';
import { bondETHDeploymentConfig } from './bondETH';
import { bondUSDDeploymentConfig } from './bondUSD';
import { carryTradeUSDTRYLeverageDeploymentConfig } from './carryTradeUSDTRYLeverage';
import { cUSDODeploymentConfig } from './cUSDO';
import {
  deploymentConfigNames,
  isNamedDeploymentConfigName,
} from './deployment-profiles';
import { dnETHDeploymentConfig } from './dnETH';
import { dnFARTDeploymentConfig } from './dnFART';
import { dnHYPEDeploymentConfig } from './dnHYPE';
import { dnPUMPDeploymentConfig } from './dnPUMP';
import { dnTESTDeploymentConfig } from './dnTEST';
import { dvUSDDeploymentConfig } from './dvUSD';
import { hbUSDCDeploymentConfig } from './hbUSDC';
import { hbUSDTDeploymentConfig } from './hbUSDT';
import { hbXAUtDeploymentConfig } from './hbXAUt';
import { hypeBTCDeploymentConfig } from './hypeBTC';
import { hypeETHDeploymentConfig } from './hypeETH';
import { hypeUSDDeploymentConfig } from './hypeUSD';
import { JIVDeploymentConfig } from './JIV';
import { kitBTCDeploymentConfig } from './kitBTC';
import { kitHYPEDeploymentConfig } from './kitHYPE';
import { kitUSDDeploymentConfig } from './kitUSD';
import { kmiUSDDeploymentConfig } from './kmiUSD';
import { liquidDeFiDeploymentConfig } from './liquidDeFi';
import { liquidHYPEDeploymentConfig } from './liquidHYPE';
import { liquidRESERVEDeploymentConfig } from './liquidRESERVE';
import { liquidRWADeploymentConfig } from './liquidRWA';
import { lstHYPEDeploymentConfig } from './lstHYPE';
import { mALPHADeploymentConfig } from './mALPHA';
import { mAPOLLODeploymentConfig } from './mAPOLLO';
import { mArbDeploymentConfig } from './mArb';
import { mArbBTCDeploymentConfig } from './mArbBTC';
import { mArbETHDeploymentConfig } from './mArbETH';
import { mBASISDeploymentConfig } from './mBASIS';
import { mBTCDeploymentConfig } from './mBTC';
import { mEDGEDeploymentConfig } from './mEDGE';
import { mevBTCDeploymentConfig } from './mevBTC';
import { mEVETHDeploymentConfig } from './mEVETH';
import { mEVUSDDeploymentConfig } from './mEVUSD';
import { mFARMDeploymentConfig } from './mFARM';
import { mFONEDeploymentConfig, mFONEUnloopDeploymentConfig } from './mFONE';
import { mFTACDeploymentConfig } from './mFTAC';
import {
  mGLODeploymentConfig,
  mGLODialecticDeploymentConfig,
  mGLO3FDeploymentConfig,
} from './mGLO';
import {
  mGLOBALDeploymentConfig,
  mGLOBALDialecticDeploymentConfig,
} from './mGLOBAL';
import { mGLOeuroDeploymentConfig } from './mGLOeuro';
import { mHYPERDeploymentConfig } from './mHYPER';
import { mHyperBTCDeploymentConfig } from './mHyperBTC';
import { mHyperETHDeploymentConfig } from './mHyperETH';
import { mKRalphaDeploymentConfig } from './mKRalpha';
import { mLIQUIDITYDeploymentConfig } from './mLIQUIDITY';
import { mM1BTCDeploymentConfig } from './mM1BTC';
import { mM1USDDeploymentConfig } from './mM1USD';
import { mMEVDeploymentConfig } from './mMEV';
import { moriniBTCYieldDeploymentConfig } from './moriniBTCYield';
import { moriniGoldYieldDeploymentConfig } from './moriniGoldYield';
import { mPortofinoDeploymentConfig } from './mPortofino';
import { mREDeploymentConfig } from './mRE';
import { mRE7DeploymentConfig } from './mRE7';
import { mRE7BTCDeploymentConfig } from './mRE7BTC';
import { mRe7ETHDeploymentConfig } from './mRe7ETH';
import { mRE7SOLDeploymentConfig } from './mRE7SOL';
import { mROXDeploymentConfig } from './mROX';
import { mSLDeploymentConfig } from './mSL';
import { msyrupUSDDeploymentConfig } from './msyrupUSD';
import { msyrupUSDpDeploymentConfig } from './msyrupUSDp';
import { mTBILLDeploymentConfig } from './mTBILL';
import { mTESTDeploymentConfig } from './mTEST';
import { mTUDeploymentConfig } from './mTU';
import { mWildUSDDeploymentConfig } from './mWildUSD';
import { mWINDeploymentConfig, mWINDialecticDeploymentConfig } from './mWIN';
import { mXRPDeploymentConfig } from './mXRP';
import { obeatUSDDeploymentConfig } from './obeatUSD';
import { plUSDDeploymentConfig } from './plUSD';
import { qHVNUSDDeploymentConfig } from './qHVNUSD';
import { radUSDDeploymentConfig } from './radUSD';
import { radYCDeploymentConfig } from './radYC';
import { Re7BTCDeploymentConfig } from './Re7BTC';
import { Re7ETHDeploymentConfig } from './Re7ETH';
import { Re7YIELDDeploymentConfig } from './Re7YIELD';
import { sdvUSDDeploymentConfig } from './sdvUSD';
import { sGoldDeploymentConfig } from './sGold';
import { sLINJDeploymentConfig } from './sLINJ';
import { splUSDDeploymentConfig } from './splUSD';
import { stockMarketTRBasisTradeDeploymentConfig } from './stockMarketTRBasisTrade';
import { TACmBTCDeploymentConfig } from './tac/TACmBTC';
import { TACmEDGEDeploymentConfig } from './tac/TACmEDGE';
import { TACmMEVDeploymentConfig } from './tac/TACmMEV';
import { tacTONDeploymentConfig } from './tacTON';
import { tBTCDeploymentConfig } from './tBTC';
import { tETHDeploymentConfig } from './tETH';
import { turtlePSTDeploymentConfig } from './turtlePST';
import { tUSDeDeploymentConfig } from './tUSDe';
import { weEURDeploymentConfig } from './weEUR';
import { wNLPDeploymentConfig } from './wNLP';
import { wVLPDeploymentConfig } from './wVLP';
import { zeroGBTCVDeploymentConfig } from './zeroGBTCV';
import { zeroGETHVDeploymentConfig } from './zeroGETHV';
import { zeroGUSDVDeploymentConfig } from './zeroGUSDV';

import { MTokenName } from '../../../config';
import { DeploymentConfig } from '../common/types';

export const configsPerToken: Record<MTokenName, DeploymentConfig> = {
  mTBILL: mTBILLDeploymentConfig,
  mLIQUIDITY: mLIQUIDITYDeploymentConfig,
  mBASIS: mBASISDeploymentConfig,
  mSL: mSLDeploymentConfig,
  hbUSDT: hbUSDTDeploymentConfig,
  mBTC: mBTCDeploymentConfig,
  mEDGE: mEDGEDeploymentConfig,
  mFONE: mFONEDeploymentConfig,
  mHYPER: mHYPERDeploymentConfig,
  mAPOLLO: mAPOLLODeploymentConfig,
  mMEV: mMEVDeploymentConfig,
  mRE7: mRE7DeploymentConfig,
  TACmBTC: TACmBTCDeploymentConfig,
  TACmEDGE: TACmEDGEDeploymentConfig,
  TACmMEV: TACmMEVDeploymentConfig,
  hypeETH: hypeETHDeploymentConfig,
  hypeBTC: hypeBTCDeploymentConfig,
  hypeUSD: hypeUSDDeploymentConfig,
  tETH: tETHDeploymentConfig,
  tUSDe: tUSDeDeploymentConfig,
  tBTC: tBTCDeploymentConfig,
  hbXAUt: hbXAUtDeploymentConfig,
  mRE7SOL: mRE7SOLDeploymentConfig,
  mevBTC: mevBTCDeploymentConfig,
  lstHYPE: lstHYPEDeploymentConfig,
  liquidHYPE: liquidHYPEDeploymentConfig,
  hbUSDC: hbUSDCDeploymentConfig,
  mFARM: mFARMDeploymentConfig,
  wVLP: wVLPDeploymentConfig,
  dnHYPE: dnHYPEDeploymentConfig,
  kmiUSD: kmiUSDDeploymentConfig,
  msyrupUSD: msyrupUSDDeploymentConfig,
  msyrupUSDp: msyrupUSDpDeploymentConfig,
  dnPUMP: dnPUMPDeploymentConfig,
  zeroGUSDV: zeroGUSDVDeploymentConfig,
  zeroGETHV: zeroGETHVDeploymentConfig,
  zeroGBTCV: zeroGBTCVDeploymentConfig,
  JIV: JIVDeploymentConfig,
  mRE7BTC: mRE7BTCDeploymentConfig,
  kitUSD: kitUSDDeploymentConfig,
  kitHYPE: kitHYPEDeploymentConfig,
  kitBTC: kitBTCDeploymentConfig,
  dnFART: dnFARTDeploymentConfig,
  mXRP: mXRPDeploymentConfig,
  acremBTC1: acremBTC1DeploymentConfig,
  mWildUSD: mWildUSDDeploymentConfig,
  plUSD: plUSDDeploymentConfig,
  splUSD: splUSDDeploymentConfig,
  tacTON: tacTONDeploymentConfig,
  wNLP: wNLPDeploymentConfig,
  dnETH: dnETHDeploymentConfig,
  dnTEST: dnTESTDeploymentConfig,
  obeatUSD: obeatUSDDeploymentConfig,
  mEVUSD: mEVUSDDeploymentConfig,
  cUSDO: cUSDODeploymentConfig,
  mHyperETH: mHyperETHDeploymentConfig,
  mHyperBTC: mHyperBTCDeploymentConfig,
  mPortofino: mPortofinoDeploymentConfig,
  liquidRESERVE: liquidRESERVEDeploymentConfig,
  mKRalpha: mKRalphaDeploymentConfig,
  sLINJ: sLINJDeploymentConfig,
  mROX: mROXDeploymentConfig,
  weEUR: weEURDeploymentConfig,
  mTU: mTUDeploymentConfig,
  mM1USD: mM1USDDeploymentConfig,
  mRe7ETH: mRe7ETHDeploymentConfig,
  mGLOBAL: mGLOBALDeploymentConfig,
  bondUSD: bondUSDDeploymentConfig,
  bondETH: bondETHDeploymentConfig,
  bondBTC: bondBTCDeploymentConfig,
  mTEST: mTESTDeploymentConfig,
  stockMarketTRBasisTrade: stockMarketTRBasisTradeDeploymentConfig,
  carryTradeUSDTRYLeverage: carryTradeUSDTRYLeverageDeploymentConfig,
  mEVETH: mEVETHDeploymentConfig,
  liquidRWA: liquidRWADeploymentConfig,
  mWIN: mWINDeploymentConfig,
  qHVNUSD: qHVNUSDDeploymentConfig,
  mGLO: mGLODeploymentConfig,
  sGold: sGoldDeploymentConfig,
  turtlePST: turtlePSTDeploymentConfig,
  mM1BTC: mM1BTCDeploymentConfig,
  mGLOeuro: mGLOeuroDeploymentConfig,
  mALPHA: mALPHADeploymentConfig,
  Re7YIELD: Re7YIELDDeploymentConfig,
  Re7BTC: Re7BTCDeploymentConfig,
  Re7ETH: Re7ETHDeploymentConfig,
  mArb: mArbDeploymentConfig,
  mArbETH: mArbETHDeploymentConfig,
  mArbBTC: mArbBTCDeploymentConfig,
  mFTAC: mFTACDeploymentConfig,
  moriniGoldYield: moriniGoldYieldDeploymentConfig,
  moriniBTCYield: moriniBTCYieldDeploymentConfig,
  radUSD: radUSDDeploymentConfig,
  radYC: radYCDeploymentConfig,
  dvUSD: dvUSDDeploymentConfig,
  sdvUSD: sdvUSDDeploymentConfig,
  liquidDeFi: liquidDeFiDeploymentConfig,
  mRE: mREDeploymentConfig,
};

type NamedDeploymentConfig = {
  configsPerToken: Partial<Record<MTokenName, DeploymentConfig>>;
};

const namedDeploymentConfigs: Record<
  (typeof deploymentConfigNames)[number],
  NamedDeploymentConfig
> = {
  'mfone-unloop': {
    configsPerToken: {
      mFONE: mFONEUnloopDeploymentConfig,
    },
  },
  'mglobal-dialectic': {
    configsPerToken: {
      mGLOBAL: mGLOBALDialecticDeploymentConfig,
    },
  },
  'mwin-dialectic': {
    configsPerToken: {
      mWIN: mWINDialecticDeploymentConfig,
    },
  },
  'mglo-dialectic': {
    configsPerToken: {
      mGLO: mGLODialecticDeploymentConfig,
    },
  },
  'mglo-3f': {
    configsPerToken: {
      mGLO: mGLO3FDeploymentConfig,
    },
  },
};

const getNamedDeploymentConfig = (deploymentConfigName?: string) => {
  if (!deploymentConfigName || deploymentConfigName === 'default') {
    return undefined;
  }

  if (!isNamedDeploymentConfigName(deploymentConfigName)) {
    throw new Error(
      `Unknown deployment config "${deploymentConfigName}". Available configs: default, ${deploymentConfigNames.join(
        ', ',
      )}`,
    );
  }

  return namedDeploymentConfigs[deploymentConfigName];
};

export const getDeploymentConfigForToken = (
  token: MTokenName,
  deploymentConfigName?: string,
): DeploymentConfig => {
  const namedDeploymentConfig = getNamedDeploymentConfig(deploymentConfigName);

  if (!namedDeploymentConfig) {
    return configsPerToken[token];
  }

  const config = namedDeploymentConfig.configsPerToken[token];

  if (!config) {
    throw new Error(
      `Deployment config "${deploymentConfigName}" is not available for ${token}`,
    );
  }

  return config;
};
