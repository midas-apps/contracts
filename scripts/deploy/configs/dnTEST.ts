import { hours } from '@nomicfoundation/hardhat-network-helpers/dist/src/helpers/time/duration';
import { parseUnits } from 'ethers/lib/utils';

import { chainIds } from '../../../config';
import { DeploymentConfig } from '../common/types';

export const dnTESTDeploymentConfig: DeploymentConfig = {
  genericConfigs: {
    customAggregator: {
      type: 'REGULAR',
      maxAnswerDeviation: parseUnits('0.35', 8),
      description: 'dnTEST/USD',
    },
    dataFeed: {},
  },
  networkConfigs: {
    [chainIds.arbitrumSepolia]: {
      dv: {
        type: 'REGULAR',
        feeReceiver: '0xcEac9265A40e30B011091919DEda2321881464a4',
        tokensReceiver: '0x4Bcd2876e32087B8D72744290b1f79eC15Bad569',
        instantDailyLimit: parseUnits('5000000', 18),
        instantFee: parseUnits('0', 2),
        variationTolerance: parseUnits('0.6', 2),
        minAmount: parseUnits('1', 18),
      },
      rvSwapper: {
        type: 'SWAPPER',
        feeReceiver: '0xcEac9265A40e30B011091919DEda2321881464a4',
        tokensReceiver: '0x4Bcd2876e32087B8D72744290b1f79eC15Bad569',
        requestRedeemer: '0x7Fa47050aD59e55Fbac8e4512cffa185E818B568',
        instantDailyLimit: parseUnits('5000000', 18),
        instantFee: parseUnits('0.5', 2),
        variationTolerance: parseUnits('0.6', 2),
        swapperVault: 'dummy',
        liquidityProvider: 'dummy',
      },
      postDeploy: {
        grantRoles: {
          tokenManagerAddress: '0x04851F31A71FcCF106302BABfAB533e599a06419',
          vaultsManagerAddress: '0x2ACB4BdCbEf02f81BF713b696Ac26390d7f79A12',
          oracleManagerAddress: '0x30B2a6A15c8bCA072BA685A6FCAC427b8142c913',
        },
        addPaymentTokens: {
          vaults: [
            {
              paymentTokens: [
                {
                  token: 'usdt',
                  allowance: parseUnits('1000000000', 18),
                },
              ],
              type: 'depositVault',
            },
            {
              paymentTokens: [
                {
                  token: 'usdt',
                  allowance: parseUnits('1000000000', 18),
                },
              ],
              type: 'redemptionVaultSwapper',
            },
          ],
        },
        setRoundData: {
          data: parseUnits('1', 8),
          apr: parseUnits('0', 8),
        },
      },
    },
    [chainIds.sepolia]: {
      dv: {
        version: 'v2',
        type: 'REGULAR',
        tokensReceiver: '0x4Bcd2876e32087B8D72744290b1f79eC15Bad569',
        instantFee: parseUnits('0', 2),
        variationTolerance: parseUnits('0.6', 2),
        minAmount: parseUnits('1', 18),
      },
      rv: {
        version: 'v2',
        type: 'REGULAR',
        tokensReceiver: '0x4Bcd2876e32087B8D72744290b1f79eC15Bad569',
        requestRedeemer: '0x7Fa47050aD59e55Fbac8e4512cffa185E818B568',
        instantFee: parseUnits('0.5', 2),
        variationTolerance: parseUnits('0.6', 2),
      },
      postDeploy: {
        grantRoles: {
          tokenManagerAddress: '0x04851F31A71FcCF106302BABfAB533e599a06419',
          vaultsManagerAddress: '0x2ACB4BdCbEf02f81BF713b696Ac26390d7f79A12',
          oracleManagerAddress: '0x30B2a6A15c8bCA072BA685A6FCAC427b8142c913',
        },
        addPaymentTokens: {
          vaults: [
            {
              paymentTokens: [
                {
                  token: 'usdt',
                  allowance: parseUnits('1000000000', 18),
                },
              ],
              type: 'depositVault',
            },
            {
              paymentTokens: [
                {
                  token: 'usdt',
                  allowance: parseUnits('1000000000', 18),
                },
              ],
              type: 'redemptionVault',
            },
          ],
        },
        setRoundData: {
          data: parseUnits('1', 8),
        },
        layerZero: {
          delegate: '0xa0819ae43115420beb161193b8D8Ba64C9f9faCC',
          rateLimitConfig: {
            default: {
              limit: parseUnits('1000000'),
              window: hours(1),
            },
          },
        },
      },
    },
    [chainIds.bsc]: {
      postDeploy: {
        axelarIts: {
          operator: '0xB60842E9DaBCd1C52e354ac30E82a97661cB7E89',
          flowLimit: parseUnits('1000000', 18),
        },
        grantRoles: {
          tokenManagerAddress: '0x04851F31A71FcCF106302BABfAB533e599a06419',
          vaultsManagerAddress: '0x2ACB4BdCbEf02f81BF713b696Ac26390d7f79A12',
          oracleManagerAddress: '0x30B2a6A15c8bCA072BA685A6FCAC427b8142c913',
        },
      },
    },
    [chainIds.xrplevm]: {
      postDeploy: {
        axelarIts: {
          operator: '0x5aacC1A5aE6085d222ec356FBae032B5081dAde7',
          flowLimit: parseUnits('1000000', 18),
        },
        grantRoles: {
          tokenManagerAddress: '0x04851F31A71FcCF106302BABfAB533e599a06419',
          vaultsManagerAddress: '0x2ACB4BdCbEf02f81BF713b696Ac26390d7f79A12',
          oracleManagerAddress: '0x30B2a6A15c8bCA072BA685A6FCAC427b8142c913',
        },
      },
    },
    [chainIds.hyperevm]: {
      dv: {
        type: 'REGULAR',
        enableSanctionsList: false,
        feeReceiver: '0xcEac9265A40e30B011091919DEda2321881464a4',
        tokensReceiver: '0x30B2a6A15c8bCA072BA685A6FCAC427b8142c913',
        instantDailyLimit: parseUnits('5000000', 18),
        instantFee: parseUnits('0', 2),
        variationTolerance: parseUnits('0.6', 2),
      },
      rvSwapper: {
        type: 'SWAPPER',
        feeReceiver: '0x30B2a6A15c8bCA072BA685A6FCAC427b8142c913',
        tokensReceiver: '0x30B2a6A15c8bCA072BA685A6FCAC427b8142c913',
        requestRedeemer: '0x7Fa47050aD59e55Fbac8e4512cffa185E818B568',
        instantDailyLimit: parseUnits('5000000', 18),
        instantFee: parseUnits('0.5', 2),
        variationTolerance: parseUnits('0.6', 2),
        liquidityProvider: 'dummy',
        enableSanctionsList: false,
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
                },
                {
                  token: 'usdt',
                  allowance: parseUnits('1000000000', 18),
                },
              ],
              type: 'depositVault',
            },
            {
              paymentTokens: [
                {
                  token: 'usdc',
                  allowance: parseUnits('1000000000', 18),
                },
              ],
              type: 'redemptionVaultSwapper',
            },
          ],
        },
        grantRoles: {
          tokenManagerAddress: '0x04851F31A71FcCF106302BABfAB533e599a06419',
          vaultsManagerAddress: '0x2ACB4BdCbEf02f81BF713b696Ac26390d7f79A12',
          oracleManagerAddress: '0x30B2a6A15c8bCA072BA685A6FCAC427b8142c913',
        },
        setRoundData: {
          type: 'GROWTH',
          data: parseUnits('1', 8),
          apr: parseUnits('0', 8),
        },
        pauseFunctions: {
          depositVault: ['depositRequest', 'depositRequestWithCustomRecipient'],
        },
        axelarIts: {
          operator: '0xF9e3295DBf89CF0Bf1344a3010CE96d026579BBb',
          flowLimit: parseUnits('1000000', 18),
        },
      },
    },
  },
};
