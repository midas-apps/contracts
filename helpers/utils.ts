import { mine } from '@nomicfoundation/hardhat-network-helpers';
import { getImplementationAddress } from '@openzeppelin/upgrades-core';
import { ethers } from 'ethers';
import { HardhatRuntimeEnvironment } from 'hardhat/types';

import {
  chainIds,
  MTokenName,
  MTokenNameEnum,
  Network,
  PaymentTokenName,
  PaymentTokenNameEnum,
  rpcUrls,
} from '../config';
import { libraryNames } from '../config/constants/addresses';

export const DAY = 86400;

const contractNameToPath = {
  access: [
    'MidasAccessControl',
    'MidasPauseManager',
    'MidasTimelockManager',
    'MidasAccessControlTimelockController',
  ],
  feeds: [
    'CompositeDataFeed',
    'CompositeDataFeedMultiply',
    'CustomAggregatorV3CompatibleFeed',
    'CustomAggregatorV3CompatibleFeedAdjusted',
    'CustomAggregatorV3CompatibleFeedGrowth',
    'DataFeed',
  ],
  libraries: [...libraryNames] as string[],
  root: ['mToken'],
};

const getContractPath = (contractName?: string) => {
  if (!contractName) return undefined;

  for (const [key, value] of Object.entries(contractNameToPath)) {
    if (value.includes(contractName)) {
      const path = `contracts/${
        key === 'root' ? '' : key + '/'
      }${contractName}.sol:${contractName}`;
      return path;
    }
  }

  return undefined;
};

export function delay(ms: number) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

export const isMTokenName = (name: string): name is MTokenName => {
  return Object.values(MTokenNameEnum).includes(name as MTokenNameEnum);
};

export const isPaymentTokenName = (name: string): name is PaymentTokenName => {
  return Object.values(PaymentTokenNameEnum).includes(
    name as PaymentTokenNameEnum,
  );
};

export const forkNetwork = async (
  hre: HardhatRuntimeEnvironment,
  network: Network,
  blockNumber?: number,
) => {
  if (
    hre.network.name === network &&
    hre.network.config.chainId === chainIds[network]
  )
    return;

  await hre.network.provider.request({
    method: 'hardhat_reset',
    params: [{ forking: { jsonRpcUrl: rpcUrls[network], blockNumber } }],
  });
  await mine();
  hre.network.name = network;
  hre.network.config.chainId = chainIds[network];
};

export const getChainOrThrow = (hre: HardhatRuntimeEnvironment) => {
  const { chainId } = hre.network.config;
  const { name } = hre.network;
  if (!chainId || name === 'hardhat' || name === 'localhost') {
    throw new Error('Please provide a valid --network argument');
  }
  return { chainId, networkName: name };
};

export const getMTokenOrThrow = (hre: HardhatRuntimeEnvironment) => {
  const mToken = hre.mtoken;
  if (!mToken) {
    throw new Error('MToken parameter not found');
  }
  return mToken;
};

export const upgradeActions = ['propose', 'execute'] as const;

export const getActionOrThrow = (
  hre: HardhatRuntimeEnvironment,
  validActions?: string[] | readonly string[],
) => {
  const action = hre.action;
  if (!action) {
    throw new Error('Action parameter not found');
  }
  if (validActions?.length && !validActions.includes(action)) {
    throw new Error(`Invalid action: ${action}`);
  }
  return action;
};

export type MTokenOrPaymentToken =
  | { mToken: MTokenName; paymentToken?: undefined }
  | { mToken?: undefined; paymentToken: PaymentTokenName };

/**
 * Validates that exactly one of `mToken` / `paymentToken` is provided.
 */
export const requireOneOfMTokenOrPaymentToken = (
  mToken?: MTokenName,
  paymentToken?: PaymentTokenName,
): MTokenOrPaymentToken => {
  if (mToken && paymentToken) {
    throw new Error('Only one of MToken or PaymentToken can be provided');
  }

  if (mToken) {
    return { mToken };
  }

  if (paymentToken) {
    return { paymentToken };
  }

  throw new Error('MToken or PaymentToken parameter not found');
};

export const getMTokenOrPaymentTokenOrThrow = (
  hre: HardhatRuntimeEnvironment,
) => requireOneOfMTokenOrPaymentToken(hre.mtoken, hre.paymentToken);

export const getImplAddressFromProxy = async (
  hre: HardhatRuntimeEnvironment,
  proxyAddress: string,
): Promise<string> =>
  await getImplementationAddress(hre.ethers.provider, proxyAddress);

export const logDeploy = (
  contractName: string,
  contractType: string | undefined,
  address: string,
) =>
  console.info(
    `\x1b[32m${contractName}\x1b[0m${contractType ? ' ' : ''}${
      contractType ?? ''
    }:\t`,
    '\x1b[36m',
    address,
    '\x1b[0m',
  );

export const etherscanVerify = async (
  hre: HardhatRuntimeEnvironment,
  contractAddress: string,
  // when omitted, the explorer plugin infers the contract from bytecode
  contractName?: string,
  ...constructorArguments: unknown[]
) => {
  const network = hre.network.name;
  if (network === 'localhost' || network === 'hardhat') return;
  await verify(hre, contractAddress, contractName, ...constructorArguments);
};

export const etherscanVerifyImplementation = async (
  hre: HardhatRuntimeEnvironment,
  proxyAddress: string,
  contractName?: string,
  ...constructorArguments: unknown[]
) => {
  const contractAddress = await getImplAddressFromProxy(hre, proxyAddress);
  return etherscanVerify(
    hre,
    contractAddress,
    contractName,
    ...constructorArguments,
  );
};

export const logDeployProxy = async (
  hre: HardhatRuntimeEnvironment,
  contractName: string,
  address: string,
) => {
  logDeploy(contractName, 'Proxy', address);

  try {
    logDeploy(
      contractName,
      'Impl',
      await getImplAddressFromProxy(hre, address),
    );
  } catch (err) {
    console.error('Log impl error. ', err);
  }
};

export const tryEtherscanVerifyImplementation = async (
  hre: HardhatRuntimeEnvironment,
  proxyAddress: string,
  contractName?: string,
  ...constructorArguments: unknown[]
) => {
  return await etherscanVerifyImplementation(
    hre,
    proxyAddress,
    contractName,
    ...constructorArguments,
  )
    .catch((err) => {
      console.error('Unable to verify. Error: ', err);
      return false;
    })
    .then(() => {
      return true;
    });
};

/**
 * hardhat-verify sends its requests through the undici global dispatcher.
 * When that one was created by another undici (the one built into node), the
 * requests are rejected with `opts.dispatcher is not supported by instance
 * methods`, so `fn` runs with an agent of the plugin's own undici
 */
export const withVerifyDispatcher = async <T>(fn: () => Promise<T>) => {
  // eslint-disable-next-line @typescript-eslint/no-require-imports
  const undici = require(require.resolve('undici', {
    paths: [require.resolve('@nomicfoundation/hardhat-verify')],
  }));
  const previous = undici.getGlobalDispatcher();

  undici.setGlobalDispatcher(new undici.Agent());
  try {
    return await fn();
  } finally {
    undici.setGlobalDispatcher(previous);
  }
};

export const verify = async (
  hre: HardhatRuntimeEnvironment,
  contractAddress: string,
  contractName?: string,
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  ...constructorArguments: any[]
) => {
  await withVerifyDispatcher(() =>
    hre.run('verify:verify', {
      address: contractAddress,
      constructorArguments,
      contract: getContractPath(contractName),
    }),
  );
};

export const encodeFnSelector = (selector: string) =>
  ethers.utils.id(selector).substring(0, 10);

export const importWithoutCache = async (pathResolved: string) => {
  delete require.cache[pathResolved];
  return await import(pathResolved);
};
