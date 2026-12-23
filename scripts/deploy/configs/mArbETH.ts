import { hours } from '@nomicfoundation/hardhat-network-helpers/dist/src/helpers/time/duration';
import { constants } from 'ethers';
import { parseUnits } from 'ethers/lib/utils';

import { chainIds } from '../../../config';
import { DeploymentConfig } from '../common/types';

export const mArbETHDeploymentConfig: DeploymentConfig = {
  genericConfigs: {
    customAggregator: {
      minAnswer: parseUnits('0.1', 8),
      maxAnswer: parseUnits('10', 8),
      maxAnswerDeviation: parseUnits('1.03', 8),
      description: 'mArbETH/ETH',
    },
    dataFeed: {
      minAnswer: parseUnits('0.9', 8),
      maxAnswer: parseUnits('1.08', 8),
      healthyDiff: 2592000,
    },
  },
  networkConfigs: {
    [chainIds.main]: {
      dv: {
        type: 'REGULAR',
        enableSanctionsList: true,
        feeReceiver: '0x0712A48680D40562349ADE87C6cB55A392f378A7',
        tokensReceiver: '0xc986641309D6D759DaA4cfA76F6E111e3Ae22fFA',
        instantDailyLimit: constants.MaxUint256,
        instantFee: parseUnits('0', 2),
        variationTolerance: parseUnits('1.6', 2),
        minAmount: parseUnits('0.0004', 18),
        minMTokenAmountForFirstDeposit: parseUnits('0', 18),
        maxSupplyCap: constants.MaxUint256,
      },
      rvSwapper: {
        type: 'SWAPPER',
        feeReceiver: '0x0712A48680D40562349ADE87C6cB55A392f378A7',
        tokensReceiver: '0xc986641309D6D759DaA4cfA76F6E111e3Ae22fFA',
        requestRedeemer: '0x5141a91C8d8570A80df133e87865E462eD7a445A',
        instantDailyLimit: constants.MaxUint256,
        instantFee: parseUnits('0.3', 2),
        variationTolerance: parseUnits('1.6', 2),
        minAmount: parseUnits('0.0004', 18),
        fiatFlatFee: parseUnits('30', 18),
        fiatAdditionalFee: parseUnits('0.1', 2),
        minFiatRedeemAmount: parseUnits('1000', 18),
        liquidityProvider: 'dummy',
        enableSanctionsList: true,
        swapperVault: 'dummy',
      },
      postDeploy: {
        addPaymentTokens: {
          vaults: [
            {
              paymentTokens: [
                {
                  token: 'weth',
                  allowance: parseUnits('300000', 18),
                  fee: 0,
                },
              ],
              type: 'depositVault',
            },
            {
              paymentTokens: [
                {
                  token: 'weth',
                  allowance: parseUnits('300000', 18),
                  fee: 0,
                },
              ],
              type: 'redemptionVaultSwapper',
            },
          ],
        },
        grantRoles: {
          tokenManagerAddress: '0x1202Ac80145F26a7d59B3d7a64836dbaCd6bD424',
          vaultsManagerAddress: '0x2ACB4BdCbEf02f81BF713b696Ac26390d7f79A12',
          oracleManagerAddress: '0x7d82E86f628b15101C096f964954ae73bDEf39b2',
        },
        greenlist: {
          depositVault: true,
          redemptionVaultSwapper: true,
        },
        pauseFunctions: {
          depositVault: ['depositInstant', 'depositInstantWithCustomRecipient'],
          redemptionVaultSwapper: ['redeemFiatRequest'],
        },
        setRoundData: {
          data: parseUnits('1', 8),
        },
        // Ethereum OFT adapter. Outbound rate limit to Monad is 700/day.
        layerZero: {
          delegate: '0xB60842E9DaBCd1C52e354ac30E82a97661cB7E89',
          owner: '0xB60842E9DaBCd1C52e354ac30E82a97661cB7E89',
          rateLimitConfig: {
            overrides: {
              monad: {
                limit: parseUnits('700'),
                window: hours(24),
              },
            },
          },
        },
      },
    },
    [chainIds.monad]: {
      dv: {
        type: 'REGULAR',
        enableSanctionsList: false,
        feeReceiver: '0x0712A48680D40562349ADE87C6cB55A392f378A7',
        tokensReceiver: '0xc986641309D6D759DaA4cfA76F6E111e3Ae22fFA',
        instantDailyLimit: constants.MaxUint256,
        instantFee: parseUnits('0', 2),
        variationTolerance: parseUnits('1.6', 2),
        maxSupplyCap: constants.MaxUint256,
      },
      rvSwapper: {
        type: 'SWAPPER',
        enableSanctionsList: false,
        feeReceiver: '0x0712A48680D40562349ADE87C6cB55A392f378A7',
        tokensReceiver: '0xc986641309D6D759DaA4cfA76F6E111e3Ae22fFA',
        requestRedeemer: '0x5141a91C8d8570A80df133e87865E462eD7a445A',
        instantDailyLimit: constants.MaxUint256,
        instantFee: parseUnits('0.3', 2),
        variationTolerance: parseUnits('1.6', 2),
        minAmount: parseUnits('0.0004', 18),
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
                  token: 'weth',
                  allowance: parseUnits('30000', 18),
                  fee: 0,
                  isStable: true,
                },
              ],
              type: 'depositVault',
            },
            {
              paymentTokens: [
                {
                  token: 'weth',
                  allowance: parseUnits('30000', 18),
                  fee: 0,
                  isStable: true,
                },
              ],
              type: 'redemptionVaultSwapper',
            },
          ],
        },
        grantRoles: {
          tokenManagerAddress: '0x1202Ac80145F26a7d59B3d7a64836dbaCd6bD424',
          vaultsManagerAddress: '0x2ACB4BdCbEf02f81BF713b696Ac26390d7f79A12',
          oracleManagerAddress: '0x7d82E86f628b15101C096f964954ae73bDEf39b2',
        },
        greenlist: {
          depositVault: true,
          redemptionVaultSwapper: true,
        },
        pauseFunctions: {
          depositVault: ['depositInstant', 'depositInstantWithCustomRecipient'],
          redemptionVaultSwapper: ['redeemFiatRequest'],
        },
        setRoundData: {
          // Ethereum mArbETH price on 2026-12-07 (last update 2026-11-23)
          data: parseUnits('1.01816667', 8),
        },
        // Non-origin-chain OFT adapter. Outbound rate limit to Mainnet is 200/day.
        layerZero: {
          delegate: '0xB60842E9DaBCd1C52e354ac30E82a97661cB7E89',
          owner: '0xB60842E9DaBCd1C52e354ac30E82a97661cB7E89',
          rateLimitConfig: {
            default: {
              limit: parseUnits('200'),
              window: hours(24),
            },
          },
        },
      },
    },
  },
};
