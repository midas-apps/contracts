import { constants } from 'ethers';
import { parseUnits } from 'ethers/lib/utils';

import { chainIds } from '../../../config';
import { DeploymentConfig } from '../common/types';

export const mREDeploymentConfig: DeploymentConfig = {
  genericConfigs: {
    customAggregator: {
      minAnswer: parseUnits('100000', 8),
      maxAnswer: parseUnits('160000', 8),
      maxAnswerDeviation: parseUnits('0.35', 8),
      description: 'mRE/USD',
    },
    // Monad has no adjusted feeds, both vaults use this data feed
    dataFeed: {
      minAnswer: parseUnits('129000', 8),
      maxAnswer: parseUnits('150000', 8),
      healthyDiff: 2592000,
    },
    // Base only: +10% dv / -12% rv holdback
    customAggregatorAdjustedDv: {
      adjustmentPercentage: parseUnits('10', 8),
      underlyingFeed: 'customFeed',
    },
    customAggregatorAdjustedRv: {
      adjustmentPercentage: parseUnits('-12', 8),
      underlyingFeed: 'customFeed',
    },
    dataFeedDv: {
      minAnswer: parseUnits('110000', 8),
      maxAnswer: parseUnits('150000', 8),
      healthyDiff: 2592000,
    },
    dataFeedRv: {
      minAnswer: parseUnits('110000', 8),
      maxAnswer: parseUnits('150000', 8),
      healthyDiff: 2592000,
    },
  },
  networkConfigs: {
    [chainIds.base]: {
      dv: {
        type: 'REGULAR',
        enableSanctionsList: true,
        feeReceiver: '0x80836A5191bB5FFA8A469Ae865578f0f31D9c8B1',
        tokensReceiver: '0x1d480DBf555C0B09A71b528077049CECD89e3beb',
        instantDailyLimit: parseUnits('80', 18),
        instantFee: parseUnits('0', 2),
        variationTolerance: parseUnits('13', 2),
        maxSupplyCap: constants.MaxUint256,
      },
      rvSwapper: {
        type: 'SWAPPER',
        enableSanctionsList: true,
        feeReceiver: '0x0461bD693caE49bE9d030E5c212e080F9c78B846',
        tokensReceiver: '0x1d480DBf555C0B09A71b528077049CECD89e3beb',
        requestRedeemer: '0xf56c22C08AeF386a868719C6Cc80a881b6534b02',
        instantDailyLimit: parseUnits('40', 18),
        instantFee: parseUnits('0.5', 2),
        variationTolerance: parseUnits('15', 2),
        fiatFlatFee: parseUnits('30', 18),
        fiatAdditionalFee: parseUnits('0.1', 2),
        liquidityProvider: '0x0461bD693caE49bE9d030E5c212e080F9c78B846',
        swapperVault: {
          mToken: 'mLIQUIDITY',
          redemptionVaultType: 'redemptionVaultMorpho',
        },
      },
      postDeploy: {
        addPaymentTokens: {
          vaults: [
            {
              paymentTokens: [
                {
                  token: 'usdc',
                  allowance: parseUnits('1000000000', 18),
                  fee: 0,
                  isStable: true,
                },
              ],
              type: 'depositVault',
            },
            {
              paymentTokens: [
                {
                  token: 'usdc',
                  allowance: parseUnits('1000000000', 18),
                  fee: 0,
                  isStable: true,
                },
              ],
              type: 'redemptionVaultSwapper',
            },
          ],
        },
        grantRoles: {
          tokenManagerAddress: '0x752c3Cf939cC33952140B0B749Cb288D051d1Ac6',
          vaultsManagerAddress: '0x2ACB4BdCbEf02f81BF713b696Ac26390d7f79A12',
          oracleManagerAddress: '0xa474D96f9c1e77A39D7EA157D61B57dCE7Cf7630',
          minBalanceExemptAddresses: [
            'redemptionVaultSwapper',
            '0x0461bD693caE49bE9d030E5c212e080F9c78B846',
          ],
        },
        addFeeWaived: [
          {
            fromVault: { mToken: 'mLIQUIDITY', type: 'redemptionVaultMorpho' },
            toWaive: [{ mToken: 'mRE', type: 'redemptionVaultSwapper' }],
          },
        ],
        greenlist: {
          depositVault: true,
          redemptionVaultSwapper: true,
        },
        pauseFunctions: {
          depositVault: ['depositRequest', 'depositRequestWithCustomRecipient'],
          redemptionVaultSwapper: ['redeemFiatRequest'],
        },
        setRoundData: {
          data: parseUnits('130000', 8),
        },
      },
    },
    [chainIds.monad]: {
      dv: {
        type: 'REGULAR',
        enableSanctionsList: false,
        feeReceiver: '0x80836A5191bB5FFA8A469Ae865578f0f31D9c8B1',
        tokensReceiver: '0x1d480DBf555C0B09A71b528077049CECD89e3beb',
        instantDailyLimit: parseUnits('80', 18),
        instantFee: parseUnits('0', 2),
        variationTolerance: parseUnits('13', 2),
        maxSupplyCap: constants.MaxUint256,
      },
      rvSwapper: {
        type: 'SWAPPER',
        enableSanctionsList: false,
        feeReceiver: '0x1d480DBf555C0B09A71b528077049CECD89e3beb',
        tokensReceiver: '0x1d480DBf555C0B09A71b528077049CECD89e3beb',
        requestRedeemer: '0xf56c22C08AeF386a868719C6Cc80a881b6534b02',
        instantDailyLimit: parseUnits('40', 18),
        instantFee: parseUnits('0.5', 2),
        variationTolerance: parseUnits('15', 2),
        minAmount: parseUnits('1', 18),
        fiatFlatFee: parseUnits('30', 18),
        fiatAdditionalFee: parseUnits('0.1', 2),
        liquidityProvider: 'dummy',
        swapperVault: 'dummy',
      },
      postDeploy: {
        addPaymentTokens: {
          vaults: [
            {
              paymentTokens: [
                {
                  token: 'usdc',
                  allowance: parseUnits('1000000000', 18),
                  fee: 0,
                  isStable: true,
                },
              ],
              type: 'depositVault',
            },
            {
              paymentTokens: [
                {
                  token: 'usdc',
                  allowance: parseUnits('1000000000', 18),
                  fee: 0,
                  isStable: true,
                },
              ],
              type: 'redemptionVaultSwapper',
            },
          ],
        },
        grantRoles: {
          tokenManagerAddress: '0x752c3Cf939cC33952140B0B749Cb288D051d1Ac6',
          vaultsManagerAddress: '0x2ACB4BdCbEf02f81BF713b696Ac26390d7f79A12',
          oracleManagerAddress: '0xa474D96f9c1e77A39D7EA157D61B57dCE7Cf7630',
          minBalanceExemptAddresses: [
            'redemptionVaultSwapper',
            '0x1d480DBf555C0B09A71b528077049CECD89e3beb',
          ],
        },
        greenlist: {
          depositVault: true,
          redemptionVaultSwapper: true,
        },
        pauseFunctions: {
          depositVault: ['depositInstant', 'depositInstantWithCustomRecipient'],
          redemptionVaultSwapper: [
            'redeemFiatRequest',
            'redeemInstant',
            'redeemInstantWithCustomRecipient',
          ],
        },
        setRoundData: {
          data: parseUnits('130000', 8),
        },
      },
    },
  },
};
