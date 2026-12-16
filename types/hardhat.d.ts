import { TransactionResponse } from '@ethersproject/providers';
import { BigNumberish } from 'ethers';
import { EIP1193Provider } from 'hardhat/types';

import type { VaultVersion } from '../config/constants/vaults';
import {
  MTokenName,
  PaymentTokenName,
  Network as MidasNetwork,
} from '../config/types';
import type { CalldataState, CalldataTx } from '../helpers/calldata';
import type { DeploymentConfigName } from '../scripts/deploy/configs/deployment-profiles';

import 'hardhat/types/runtime';

type CustomSignerTransaction = {
  data: string;
  to: string;
  value?: BigNumberish;
  /** Safe txs only: 1 = delegatecall (e.g. a MultiSendCallOnly batch) */
  operation?: 0 | 1;
};

type CustomSignerResult =
  | { type: 'hardhatSigner'; tx: TransactionResponse }
  | { type: 'customSigner'; payload: unknown }
  | { type: 'calldataSigner'; payload: CalldataTx };

declare module 'hardhat/types/runtime' {
  export interface HardhatRuntimeEnvironment {
    mtoken?: MTokenName;
    layerZero?: {
      originalNetwork?: MidasNetwork;
    };
    paymentToken?: PaymentTokenName;
    action?: string;
    /** `--upgrade`: upgrade id (key of `upgradeConfigs.upgrades`) */
    upgradeId?: string;
    deploymentConfig?: DeploymentConfigName;
    skipValidation?: boolean;
    /**
     * Selects which vaults `getCurrentAddresses` exposes under base keys.
     * Set by `--vault-version` or fixed per task for v2-only scripts
     */
    vaultVersion?: VaultVersion;
    addressBookKeys?: string[];
    /** `--calldata`: txs are printed instead of being sent */
    calldata?: CalldataState;
    logger: {
      // default: false
      logToFile: boolean;
      // default: logs/
      logsFolderPath: string;
    };
    contextId: string;
    getCustomSigner: () => Promise<{
      type: 'hardhatSigner' | 'customSigner' | 'calldataSigner';
      getWeb3Provider: (params: { action: string }) => Promise<EIP1193Provider>;
      getWalletAddress: (
        action?: string,
        mtoken?: MTokenName,
        chainId?: number,
      ) => Promise<string>;
      /**
       * Safe to send the txs of the action from when its wallet has no role
       * for them, if the action has one on the network
       */
      getFallbackSafe: (
        action?: string,
        mtoken?: MTokenName,
        chainId?: number,
      ) => Promise<string | undefined>;
      createAddressBookContract: (data: {
        address: string;
        contractName: string;
        contractTag?: string;
        /**
         * propose an update of the name / chains of an existing record of
         * the address if they differ, instead of skipping it
         */
        updateExisting?: boolean;
      }) => Promise<{ payload: unknown }>;
      sendTransaction: (
        transaction: CustomSignerTransaction & { gasLimit?: number },
        txSignMetadata?: {
          comment?: string;
          action?: string;
          from?: string;
          mToken?: string;
          chainId?: number;
          idempotenceId?: string;
        },
      ) => Promise<CustomSignerResult>;
      /**
       * customSigner: creates a Safe proposal in backoffice.
       * hardhatSigner: the deployer executes it through a 1-of-1 Safe immediately
       */
      proposeSafeTransaction: (
        transaction: CustomSignerTransaction,
        metadata: { safe: string; comment?: string; repeat?: boolean },
      ) => Promise<CustomSignerResult>;
    }>;
  }
}
