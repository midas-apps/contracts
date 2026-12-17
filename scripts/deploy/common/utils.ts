import { SignerWithAddress } from '@nomiclabs/hardhat-ethers/signers';
import {
  DeployProxyOptions,
  StandaloneOptions,
} from '@openzeppelin/hardhat-upgrades/dist/utils';
import {
  ethers,
  BigNumber,
  BigNumberish,
  constants,
  ContractFactory,
  PopulatedTransaction,
  Signer,
} from 'ethers';
import { EIP1193Provider, HardhatRuntimeEnvironment } from 'hardhat/types';

import { AsyncLocalStorage } from 'node:async_hooks';

import { DeploymentConfig } from './types';

import { MTokenName, PaymentTokenName } from '../../../config';
import {
  getCurrentAddresses,
  isLibraryName,
  LibraryName,
} from '../../../config/constants/addresses';
import { encodeSafeExecByOwner } from '../../../helpers/safe';
import {
  etherscanVerify,
  logDeploy,
  logDeployProxy,
  tryEtherscanVerifyImplementation,
} from '../../../helpers/utils';
import { MidasTimelockManager } from '../../../typechain-types';
import { verifyReinitializersConsumed } from '../../upgrades/common/reinitializer';
import { getDeploymentConfigForToken } from '../configs';
import { paymentTokenDeploymentConfigs } from '../configs/payment-tokens';

export const executeFuncAsync = async <T>(
  hre: HardhatRuntimeEnvironment,
  func: (hre: HardhatRuntimeEnvironment) => Promise<T>,
) => {
  try {
    const result = await func(hre);
    return result;
  } catch (err) {
    console.error(err);
    process.exit(1);
  }
};

const CUSTOM_SIGNER_RPC_METHODS = new Set([
  'eth_accounts',
  'eth_requestAccounts',
  'eth_sendTransaction',
  'eth_sign',
  'eth_signTransaction',
  'eth_signTypedData',
  'eth_signTypedData_v4',
  'personal_sign',
]);

const withHardhatEthCalls = (
  customProvider: EIP1193Provider,
  hardhatProvider: HardhatRuntimeEnvironment['ethers']['provider'],
) => ({
  request: async ({
    method,
    params = [],
  }: {
    method: string;
    params?: unknown[];
  }) => {
    if (!CUSTOM_SIGNER_RPC_METHODS.has(method)) {
      return hardhatProvider.send(method, params);
    }

    return customProvider.request({ method, params });
  },
});

export const getDeployer = async (hre: HardhatRuntimeEnvironment) => {
  const customSigner = await hre.getCustomSigner();

  if (customSigner.type !== 'hardhatSigner') {
    const customProvider = await customSigner.getWeb3Provider({
      action: 'deployer',
    });

    const provider = new hre.ethers.providers.Web3Provider(
      withHardhatEthCalls(customProvider, hre.ethers.provider),
    );
    const signer = provider.getSigner();
    return await SignerWithAddress.create(signer);
  } else {
    const { deployer } = await hre.getNamedAccounts();
    return await hre.ethers.getSigner(deployer);
  }
};

export const getContractAt = async (
  hre: HardhatRuntimeEnvironment,
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  nameOrAbi: string | any[],
  address: string,
  signer?: Signer,
) => {
  return hre.ethers.getContractAt(
    nameOrAbi,
    address,
    signer ?? (await getDeployer(hre)),
  );
};

/**
 * Resolves addresses of the external libraries `contractName` has to be
 * linked against from the `libraries` section of the network addresses
 */
export const getLinkedLibraries = async (
  hre: HardhatRuntimeEnvironment,
  contractName: string,
) => {
  const { linkReferences } = await hre.artifacts.readArtifact(contractName);
  const deployedLibraries = getCurrentAddresses(hre)?.libraries ?? {};

  const libraries: Partial<Record<LibraryName, string>> = {};

  for (const libraryName of Object.values(linkReferences).flatMap((v) =>
    Object.keys(v),
  )) {
    if (!isLibraryName(libraryName)) {
      throw new Error(`Library ${libraryName} is not supported`);
    }

    const libraryAddress = deployedLibraries[libraryName];

    if (!libraryAddress) {
      throw new Error(
        `Library ${libraryName} is not deployed, run deploy:library --lib ${libraryName} first`,
      );
    }

    await assertLibraryBytecodeMatches(hre, libraryName, libraryAddress);

    libraries[libraryName] = libraryAddress;
  }

  return libraries;
};

/**
 * Ensures that the runtime bytecode of the library deployed at `libraryAddress`
 * matches the locally compiled library, so contracts are never linked against
 * an outdated library version
 */
const assertLibraryBytecodeMatches = async (
  hre: HardhatRuntimeEnvironment,
  libraryName: LibraryName,
  libraryAddress: string,
) => {
  const redeployHint = `deploy the new library version first (deploy:library --lib ${libraryName}) and update the libraries section of the network addresses`;

  const { deployedBytecode, deployedLinkReferences } =
    await hre.artifacts.readArtifact(libraryName);

  if (Object.keys(deployedLinkReferences).length > 0) {
    throw new Error(
      `Library ${libraryName} links against other libraries, bytecode check is not supported`,
    );
  }

  // library runtime code starts with PUSH20 <address> (call protection),
  // the placeholder is filled with the library address during deployment
  const callProtectionPlaceholder = '0x73' + '00'.repeat(20);

  if (!deployedBytecode.toLowerCase().startsWith(callProtectionPlaceholder)) {
    throw new Error(
      `Library ${libraryName} bytecode has unexpected format, unable to verify it`,
    );
  }

  const expectedBytecode = (
    '0x73' +
    libraryAddress.slice(2) +
    deployedBytecode.slice(callProtectionPlaceholder.length)
  ).toLowerCase();

  const onchainBytecode = (
    await hre.ethers.provider.getCode(libraryAddress)
  ).toLowerCase();

  if (onchainBytecode === '0x') {
    throw new Error(
      `Library ${libraryName} has no code at ${libraryAddress}, ${redeployHint}`,
    );
  }

  if (onchainBytecode !== expectedBytecode) {
    throw new Error(
      `Library ${libraryName} bytecode at ${libraryAddress} does not match the local bytecode, ${redeployHint}`,
    );
  }
};

/**
 * Creates a contract factory linked against the external libraries of
 * `contractName` and extends `opts` to allow external library linking
 * for the upgrades plugin when needed
 */
export const getLinkedContractFactory = async <TOpts extends StandaloneOptions>(
  hre: HardhatRuntimeEnvironment,
  contractName: string,
  signer: Signer,
  opts: TOpts,
): Promise<{ factory: ContractFactory; opts: TOpts }> => {
  const libraries = await getLinkedLibraries(hre, contractName);
  const hasLibraries = Object.keys(libraries).length > 0;

  if (hasLibraries) {
    console.log(
      `WARNING, using external linking libraries for ${contractName}`,
      libraries,
    );
  }

  const factory = await hre.ethers.getContractFactory(contractName, {
    signer,
    libraries,
  });

  return {
    factory,
    opts: hasLibraries
      ? {
          ...opts,
          unsafeAllow: [
            ...(opts.unsafeAllow ?? []),
            'external-library-linking',
          ],
        }
      : opts,
  };
};

export const deployProxy = async (
  hre: HardhatRuntimeEnvironment,
  contractName: string,
  params: unknown[],
  deployer?: Signer,
  opts: DeployProxyOptions = {},
) => {
  deployer ??= await getDeployer(hre);

  const { factory, opts: linkedOpts } = await getLinkedContractFactory(
    hre,
    contractName,
    deployer,
    opts,
  );

  const deployment = await hre.upgrades.deployProxy(
    factory,
    params,
    linkedOpts,
  );
  return deployment;
};

export const deployAndVerifyProxy = async (
  hre: HardhatRuntimeEnvironment,
  contractName: string,
  params: unknown[],
  deployer?: Signer,
  opts: DeployProxyOptions = {},
) => {
  const { abi } = await hre.artifacts.readArtifact(contractName);

  const deployment = await deployProxy(
    hre,
    contractName,
    params,
    deployer,
    opts,
  );

  let deploymentBlock: number | undefined;
  if (deployment.deployTransaction) {
    console.log('Waiting 5 blocks...');
    ({ blockNumber: deploymentBlock } = await deployment.deployTransaction.wait(
      5,
    ));
    console.log('Waited.');
  }

  await verifyReinitializersConsumed({
    provider: hre.ethers.provider,
    proxyAddress: deployment.address,
    abi,
  });

  await logDeployProxy(hre, contractName, deployment.address);
  if (deploymentBlock) logDeploy(contractName, 'Block', `${deploymentBlock}`);
  await tryEtherscanVerifyImplementation(
    hre,
    deployment.address,
    contractName,
    ...(opts?.constructorArgs ?? []),
  );

  return deployment;
};

export const deployAndVerify = async (
  hre: HardhatRuntimeEnvironment,
  contractName: string,
  params: unknown[],
  deployer?: Signer,
) => {
  const factory = await hre.ethers.getContractFactory(contractName, deployer);

  const deployment = await factory.deploy(...params);

  let deploymentBlock: number | undefined;
  if (deployment.deployTransaction) {
    console.log('Waiting 5 blocks...');
    ({ blockNumber: deploymentBlock } = await deployment.deployTransaction.wait(
      5,
    ));
    console.log('Waited.');
  }

  logDeploy(contractName, 'Proxy', deployment.address);
  if (deploymentBlock) logDeploy(contractName, 'Block', `${deploymentBlock}`);
  await etherscanVerify(hre, deployment.address, contractName, ...params);

  return deployment;
};

export const deployAndVerifyLibrary = async (
  hre: HardhatRuntimeEnvironment,
  libraryName: LibraryName,
  deployer?: Signer,
) => {
  deployer ??= await getDeployer(hre);

  const factory = await hre.ethers.getContractFactory(libraryName, deployer);

  const deployment = await factory.deploy();

  if (deployment.deployTransaction) {
    console.log('Waiting 5 blocks...');
    await deployment.deployTransaction.wait(5);
    console.log('Waited.');
  }

  logDeploy(libraryName, 'Library', deployment.address);
  await etherscanVerify(hre, deployment.address, libraryName).catch((err) => {
    console.error('Unable to verify. Error: ', err);
  });

  return deployment;
};

export const getDeploymentGenericConfigOptional = <
  TConfigKey extends keyof DeploymentConfig['genericConfigs'],
  TConfig extends DeploymentConfig['genericConfigs'][TConfigKey],
>(
  hre: HardhatRuntimeEnvironment,
  token: MTokenName,
  configKey: TConfigKey,
) => {
  return getDeploymentConfigForToken(token, hre.deploymentConfig)
    ?.genericConfigs?.[configKey] as TConfig | undefined;
};

export const getDeploymentGenericConfig = <
  TConfigKey extends keyof DeploymentConfig['genericConfigs'],
  TConfig extends DeploymentConfig['genericConfigs'][TConfigKey],
>(
  hre: HardhatRuntimeEnvironment,
  token: MTokenName,
  configKey: TConfigKey,
) => {
  const config = getDeploymentGenericConfigOptional<TConfigKey, TConfig>(
    hre,
    token,
    configKey,
  );

  if (!config) {
    throw new Error('Deployment config is not found');
  }

  return config;
};

export const getNetworkConfig = <
  TConfigKey extends keyof DeploymentConfig['networkConfigs'][number],
  TConfig extends DeploymentConfig['networkConfigs'][number][TConfigKey],
>(
  hre: HardhatRuntimeEnvironment,
  token: MTokenName,
  configKey: TConfigKey,
) => {
  const config = getDeploymentConfigForToken(token, hre.deploymentConfig)
    ?.networkConfigs?.[hre.network.config.chainId!]?.[configKey] as TConfig;

  if (!config) {
    throw new Error('Deployment config is not found');
  }

  return config;
};

export const getConfiguredLzOwner = (
  hre: HardhatRuntimeEnvironment,
  mToken?: MTokenName,
  paymentToken?: PaymentTokenName,
) => {
  const chainId = hre.network.config.chainId!;
  const config = mToken
    ? getDeploymentConfigForToken(mToken, hre.deploymentConfig)
        ?.networkConfigs?.[chainId]?.postDeploy?.layerZero
    : paymentToken
    ? paymentTokenDeploymentConfigs.networkConfigs[chainId]?.[paymentToken]
        ?.postDeploy?.layerZero
    : undefined;

  return config?.owner ?? config?.delegate;
};

export const getWalletAddressForAction = async (
  hre: HardhatRuntimeEnvironment,
  action: string,
  mtoken?: MTokenName,
  chainId?: number,
) => {
  const customSigner = await hre.getCustomSigner();
  return await customSigner.getWalletAddress(action, mtoken, chainId);
};

/**
 * Safe the custom signer falls back to for the action when its wallet has no
 * role for a call (e.g. the access control admin Safe of the network),
 * undefined if the action has none. Its txs are sent as Safe txs
 */
export const getFallbackSafeForAction = async (
  hre: HardhatRuntimeEnvironment,
  action?: string,
  mtoken?: MTokenName,
) => {
  if (!action) return undefined;

  const customSigner = await hre.getCustomSigner();
  const safe = await customSigner.getFallbackSafe(
    action,
    mtoken,
    hre.network.config.chainId,
  );

  if (safe && (await hre.ethers.provider.getCode(safe)) === '0x') {
    throw new Error(
      `Fallback Safe ${safe} of the ${action} action is not a contract on ${hre.network.name}`,
    );
  }

  return safe;
};

/** An on-chain field changed by a tx: `field` goes from `current` to `target` */
export type FieldChange = {
  field: string;
  current: unknown;
  target: unknown;
};

/** Custom signer actions, each signs with its own wallet */
const signerActions = [
  'update-vault',
  'update-ac',
  'update-feed-mtoken',
  'update-feed-ptoken',
  'update-timelock',
  'update-lz',
  'update-lz-oapp-config',
  'axelar-wire-tokens',
  'axelar-update-config',
  'update-token',
  'deployer',
  'update-pause-manager',
] as const;

type SignerAction = (typeof signerActions)[number];

/**
 * Signer action whose wallet alone can sign for `safe`: the threshold is 1
 * and the wallet is an owner. `action` is tried first, then the other actions
 */
const findSingleSignerSafeOwner = async (
  hre: HardhatRuntimeEnvironment,
  safe: string,
  action?: SignerAction,
  mToken?: MTokenName,
) => {
  const safeContract = new ethers.Contract(
    safe,
    [
      'function getThreshold() view returns (uint256)',
      'function isOwner(address owner) view returns (bool)',
    ],
    hre.ethers.provider,
  );

  const threshold: BigNumber = await safeContract.getThreshold();
  if (!threshold.eq(1)) return undefined;

  const signer = await hre.getCustomSigner();
  const candidates = [
    ...new Set([...(action ? [action] : []), ...signerActions]),
  ];

  for (const candidate of candidates) {
    // actions without a wallet for the network / mToken throw
    const owner = await signer
      .getWalletAddress(candidate, mToken, hre.network.config.chainId)
      .catch(() => undefined);

    if (owner && (await safeContract.isOwner(owner))) {
      return { action: candidate, owner };
    }
  }

  return undefined;
};

const sendAndWaitForCustomTxSignDirect = async (
  hre: HardhatRuntimeEnvironment,
  populatedTx: PopulatedTransaction,
  txSignMetadata?: {
    idempotenceId?: string;
    mToken?: MTokenName;
    comment?: string;
    /**
     * backoffice refuses a Safe tx identical to one that likely executed in the
     * last 30 days, so a script re-run cannot duplicate it. Set to repeat on purpose
     */
    repeatSafeTx?: boolean;
    action?: SignerAction;
    subAction?:
      | 'add-payment-token'
      | 'grant-token-roles'
      | 'revoke-token-roles'
      | 'add-fee-waived'
      | 'set-round-data'
      | 'timelock-call-upgrade'
      | 'pause-function'
      | 'pause-contract'
      | 'set-vault-setting'
      | 'set-greenlist-enabled'
      | 'set-lz-rate-limit-configs'
      | 'set-aave-pool'
      | 'set-aave-deposits-enabled'
      | 'set-morpho-vault'
      | 'set-morpho-deposits-enabled'
      | 'set-usyc-deposits-enabled'
      | 'set-usyc-paired-vault'
      | 'set-auto-invest-fallback-enabled'
      | 'set-instant-limit'
      | 'set-mint-rate-limit'
      | 'set-wallet-bucket'
      | 'set-max-supply-cap'
      | 'set-clawback-receiver'
      | 'free-from-min-amount'
      | 'set-prefer-loan-liquidity'
      | 'set-mtoken-deposits-enabled'
      | 'set-ustb-deposits-enabled'
      | 'set-user-facing-roles'
      | 'set-role-admin'
      | 'set-function-permissions';
    /** skip the signer's tx simulation, e.g. for a call valid only after an upgrade */
    skipPrediction?: boolean;
    /** on-chain fields changed by the tx, for the sync report. Not sent to the signer */
    changes?: FieldChange[];
    /** sync only merges bulk calls with the same key. Not sent to the signer */
    batchKey?: string;
    /**
     * role the sender needs when the action wallet lacks it: the tx has to be
     * sent by a holder of the role, so only the calldata mode is supported
     * (replace `from`). The role delay decides the timelock
     */
    senderRole?: string;
    /**
     * wallet that sends the tx instead of the action wallet, the timelock
     * is resolved for it. Calldata mode only, unless it is the action wallet
     */
    sender?: string;
    /**
     * the Safe delegatecalls `to` (e.g. a MultiSendCallOnly batch). Safe txs
     * only, not timelocked. Not sent to the signer
     */
    safeDelegateCall?: boolean;
  },
  safe?: string,
  confirmations = 2,
) => {
  const hreNetwork: HardhatRuntimeEnvironment = hre;

  const networkCustomSigner = await hreNetwork.getCustomSigner();

  const signerMetadata = { ...(txSignMetadata ?? {}) };
  delete signerMetadata.changes;
  delete signerMetadata.batchKey;
  delete signerMetadata.safeDelegateCall;

  if (txSignMetadata?.safeDelegateCall && !safe) {
    throw new Error('safeDelegateCall requires a Safe caller');
  }

  let transaction: {
    data: string;
    to: string;
    value?: BigNumberish;
    operation?: 0 | 1;
  } = {
    data: populatedTx.data!,
    to: populatedTx.to!,
    value: populatedTx.value,
    ...(txSignMetadata?.safeDelegateCall ? { operation: 1 as const } : {}),
  };

  // a signer wallet is enough to sign for the Safe: it sends execTransaction
  // itself instead of a Safe proposal. The hardhat signer always does so
  if (safe && networkCustomSigner.type !== 'hardhatSigner') {
    const executor = await findSingleSignerSafeOwner(
      hre,
      safe,
      txSignMetadata?.action,
      txSignMetadata?.mToken,
    );

    if (executor) {
      const { action, owner } = executor;
      console.log(
        `Safe ${safe} is 1-of-N with owner ${owner} (${action}), executing`,
      );
      signerMetadata.action = action;
      transaction = {
        to: safe,
        value: undefined,
        data: encodeSafeExecByOwner(transaction, owner),
      };
      safe = undefined;
    }
  }

  const res = safe
    ? await networkCustomSigner.proposeSafeTransaction(transaction, {
        safe,
        comment: txSignMetadata?.comment,
        repeat: txSignMetadata?.repeatSafeTx,
      })
    : await networkCustomSigner.sendTransaction(transaction, {
        ...signerMetadata,
        chainId: hreNetwork.network.config.chainId,
        idempotenceId: txSignMetadata?.idempotenceId ?? hreNetwork.contextId,
      });

  if (res.type === 'calldataSigner') {
    return `calldata #${res.payload.index}`;
  }

  let resToReturn: unknown;

  if ('payload' in res) {
    console.log('Custom tx sign result detected, skipping...');
    resToReturn = res.payload;
    const txId = (res.payload as { txId?: string })?.txId ?? 'unknown';
    const comment = txSignMetadata?.comment ?? '';
    console.log(`${txId} - ${comment}`);
  } else if ('tx' in res) {
    logDeploy('Tx Submitted', hreNetwork.network.name, res.tx.hash);
    await res.tx.wait(confirmations);
    resToReturn = res.tx.hash;
  } else {
    throw new Error('Unknown tx signer type');
  }

  logDeploy(
    'Tx' + (networkCustomSigner.type === 'customSigner' ? '' : ' Submitted'),
    hreNetwork.network.name,
    typeof resToReturn === 'object'
      ? JSON.stringify(resToReturn)
      : (resToReturn as string),
  );

  return resToReturn;
};

const noFunctionPermissionSelector = ethers.utils
  .id('NoFunctionPermission(bytes32,bytes4,address)')
  .slice(0, 10);

/** Revert data of a failed call, nested differently by ethers v5 and nodes */
const findRevertData = (err: unknown, depth = 0): string | undefined => {
  if (!err || typeof err !== 'object' || depth > 4) return undefined;

  const { data, error } = err as { data?: unknown; error?: unknown };
  if (typeof data === 'string' && data.startsWith('0x')) return data;

  return findRevertData(data, depth + 1) ?? findRevertData(error, depth + 1);
};

/**
 * Role of a timelock-aware call for `proposer` (timelock manager preflight,
 * `getTargetRole`): `missingRole` if `proposer` has no access to the call.
 * The preflight only succeeds for functions guarded by a timelock-aware
 * modifier, so undefined (any other revert) means the call is not
 * timelock-aware
 */
const getTargetRole = async (
  timelockManager: MidasTimelockManager,
  populatedTx: PopulatedTransaction,
  proposer: string,
): Promise<
  { role: string; overrideDelay: number } | { missingRole: string } | undefined
> => {
  try {
    const [role, overrideDelay] = await timelockManager.getTargetRole(
      populatedTx.to!,
      populatedTx.data!,
      proposer,
    );
    return { role, overrideDelay };
  } catch (err) {
    const revertData = findRevertData(err);
    if (!revertData?.startsWith(noFunctionPermissionSelector)) {
      return undefined;
    }

    const [missingRole] = ethers.utils.defaultAbiCoder.decode(
      ['bytes32', 'bytes4', 'address'],
      `0x${revertData.slice(10)}`,
    );
    return { missingRole };
  }
};

const missingRoleError = (
  populatedTx: PopulatedTransaction,
  role: string,
  ...accounts: string[]
) =>
  new Error(
    `${accounts.join(' and ')} ${
      accounts.length > 1 ? 'have' : 'has'
    } no role ${role} required by the call ${populatedTx.data!.slice(
      0,
      10,
    )} to ${populatedTx.to}, it has to be sent by a holder of the role`,
  );

type TimelockRequirement = {
  timelockManager: MidasTimelockManager;
  role: string;
  delay: number;
};

/**
 * Resolves whether `populatedTx` must go through the timelock for `proposer`.
 * Uses the timelock manager preflight (`getTargetRole`): a call that is not
 * timelock-aware is not timelocked and is sent as is. Returns `missingRole`
 * if the call is timelock-aware but `proposer` has no access: sent as is it
 * would revert.
 * With `senderRole` the preflight is skipped: the call is sent by a holder of
 * the role, so the role delay decides.
 */
const getTimelockRequirement = async (
  hre: HardhatRuntimeEnvironment,
  populatedTx: PopulatedTransaction,
  proposer: string,
  senderRole?: string,
): Promise<TimelockRequirement | { missingRole: string } | undefined> => {
  const acAddress = getCurrentAddresses(hre)?.accessControl;
  if (!acAddress) return undefined;

  const ac = await hre.ethers.getContractAt('MidasAccessControl', acAddress);

  // legacy access control has no timelock manager
  const timelockManagerAddress = await ac
    .timelockManager()
    .catch(() => constants.AddressZero);
  if (timelockManagerAddress === constants.AddressZero) return undefined;

  const timelockManager = await hre.ethers.getContractAt(
    'MidasTimelockManager',
    timelockManagerAddress,
  );

  const targetRole = senderRole
    ? { role: senderRole, overrideDelay: 0 }
    : await getTargetRole(timelockManager, populatedTx, proposer);
  if (!targetRole || 'missingRole' in targetRole) return targetRole;

  const { role, overrideDelay } = targetRole;

  const [delay] = await ac.getRoleTimelockDelay(role, overrideDelay);
  if (delay === 0) return undefined;

  return { timelockManager, role, delay };
};

/** code of an EOA with an EIP-7702 delegation: it still sends its own txs */
const isEip7702Delegation = (code: string) =>
  /^0xef0100[0-9a-f]{40}$/i.test(code);

/** `safeMiddlewareWallet` if it is a contract (assumed a Safe), else undefined */
const getSafeCaller = async (
  hre: HardhatRuntimeEnvironment,
  safeMiddlewareWallet?: string,
) => {
  if (!safeMiddlewareWallet) return undefined;

  const code = await hre.ethers.provider.getCode(safeMiddlewareWallet);

  if (code === '0x' || isEip7702Delegation(code)) {
    console.warn('Safe wallet is passed but caller is not a contract');
    return undefined;
  }

  return safeMiddlewareWallet;
};

/**
 * Wraps the tx into `MidasTimelockManager.scheduleTimelockOperation` and sends
 * it via the custom signer
 */
const scheduleTimelockOperationTx = async (
  timelockManager: MidasTimelockManager,
  reason: string,
  ...args: Parameters<typeof sendAndWaitForCustomTxSignDirect>
) => {
  const [
    hre,
    populatedTx,
    txSignMetadata,
    safeMiddlewareWallet,
    confirmations,
  ] = args;

  const safeCaller = await getSafeCaller(hre, safeMiddlewareWallet);

  if (populatedTx.value && !BigNumber.from(populatedTx.value).isZero()) {
    throw new Error('Timelocked operations do not support msg.value');
  }

  const operationId = await timelockManager.getOperationId(
    populatedTx.to!,
    populatedTx.data!,
  );

  console.log(
    `Tx to ${populatedTx.to} requires timelock (${reason}), scheduling via ${timelockManager.address}`,
  );

  const scheduleTx =
    await timelockManager.populateTransaction.scheduleTimelockOperation({
      target: populatedTx.to!,
      data: populatedTx.data!,
    });

  const txId = await sendAndWaitForCustomTxSignDirect(
    hre,
    scheduleTx,
    {
      ...txSignMetadata,
      comment: `[timelock schedule] ${txSignMetadata?.comment ?? ''}`,
    },
    safeCaller,
    confirmations,
  );

  console.log(
    `Timelock operation scheduled. Operation id: ${operationId}, tx id: ${
      typeof txId === 'object' ? JSON.stringify(txId) : txId
    }`,
  );

  return txId;
};

export type TxSignMetadata = NonNullable<
  Parameters<typeof sendAndWaitForCustomTxSignDirect>[2]
>;

/** A tx recorded by `collectTxs` instead of being sent */
export type PlannedTx = {
  tx: PopulatedTransaction;
  metadata?: TxSignMetadata;
  safeMiddlewareWallet?: string;
  /** sent via `sendAndWaitForTimelockedTxSign` */
  alwaysTimelocked?: boolean;
};

type TxCollector = { txs: PlannedTx[]; skipped: string[] };

const txCollector = new AsyncLocalStorage<TxCollector>();

/**
 * Runs `fn` with the send helpers recording txs instead of sending them.
 * Returns the recorded txs in the order they were sent and the reasons of
 * the parts skipped via `logSkipped`
 */
export const collectTxs = async (fn: () => Promise<unknown>) => {
  const collector: TxCollector = { txs: [], skipped: [] };
  await txCollector.run(collector, fn);
  return collector;
};

/** Records the tx when called inside `collectTxs` */
const recordTx = (planned: PlannedTx) => {
  const collector = txCollector.getStore();
  if (!collector) return false;

  collector.txs.push(planned);
  return true;
};

/** Logs a skipped part of a step, also reported by `collectTxs` */
export const logSkipped = (reason: string) => {
  console.warn(`Skipped: ${reason}`);
  txCollector.getStore()?.skipped.push(reason);
};

/**
 * Sends a tx via the custom signer. If the call requires a timelock for the
 * sender, it is wrapped into `MidasTimelockManager.scheduleTimelockOperation`
 */
export const sendAndWaitForCustomTxSign = async (
  ...args: Parameters<typeof sendAndWaitForCustomTxSignDirect>
) => {
  const [
    hre,
    populatedTx,
    txSignMetadata,
    safeMiddlewareWallet,
    confirmations,
  ] = args;

  if (
    recordTx({
      tx: populatedTx,
      metadata: txSignMetadata,
      safeMiddlewareWallet,
    })
  ) {
    return 'planned';
  }

  let safeCaller = await getSafeCaller(hre, safeMiddlewareWallet);

  const senderRole = txSignMetadata?.senderRole;

  if (senderRole && (await hre.getCustomSigner()).type !== 'calldataSigner') {
    throw new Error(
      `"${txSignMetadata?.comment}" has to be sent by a holder of ${senderRole}, not the ${txSignMetadata?.action} wallet: run with --calldata and replace the sender`,
    );
  }

  const actionWallet = await getWalletAddressForAction(
    hre,
    txSignMetadata?.action ?? '',
    txSignMetadata?.mToken,
  );
  const sender = txSignMetadata?.sender;

  if (
    sender &&
    sender.toLowerCase() !== actionWallet?.toLowerCase() &&
    (await hre.getCustomSigner()).type !== 'calldataSigner'
  ) {
    throw new Error(
      `"${txSignMetadata?.comment}" has to be sent by ${sender}, not the ${txSignMetadata?.action} wallet: run with --calldata`,
    );
  }

  const proposer = safeCaller ?? sender ?? actionWallet;

  // a delegatecall runs in the Safe itself, the timelock cannot wrap it
  let timelock = txSignMetadata?.safeDelegateCall
    ? undefined
    : await getTimelockRequirement(hre, populatedTx, proposer, senderRole);

  if (timelock && 'missingRole' in timelock) {
    const { missingRole } = timelock;

    // the action wallet has no role for the call: its fallback Safe sends it
    const fallbackSafe =
      safeCaller || sender
        ? undefined
        : await getFallbackSafeForAction(
            hre,
            txSignMetadata?.action,
            txSignMetadata?.mToken,
          );

    if (!fallbackSafe) {
      throw missingRoleError(populatedTx, missingRole, proposer);
    }

    timelock = await getTimelockRequirement(hre, populatedTx, fallbackSafe);

    if (timelock && 'missingRole' in timelock) {
      throw missingRoleError(populatedTx, missingRole, proposer, fallbackSafe);
    }

    console.log(
      `${txSignMetadata?.action} wallet ${proposer} has no role ${missingRole}, sending via its fallback Safe ${fallbackSafe}`,
    );
    safeCaller = fallbackSafe;
  }

  if (!timelock) {
    return sendAndWaitForCustomTxSignDirect(
      hre,
      populatedTx,
      txSignMetadata,
      safeCaller,
      confirmations,
    );
  }

  const { timelockManager, role, delay } = timelock;

  return scheduleTimelockOperationTx(
    timelockManager,
    `role: ${role}, delay: ${delay}s`,
    hre,
    populatedTx,
    txSignMetadata,
    safeCaller,
    confirmations,
  );
};

/**
 * Fallback Safe of the action for an always timelocked call: set if the
 * action wallet has no role for the call while the Safe has. Otherwise the
 * action wallet schedules it, whatever the preflight says
 */
const getAlwaysTimelockedFallbackSafe = async (
  hre: HardhatRuntimeEnvironment,
  timelockManager: MidasTimelockManager,
  populatedTx: PopulatedTransaction,
  txSignMetadata?: TxSignMetadata,
) => {
  const action = txSignMetadata?.action;
  if (!action || txSignMetadata?.sender || txSignMetadata?.senderRole) {
    return undefined;
  }

  const actionWallet = await getWalletAddressForAction(
    hre,
    action,
    txSignMetadata?.mToken,
  );
  const walletRole = await getTargetRole(
    timelockManager,
    populatedTx,
    actionWallet,
  );
  if (!walletRole || !('missingRole' in walletRole)) return undefined;

  const fallbackSafe = await getFallbackSafeForAction(
    hre,
    action,
    txSignMetadata?.mToken,
  );
  if (!fallbackSafe) return undefined;

  const safeRole = await getTargetRole(
    timelockManager,
    populatedTx,
    fallbackSafe,
  );
  if (!safeRole || 'missingRole' in safeRole) return undefined;

  console.log(
    `${action} wallet ${actionWallet} has no role ${walletRole.missingRole}, sending via its fallback Safe ${fallbackSafe}`,
  );

  return fallbackSafe;
};

/**
 * Same as `sendAndWaitForCustomTxSign`, but for the calls that are always
 * timelocked (constant override delay). Skips the on-chain detection, which
 * sends the tx as is when the access control is not wired or the role is not
 * granted yet, and always schedules via the timelock manager of the network
 */
export const sendAndWaitForTimelockedTxSign = async (
  ...args: Parameters<typeof sendAndWaitForCustomTxSignDirect>
) => {
  const [
    hre,
    populatedTx,
    txSignMetadata,
    safeMiddlewareWallet,
    confirmations,
  ] = args;

  if (
    recordTx({
      tx: populatedTx,
      metadata: txSignMetadata,
      safeMiddlewareWallet,
      alwaysTimelocked: true,
    })
  ) {
    return 'planned';
  }

  const timelockManagerAddress = getCurrentAddresses(hre)?.timelockManager;

  if (!timelockManagerAddress) {
    throw new Error('Timelock manager address is not set');
  }

  const timelockManager = await hre.ethers.getContractAt(
    'MidasTimelockManager',
    timelockManagerAddress,
  );

  return scheduleTimelockOperationTx(
    timelockManager,
    'always timelocked',
    hre,
    populatedTx,
    txSignMetadata,
    safeMiddlewareWallet ??
      (await getAlwaysTimelockedFallbackSafe(
        hre,
        timelockManager,
        populatedTx,
        txSignMetadata,
      )),
    confirmations,
  );
};

/**
 * Pause manager of the access control, the one that vaults and tokens check.
 * If the access control is not wired yet, falls back to the configured pause
 * manager (the one `wire:ac` wires): txs to it can be submitted now and
 * executed once `initializeRelationships` is executed. Undefined (logged as
 * skipped) if there is none
 */
export const getPauseManager = async (
  hre: HardhatRuntimeEnvironment,
  accessControlAddress: string,
) => {
  const ac = await getContractAt(
    hre,
    'MidasAccessControl',
    accessControlAddress,
  );
  let pauseManager: string = await ac.pauseManager();

  if (pauseManager === constants.AddressZero) {
    const configured = getCurrentAddresses(hre)?.pauseManager;

    if (!configured) {
      logSkipped(
        `access control ${accessControlAddress} has no pause manager and none is configured`,
      );
      return undefined;
    }

    console.warn(
      `access control ${accessControlAddress} is not wired yet (initializeRelationships), using the configured pause manager ${configured}: the txs can be executed only after the wiring`,
    );
    pauseManager = configured;
  }

  return hre.ethers.getContractAt('MidasPauseManager', pauseManager);
};

export const toFunctionSelector = (signature: string) => {
  return ethers.utils.id(signature).slice(0, 10);
};
