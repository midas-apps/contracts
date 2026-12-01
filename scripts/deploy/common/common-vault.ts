import { Provider } from '@ethersproject/providers';
import { BigNumber, BigNumberish, constants, Signer } from 'ethers';
import { HardhatRuntimeEnvironment } from 'hardhat/types';

import {
  getContractAt,
  getDeployer,
  getNetworkConfig,
  sendAndWaitForCustomTxSign,
} from './utils';
import { findUsycVault } from './vault-resolver';

import { MTokenName, PaymentTokenName } from '../../../config';
import {
  DataFeedAddresses,
  getCurrentAddresses,
  VaultType,
} from '../../../config/constants/addresses';
import { isV2VaultType } from '../../../config/constants/vaults';
import {
  DepositVaultWithAave,
  DepositVaultWithMorpho,
  DepositVaultWithUSYC,
  ManageableVault,
  RedemptionVaultWithAave,
  RedemptionVaultWithMorpho,
  RedemptionVaultWithUSYC,
} from '../../../typechain-types';
import { getDeploymentTokenAddresses } from '../configs/deployment-profiles';

export type AddPaymentTokensConfig = {
  vaults: {
    type: VaultType;
    paymentTokens: {
      token: PaymentTokenName;
      // default: true
      isStable?: boolean;
      // default: 0
      fee?: BigNumberish;
      // default: infinite
      allowance?: BigNumberish;
    }[];
  }[];
};

export type AddFeeWaivedConfig = {
  fromVault: {
    mToken: MTokenName;
    type: VaultType;
  };
  value?: boolean;
  toWaive: (
    | {
        // default: hre.mtoken
        mToken?: MTokenName;
        type: VaultType;
      }
    | string
  )[];
}[];

export const setFeeWaivedAccounts = async (
  hre: HardhatRuntimeEnvironment,
  token: MTokenName,
) => {
  const { addFeeWaived: networkConfig } = getNetworkConfig(
    hre,
    token,
    'postDeploy',
  );

  if (!networkConfig) {
    throw new Error('Network config is not found');
  }

  const provider = await getDeployer(hre);

  // simulation step to ensure that all the loop iterations wont fail on
  // simple checks step
  await foreachFeeWaiveAddress(
    hre,
    provider,
    token,
    networkConfig,
    async (vaultType, _, __, ___, feeWaiveLabel) => {
      console.log(
        `successfully simulated ${feeWaiveLabel} processing for ${vaultType}`,
      );
    },
  );

  await foreachFeeWaiveAddress(
    hre,
    provider,
    token,
    networkConfig,
    async (
      vaultType,
      vaultMToken,
      vaultContract,
      feeWaiveAddress,
      feeWaiveLabel,
      value,
    ) => {
      const waived = await vaultContract.waivedFeeRestriction(feeWaiveAddress!);

      if (waived === value) {
        console.log(
          `Fee is already ${value ? 'waived' : 'not waived'}, skipping...`,
          feeWaiveAddress,
        );
        return;
      }

      const tx = await vaultContract.populateTransaction.setWaivedFeeAccount(
        feeWaiveAddress!,
        value,
      );

      const txRes = await sendAndWaitForCustomTxSign(hre, tx, {
        action: 'update-vault',
        subAction: 'add-fee-waived',
        comment: `waive fee for ${feeWaiveLabel} in ${vaultMToken} ${vaultType}`,
        mToken: vaultMToken,
        changes: [
          {
            field: `${vaultType}.waivedFeeRestriction[${feeWaiveLabel}]`,
            current: waived,
            target: value,
          },
        ],
      });

      console.log(`${vaultType} tx initiated`, txRes);
    },
  );
};

export const addPaymentTokens = async (
  hre: HardhatRuntimeEnvironment,
  token: MTokenName,
) => {
  const { addPaymentTokens: networkConfig } = getNetworkConfig(
    hre,
    token,
    'postDeploy',
  );

  if (!networkConfig) {
    throw new Error('Network config is not found');
  }

  const provider = await getDeployer(hre);

  // simulation step to ensure that all the loop iterations wont fail on
  // simple checks step
  await foreachVaultPaymentToken(
    hre,
    provider,
    token,
    networkConfig,
    async (vaultType, _, __, paymentToken) => {
      console.log(
        `successfully simulated ${paymentToken.token} processing for ${vaultType}`,
      );
    },
  );

  await foreachVaultPaymentToken(
    hre,
    provider,
    token,
    networkConfig,
    async (vaultType, vaultContract, tokenConfig, paymentToken) => {
      const paymentTokenConfig = await vaultContract.tokensConfig(
        tokenConfig.token!,
      );

      if (paymentTokenConfig.dataFeed !== constants.AddressZero) {
        console.log('Token is already added, skipping...', paymentToken.token);
        return;
      }

      const fee = paymentToken.fee ?? BigNumber.from(0);
      const allowance = paymentToken.allowance ?? constants.MaxUint256;
      const isStable = paymentToken.isStable ?? true;

      const tx = await vaultContract.populateTransaction.addPaymentToken(
        tokenConfig.token!,
        tokenConfig.dataFeed!,
        fee,
        allowance,
        isStable,
      );

      const txRes = await sendAndWaitForCustomTxSign(hre, tx, {
        action: 'update-vault',
        subAction: 'add-payment-token',
        comment: `add ${paymentToken.token} to ${token} ${vaultType}`,
        changes: [
          {
            field: `${vaultType}.paymentToken[${paymentToken.token}]`,
            current: undefined,
            target: `fee=${fee} allowance=${allowance} stable=${isStable} feed=${tokenConfig.dataFeed}`,
          },
        ],
      });

      console.log(`${vaultType}:${paymentToken.token} tx initiated`, txRes);
    },
  );
};

/**
 * Swapper and BUIDL vaults have no v2 implementation, so config entries
 * that reference them can't be applied to v2 vaults
 */
const assertVaultTypeSupported = (
  hre: HardhatRuntimeEnvironment,
  vaultType: VaultType,
) => {
  if (hre.vaultVersion === 'v2' && !isV2VaultType(vaultType)) {
    throw new Error(
      `${vaultType} has no v2 implementation, remove it from the config or run with --vault-version v1`,
    );
  }
};

const foreachFeeWaiveAddress = async (
  hre: HardhatRuntimeEnvironment,
  provider: Provider | Signer,
  token: MTokenName,
  networkConfig: AddFeeWaivedConfig,
  callback?: (
    vaultType: VaultType,
    vaultMToken: MTokenName,
    vaultContract: ManageableVault,
    feeWaiveAddress: string,
    feeWaiveLabel: string,
    value: boolean,
  ) => Promise<void>,
) => {
  const addresses = getCurrentAddresses(hre);

  for (const vault of networkConfig) {
    assertVaultTypeSupported(hre, vault.fromVault.type);

    // a vault of another mToken may be not deployed yet
    if (
      vault.fromVault.mToken !== token &&
      !getVaultAddress(hre, vault.fromVault.mToken, vault.fromVault.type)
    ) {
      console.warn(
        `WARN: ${vault.fromVault.mToken} ${vault.fromVault.type} is not deployed, its fee waivers are skipped`,
      );
      continue;
    }

    const vaultContract = await getVaultContract(
      hre,
      provider,
      vault.fromVault.mToken,
      vault.fromVault.type,
    );

    for (const toWaive of vault.toWaive) {
      if (typeof toWaive !== 'string') {
        assertVaultTypeSupported(hre, toWaive.type);
      }

      const address =
        typeof toWaive === 'string'
          ? toWaive
          : addresses?.[toWaive.mToken ?? token]?.[toWaive.type];

      if (!address) {
        throw new Error('Invalid address to waive');
      }

      await callback?.(
        vault.fromVault.type,
        vault.fromVault.mToken,
        vaultContract,
        address,
        typeof toWaive === 'string'
          ? toWaive
          : `${toWaive.mToken ?? token} ${toWaive.type}`,
        vault.value ?? true,
      );
    }
  }
};

const foreachVaultPaymentToken = async (
  hre: HardhatRuntimeEnvironment,
  provider: Provider | Signer,
  token: MTokenName,
  networkConfig: AddPaymentTokensConfig,
  callback?: (
    vaultType: VaultType,
    vaultContract: ManageableVault,
    addresses: DataFeedAddresses,
    paymentToken: AddPaymentTokensConfig['vaults'][number]['paymentTokens'][number],
  ) => Promise<void>,
) => {
  const addresses = getCurrentAddresses(hre);

  for (const vault of networkConfig.vaults) {
    assertVaultTypeSupported(hre, vault.type);

    const vaultContract = await getVaultContract(
      hre,
      provider,
      token,
      vault.type,
    );

    for (const paymentToken of vault.paymentTokens) {
      const tokenConfig = addresses?.paymentTokens?.[paymentToken.token];

      if (!tokenConfig) {
        throw new Error('Token config is not found');
      }

      await callback?.(vault.type, vaultContract, tokenConfig, paymentToken);
    }
  }
};

const getVaultAddress = (
  hre: HardhatRuntimeEnvironment,
  mToken: MTokenName,
  vaultType: VaultType,
) => {
  const addresses = getCurrentAddresses(hre);
  const tokenAddresses = addresses?.[mToken]
    ? getDeploymentTokenAddresses(
        addresses[mToken]!,
        mToken,
        hre.deploymentConfig,
      )
    : undefined;

  return tokenAddresses?.[vaultType];
};

const getVaultContract = async (
  hre: HardhatRuntimeEnvironment,
  provider: Provider | Signer,
  mToken: MTokenName,
  vaultType: VaultType,
) => {
  const vaultAddress = getVaultAddress(hre, mToken, vaultType);

  if (!vaultAddress) {
    throw new Error('Vault address is not found');
  }

  return (await getContractAt(
    hre,
    'ManageableVault',
    vaultAddress,
    Signer.isSigner(provider) ? provider : undefined,
  )) as ManageableVault;
};

const resolvePaymentTokenAddress = (
  hre: HardhatRuntimeEnvironment,
  token: PaymentTokenName,
) => {
  const addresses = getCurrentAddresses(hre);
  const tokenAddress = addresses?.paymentTokens?.[token]?.token;

  if (!tokenAddress) {
    throw new Error(
      `Payment token address is not found for ${token} on ${hre.network.name}`,
    );
  }

  return tokenAddress;
};

export type SetAaveConfigEntry = {
  type: 'depositVaultAave' | 'redemptionVaultAave';
  pools: {
    token: PaymentTokenName;
    aavePool: string;
  }[];
  /**
   * Only applies to depositVaultAave.
   * @default false
   */
  depositsEnabled?: boolean;
  /**
   * Only applies to depositVaultAave.
   * @default false
   */
  autoInvestFallbackEnabled?: boolean;
};

export type SetAaveConfigConfig = SetAaveConfigEntry[];

export const setAaveConfig = async (
  hre: HardhatRuntimeEnvironment,
  mToken: MTokenName,
) => {
  const { setAaveConfig: networkConfig } = getNetworkConfig(
    hre,
    mToken,
    'postDeploy',
  );

  if (!networkConfig) {
    throw new Error('Network config is not found');
  }

  const addresses = getCurrentAddresses(hre);
  const tokenAddresses = addresses?.[mToken];

  if (!tokenAddresses) {
    throw new Error(`Token addresses are not found for ${mToken}`);
  }

  for (const entry of networkConfig) {
    const vaultAddress = tokenAddresses[entry.type];

    if (!vaultAddress) {
      console.log(`No ${entry.type} found for ${mToken}, skipping`);
      continue;
    }

    const vault = (await getContractAt(
      hre,
      entry.type === 'depositVaultAave'
        ? 'DepositVaultWithAave'
        : 'RedemptionVaultWithAave',
      vaultAddress,
    )) as DepositVaultWithAave | RedemptionVaultWithAave;

    for (const { token, aavePool } of entry.pools) {
      const tokenAddress = resolvePaymentTokenAddress(hre, token);

      const currentPool = await vault.aavePools(tokenAddress);
      if (currentPool.toLowerCase() !== aavePool.toLowerCase()) {
        const tx = await vault.populateTransaction.setAavePool(
          tokenAddress,
          aavePool,
        );
        await sendAndWaitForCustomTxSign(hre, tx, {
          action: 'update-vault',
          subAction: 'set-aave-pool',
          comment: `Set Aave pool of ${token} for ${mToken} ${entry.type}`,
          mToken,
          changes: [
            {
              field: `${entry.type}.aavePools[${token}]`,
              current: currentPool,
              target: aavePool,
            },
          ],
        });
        console.log(`Set Aave pool of ${token} for ${mToken} ${entry.type}`);
      } else {
        console.log(
          `Aave pool of ${token} already set for ${mToken} ${entry.type}`,
        );
      }
    }

    if (entry.type !== 'depositVaultAave') {
      continue;
    }

    const dv = vault as DepositVaultWithAave;

    const targetDepositsEnabled = entry.depositsEnabled ?? false;
    const depositsEnabled = await dv.aaveDepositsEnabled();
    if (depositsEnabled !== targetDepositsEnabled) {
      const tx = await dv.populateTransaction.setAaveDepositsEnabled(
        targetDepositsEnabled,
      );
      await sendAndWaitForCustomTxSign(hre, tx, {
        action: 'update-vault',
        subAction: 'set-aave-deposits-enabled',
        comment: `Set aaveDepositsEnabled=${targetDepositsEnabled} for ${mToken} depositVaultAave`,
        mToken,
        changes: [
          {
            field: 'depositVaultAave.aaveDepositsEnabled',
            current: depositsEnabled,
            target: targetDepositsEnabled,
          },
        ],
      });
      console.log(
        `Set aaveDepositsEnabled=${targetDepositsEnabled} for ${mToken} depositVaultAave`,
      );
    } else {
      console.log(
        `aaveDepositsEnabled already correct for ${mToken} depositVaultAave`,
      );
    }

    const targetFallbackEnabled = entry.autoInvestFallbackEnabled ?? false;
    const fallbackEnabled = await dv.autoInvestFallbackEnabled();
    if (fallbackEnabled !== targetFallbackEnabled) {
      const tx = await dv.populateTransaction.setAutoInvestFallbackEnabled(
        targetFallbackEnabled,
      );
      await sendAndWaitForCustomTxSign(hre, tx, {
        action: 'update-vault',
        subAction: 'set-auto-invest-fallback-enabled',
        comment: `Set autoInvestFallbackEnabled=${targetFallbackEnabled} for ${mToken} depositVaultAave`,
        mToken,
        changes: [
          {
            field: 'depositVaultAave.autoInvestFallbackEnabled',
            current: fallbackEnabled,
            target: targetFallbackEnabled,
          },
        ],
      });
      console.log(
        `Set autoInvestFallbackEnabled=${targetFallbackEnabled} for ${mToken} depositVaultAave`,
      );
    } else {
      console.log(
        `autoInvestFallbackEnabled already correct for ${mToken} depositVaultAave`,
      );
    }
  }
};

export type SetMorphoConfigEntry = {
  type: 'depositVaultMorpho' | 'redemptionVaultMorpho';
  vaults: {
    token: PaymentTokenName;
    morphoVault: string;
  }[];
  /**
   * Only applies to depositVaultMorpho.
   * @default false
   */
  depositsEnabled?: boolean;
  /**
   * Only applies to depositVaultMorpho.
   * @default false
   */
  autoInvestFallbackEnabled?: boolean;
};

export type SetMorphoConfigConfig = SetMorphoConfigEntry[];

export const setMorphoConfig = async (
  hre: HardhatRuntimeEnvironment,
  mToken: MTokenName,
) => {
  const { setMorphoConfig: networkConfig } = getNetworkConfig(
    hre,
    mToken,
    'postDeploy',
  );

  if (!networkConfig) {
    throw new Error('Network config is not found');
  }

  const addresses = getCurrentAddresses(hre);
  const tokenAddresses = addresses?.[mToken];

  if (!tokenAddresses) {
    throw new Error(`Token addresses are not found for ${mToken}`);
  }

  for (const entry of networkConfig) {
    const vaultAddress = tokenAddresses[entry.type];

    if (!vaultAddress) {
      console.log(`No ${entry.type} found for ${mToken}, skipping`);
      continue;
    }

    const vault = (await getContractAt(
      hre,
      entry.type === 'depositVaultMorpho'
        ? 'DepositVaultWithMorpho'
        : 'RedemptionVaultWithMorpho',
      vaultAddress,
    )) as DepositVaultWithMorpho | RedemptionVaultWithMorpho;

    for (const { token, morphoVault } of entry.vaults) {
      const tokenAddress = resolvePaymentTokenAddress(hre, token);

      const currentVault = await vault.morphoVaults(tokenAddress);
      if (currentVault.toLowerCase() !== morphoVault.toLowerCase()) {
        const tx = await vault.populateTransaction.setMorphoVault(
          tokenAddress,
          morphoVault,
        );
        await sendAndWaitForCustomTxSign(hre, tx, {
          action: 'update-vault',
          subAction: 'set-morpho-vault',
          comment: `Set Morpho vault of ${token} for ${mToken} ${entry.type}`,
          mToken,
          changes: [
            {
              field: `${entry.type}.morphoVaults[${token}]`,
              current: currentVault,
              target: morphoVault,
            },
          ],
        });
        console.log(`Set Morpho vault of ${token} for ${mToken} ${entry.type}`);
      } else {
        console.log(
          `Morpho vault of ${token} already set for ${mToken} ${entry.type}`,
        );
      }
    }

    if (entry.type !== 'depositVaultMorpho') {
      continue;
    }

    const dv = vault as DepositVaultWithMorpho;

    const targetDepositsEnabled = entry.depositsEnabled ?? false;
    const depositsEnabled = await dv.morphoDepositsEnabled();
    if (depositsEnabled !== targetDepositsEnabled) {
      const tx = await dv.populateTransaction.setMorphoDepositsEnabled(
        targetDepositsEnabled,
      );
      await sendAndWaitForCustomTxSign(hre, tx, {
        action: 'update-vault',
        subAction: 'set-morpho-deposits-enabled',
        comment: `Set morphoDepositsEnabled=${targetDepositsEnabled} for ${mToken} depositVaultMorpho`,
        mToken,
        changes: [
          {
            field: 'depositVaultMorpho.morphoDepositsEnabled',
            current: depositsEnabled,
            target: targetDepositsEnabled,
          },
        ],
      });
      console.log(
        `Set morphoDepositsEnabled=${targetDepositsEnabled} for ${mToken} depositVaultMorpho`,
      );
    } else {
      console.log(
        `morphoDepositsEnabled already correct for ${mToken} depositVaultMorpho`,
      );
    }

    const targetFallbackEnabled = entry.autoInvestFallbackEnabled ?? false;
    const fallbackEnabled = await dv.autoInvestFallbackEnabled();
    if (fallbackEnabled !== targetFallbackEnabled) {
      const tx = await dv.populateTransaction.setAutoInvestFallbackEnabled(
        targetFallbackEnabled,
      );
      await sendAndWaitForCustomTxSign(hre, tx, {
        action: 'update-vault',
        subAction: 'set-auto-invest-fallback-enabled',
        comment: `Set autoInvestFallbackEnabled=${targetFallbackEnabled} for ${mToken} depositVaultMorpho`,
        mToken,
        changes: [
          {
            field: 'depositVaultMorpho.autoInvestFallbackEnabled',
            current: fallbackEnabled,
            target: targetFallbackEnabled,
          },
        ],
      });
      console.log(
        `Set autoInvestFallbackEnabled=${targetFallbackEnabled} for ${mToken} depositVaultMorpho`,
      );
    } else {
      console.log(
        `autoInvestFallbackEnabled already correct for ${mToken} depositVaultMorpho`,
      );
    }
  }
};

export type SetUsycConfigConfig = {
  /**
   * Applies to depositVaultUsyc.
   * @default false
   */
  depositsEnabled?: boolean;
  /**
   * Applies to depositVaultUsyc.
   * @default false
   */
  autoInvestFallbackEnabled?: boolean;
};

export const setUsycConfig = async (
  hre: HardhatRuntimeEnvironment,
  mToken: MTokenName,
) => {
  const { setUsycConfig: networkConfig } = getNetworkConfig(
    hre,
    mToken,
    'postDeploy',
  );

  if (!networkConfig) {
    throw new Error('Network config is not found');
  }

  const addresses = getCurrentAddresses(hre);
  const vaultAddress = addresses?.[mToken]?.depositVaultUsyc;

  if (!vaultAddress) {
    throw new Error(`depositVaultUsyc address is not found for ${mToken}`);
  }

  const dv = (await getContractAt(
    hre,
    'DepositVaultWithUSYC',
    vaultAddress,
  )) as DepositVaultWithUSYC;

  const targetDepositsEnabled = networkConfig.depositsEnabled ?? false;
  const depositsEnabled = await dv.usycDepositsEnabled();
  if (depositsEnabled !== targetDepositsEnabled) {
    const tx = await dv.populateTransaction.setUsycDepositsEnabled(
      targetDepositsEnabled,
    );
    await sendAndWaitForCustomTxSign(hre, tx, {
      action: 'update-vault',
      subAction: 'set-usyc-deposits-enabled',
      comment: `Set usycDepositsEnabled=${targetDepositsEnabled} for ${mToken} depositVaultUsyc`,
      mToken,
      changes: [
        {
          field: 'depositVaultUsyc.usycDepositsEnabled',
          current: depositsEnabled,
          target: targetDepositsEnabled,
        },
      ],
    });
    console.log(
      `Set usycDepositsEnabled=${targetDepositsEnabled} for ${mToken} depositVaultUsyc`,
    );
  } else {
    console.log(
      `usycDepositsEnabled already correct for ${mToken} depositVaultUsyc`,
    );
  }

  const targetFallbackEnabled =
    networkConfig.autoInvestFallbackEnabled ?? false;
  const fallbackEnabled = await dv.autoInvestFallbackEnabled();
  if (fallbackEnabled !== targetFallbackEnabled) {
    const tx = await dv.populateTransaction.setAutoInvestFallbackEnabled(
      targetFallbackEnabled,
    );
    await sendAndWaitForCustomTxSign(hre, tx, {
      action: 'update-vault',
      subAction: 'set-auto-invest-fallback-enabled',
      comment: `Set autoInvestFallbackEnabled=${targetFallbackEnabled} for ${mToken} depositVaultUsyc`,
      mToken,
      changes: [
        {
          field: 'depositVaultUsyc.autoInvestFallbackEnabled',
          current: fallbackEnabled,
          target: targetFallbackEnabled,
        },
      ],
    });
    console.log(
      `Set autoInvestFallbackEnabled=${targetFallbackEnabled} for ${mToken} depositVaultUsyc`,
    );
  } else {
    console.log(
      `autoInvestFallbackEnabled already correct for ${mToken} depositVaultUsyc`,
    );
  }
};

/**
 * Pairs depositVaultUsyc and redemptionVaultUsyc of `mToken` with each
 * other, so that each vault validates the Teller fee rate of the other one.
 * A vault is only updated when it is not paired with its counterpart yet,
 * e.g. the vault that was deployed first and has no paired vault.
 * Fails when one of the vaults is not deployed or when more than one vault
 * of a type is found for `mToken`
 */
export const setUsycPairedVaults = async (
  hre: HardhatRuntimeEnvironment,
  mToken: MTokenName,
) => {
  const tokenAddresses = getCurrentAddresses(hre)?.[mToken];

  const dvAddress = findUsycVault(tokenAddresses, mToken, 'depositVaultUsyc');
  const rvAddress = findUsycVault(
    tokenAddresses,
    mToken,
    'redemptionVaultUsyc',
  );

  if (!dvAddress || !rvAddress) {
    throw new Error(
      `Both USYC vaults have to be deployed for ${mToken} to pair them (depositVaultUsyc: ${
        dvAddress ?? 'not found'
      }, redemptionVaultUsyc: ${rvAddress ?? 'not found'})`,
    );
  }

  const dv = (await getContractAt(
    hre,
    'DepositVaultWithUSYC',
    dvAddress,
  )) as DepositVaultWithUSYC;
  const rv = (await getContractAt(
    hre,
    'RedemptionVaultWithUSYC',
    rvAddress,
  )) as RedemptionVaultWithUSYC;

  const pairings = [
    {
      vault: 'depositVaultUsyc',
      field: 'redemptionVaultPaired',
      current: await dv.redemptionVaultPaired(),
      target: rvAddress,
      populate: () =>
        dv.populateTransaction.setRedemptionVaultPaired(rvAddress),
    },
    {
      vault: 'redemptionVaultUsyc',
      field: 'depositVaultPaired',
      current: await rv.depositVaultPaired(),
      target: dvAddress,
      populate: () => rv.populateTransaction.setDepositVaultPaired(dvAddress),
    },
  ];

  for (const { vault, field, current, target, populate } of pairings) {
    if (current.toLowerCase() === target.toLowerCase()) {
      console.log(`${field} already correct for ${mToken} ${vault}`);
      continue;
    }

    if (current !== constants.AddressZero) {
      console.log(
        `${mToken} ${vault} is paired with ${current}, replacing it with ${target}`,
      );
    }

    await sendAndWaitForCustomTxSign(hre, await populate(), {
      action: 'update-vault',
      subAction: 'set-usyc-paired-vault',
      comment: `Set ${field}=${target} for ${mToken} ${vault}`,
      mToken,
      changes: [{ field: `${vault}.${field}`, current, target }],
    });
    console.log(`Set ${field}=${target} for ${mToken} ${vault}`);
  }
};
