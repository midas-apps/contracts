import {
  impersonateAccount,
  mine,
  setBalance,
} from '@nomicfoundation/hardhat-network-helpers';
import { increase } from '@nomicfoundation/hardhat-network-helpers/dist/src/helpers/time';
import { SignerWithAddress } from '@nomiclabs/hardhat-ethers/signers';
import { BigNumber, constants, PopulatedTransaction } from 'ethers';
import { id, parseUnits, solidityKeccak256 } from 'ethers/lib/utils';
import { ethers } from 'hardhat';
import { HardhatRuntimeEnvironment } from 'hardhat/types';

import {
  deployAndVerify,
  getDeployer,
  sendAndWaitForCustomTxSign,
} from './utils';

import { MTokenName } from '../../../config';
import {
  getCurrentAddresses,
  V2VaultType,
} from '../../../config/constants/addresses';
import { getRolesForToken } from '../../../helpers/roles';
import { logDeploy } from '../../../helpers/utils';
import {
  MidasAccessControl,
  MidasTimelockController__factory,
  ProxyAdmin,
  TimelockController,
} from '../../../typechain-types';
import {
  assertReinitializerCovered,
  getImplAddress,
  verifyReinitializersConsumed,
} from '../../upgrades/common/reinitializer';
import { networkDeploymentConfigs } from '../configs/network-configs';

export type DeployTimelockConfig = {
  minDelay: number;
  proposer: string;
  executor?: string;
};

/** the Safes controlling the timelock have to be exactly 2 of 3 */
const TIMELOCK_SAFE_THRESHOLD = 2;
const TIMELOCK_SAFE_OWNERS = 3;

/** Threshold and owners of `address`, undefined if it is not a Safe */
const readSafe = async (
  provider: HardhatRuntimeEnvironment['ethers']['provider'],
  address: string,
) => {
  if ((await provider.getCode(address)) === '0x') return undefined;

  const safe = new ethers.Contract(
    address,
    [
      'function getThreshold() view returns (uint256)',
      'function getOwners() view returns (address[])',
    ],
    provider,
  );

  return Promise.all([safe.getThreshold(), safe.getOwners()])
    .then(([threshold, owners]: [BigNumber, string[]]) => ({
      threshold,
      owners,
    }))
    .catch((e) => {
      if (e?.code !== 'CALL_EXCEPTION') throw e;
      return undefined;
    });
};

/**
 * Requires the proxy admin timelock of the network to be controlled by the
 * Safes of the network config only:
 * - the proposer (`timelock.proposer`) holds PROPOSER_ROLE and CANCELLER_ROLE,
 *   the executor (`timelock.executor`, the proposer by default) holds
 *   EXECUTOR_ROLE
 * - no other initial proposer / executor holds a role and EXECUTOR_ROLE is
 *   not open
 * - the proposer and the executor are 2 of 3 Safes
 * - the upgrade guardian (`safes.guardianSafe`), if set, is a Safe
 * Throws with all the mismatches found
 */
export const requireMidasTimelock = async (hre: HardhatRuntimeEnvironment) => {
  const networkConfig = networkDeploymentConfigs[hre.network.config.chainId!];
  const timelockAddress = getCurrentAddresses(hre)?.timelock;

  if (!timelockAddress) {
    throw new Error('Timelock address is not found in addresses config');
  }

  if (!networkConfig?.timelock) {
    throw new Error('Timelock config is not found');
  }

  const provider = hre.ethers.provider;

  if ((await provider.getCode(timelockAddress)) === '0x') {
    throw new Error(
      `Timelock ${timelockAddress} is not a contract on ${hre.network.name}`,
    );
  }

  const timelock = MidasTimelockController__factory.connect(
    timelockAddress,
    provider,
  );
  const proposer = networkConfig.timelock.proposer;
  const executor = networkConfig.timelock.executor ?? proposer;
  const guardian = networkConfig.safes?.guardianSafe;

  const same = (a: string, b: string) => a.toLowerCase() === b.toLowerCase();
  const holds = (role: string, account: string) =>
    timelock.hasRole(id(role), account);

  const mismatches: string[] = [];

  const expected = [
    { role: 'PROPOSER_ROLE', account: proposer },
    { role: 'CANCELLER_ROLE', account: proposer },
    { role: 'EXECUTOR_ROLE', account: executor },
  ];

  for (const { role, account } of expected) {
    if (!(await holds(role, account))) {
      mismatches.push(`${account} does not hold ${role}`);
    }
  }

  // role holders cannot be enumerated: the initial ones and the open
  // executor role are the known ways to hold a role besides the config
  const [initialProposers, initialExecutors] = await Promise.all([
    timelock.getInitialProposers(),
    timelock.getInitialExecutors(),
  ]);

  const others = [
    ...initialProposers.flatMap((account) =>
      same(account, proposer)
        ? []
        : [
            { role: 'PROPOSER_ROLE', account },
            { role: 'CANCELLER_ROLE', account },
          ],
    ),
    ...[...initialExecutors, constants.AddressZero].flatMap((account) =>
      same(account, executor) ? [] : [{ role: 'EXECUTOR_ROLE', account }],
    ),
  ];

  for (const { role, account } of others) {
    if (await holds(role, account)) {
      mismatches.push(
        account === constants.AddressZero
          ? `${role} is open to any account`
          : `${account} holds ${role}, not in the network config`,
      );
    }
  }

  for (const account of new Set([proposer, executor])) {
    const safe = await readSafe(provider, account);

    if (!safe) {
      mismatches.push(`${account} is not a Safe`);
    } else if (
      !safe.threshold.eq(TIMELOCK_SAFE_THRESHOLD) ||
      safe.owners.length !== TIMELOCK_SAFE_OWNERS
    ) {
      mismatches.push(
        `Safe ${account} is ${safe.threshold} of ${safe.owners.length}, expected ${TIMELOCK_SAFE_THRESHOLD} of ${TIMELOCK_SAFE_OWNERS}`,
      );
    }
  }

  if (guardian && !(await readSafe(provider, guardian))) {
    mismatches.push(`upgrade guardian ${guardian} is not a Safe`);
  }

  if (mismatches.length) {
    throw new Error(
      `Timelock ${timelockAddress} does not match the network config: ${mismatches.join(
        '; ',
      )}`,
    );
  }
};

export const deployTimelock = async (hre: HardhatRuntimeEnvironment) => {
  const deployer = await getDeployer(hre);

  const networkConfig = networkDeploymentConfigs[hre.network.config.chainId!];

  if (!networkConfig) {
    throw new Error('Network config is not found');
  }

  const { timelock } = networkConfig;

  if (!timelock) {
    throw new Error('Timelock config is not found');
  }

  const timelockContractName = 'MidasTimelockController';

  const timelockContract = await deployAndVerify(
    hre,
    timelockContractName,
    [
      timelock.minDelay,
      [timelock.proposer],
      [timelock.executor ?? timelock.proposer],
    ],
    deployer,
  );

  logDeploy(timelockContractName, undefined, timelockContract.address);
};

export type GetUpgradeTxParams = {
  proxyAddress: string;
  newImplementation: string;
  initializer?: string;
  initializerCalldata?: string;
  contractName: string;
  // overrides the artifact ABI lookup by `contractName` (e.g. for external contracts)
  abi?: unknown[];
};

const getUpgradeAbi = async (
  hre: HardhatRuntimeEnvironment,
  params: GetUpgradeTxParams,
) => params.abi ?? (await hre.artifacts.readArtifact(params.contractName)).abi;

export type GetVaultUpgradeTxParams = GetUpgradeTxParams & {
  vaultType: V2VaultType;
  mToken: MTokenName;
};

export type TransferOwnershipTxParams = {
  newOwner: string;
};

type PopulateTxFn = (
  timelockContract: TimelockController,
  adminAddress: string,
  saltHash: string,
  calldata: string,
  validateSimulation: boolean,
) => Promise<{
  tx?: PopulatedTransaction;
  operationHash: string;
  type: 'propose' | 'execute';
  verifyParameters?: unknown;
}>;

export const proposeTimeLockUpgradeTx = async (
  hre: HardhatRuntimeEnvironment,
  upgradeParams: GetUpgradeTxParams,
  salt: string,
) => {
  return await createUpgradeTimelockTx(
    hre,
    upgradeParams,
    salt,
    proposeTimelockTx,
  );
};

// Layer 2: verify consumption after execution. When the execute tx routed to a
// Safe and isn't on-chain yet, defer to the standalone verify script.
const verifyReinitializersAfterUpgrade = async (
  hre: HardhatRuntimeEnvironment,
  params: GetUpgradeTxParams,
) => {
  const provider = hre.ethers.provider;
  const readImpl = () => getImplAddress(provider, params.proxyAddress);
  const isUpgraded = (impl: string | null) =>
    impl?.toLowerCase() === params.newImplementation.toLowerCase();

  let impl = await readImpl();
  if (
    !isUpgraded(impl) &&
    ['hardhat', 'localhost'].includes(hre.network.name)
  ) {
    await mine();
    impl = await readImpl();
  }
  if (!isUpgraded(impl)) {
    console.warn(
      `Upgrade of ${params.proxyAddress} is not executed on-chain yet ` +
        `(impl is still ${impl}). Once the tx confirms, run ` +
        `scripts/upgrades/verifyUpgrade_Reinitializers.ts to verify ` +
        `reinitializers are consumed.`,
    );
    return;
  }
  await verifyReinitializersConsumed({
    provider,
    proxyAddress: params.proxyAddress,
    abi: await getUpgradeAbi(hre, params),
  });
  console.log(`Reinitializer verify passed for ${params.proxyAddress}`);
};

export const executeTimeLockUpgradeTx = async (
  hre: HardhatRuntimeEnvironment,
  upgradeParams: GetUpgradeTxParams,
  salt: string,
) => {
  const result = await createUpgradeTimelockTx(
    hre,
    upgradeParams,
    salt,
    executeTimelockTx,
  );
  if (result) await verifyReinitializersAfterUpgrade(hre, upgradeParams);
  return result;
};

export const validateSimulateTimeLockUpgradeTx = async (
  hre: HardhatRuntimeEnvironment,
  upgradeParams: GetVaultUpgradeTxParams,
  salt: string,
) => {
  const result = await createUpgradeTimelockTx(
    hre,
    upgradeParams,
    salt,
    executeTimelockTx,
    async (tx) => {
      await validateSimulateContractUpgrade(hre, upgradeParams, tx);
    },
  );
  if (result) await verifyReinitializersAfterUpgrade(hre, upgradeParams);
  return result;
};

export const validateSimulateTimeLockProposeUpgradeTx = async (
  hre: HardhatRuntimeEnvironment,
  upgradeParams: GetVaultUpgradeTxParams,
  salt: string,
) => {
  return await createUpgradeTimelockTx(
    hre,
    upgradeParams,
    salt,
    proposeTimelockTx,
    async (tx) => {
      await impersonateAccount(tx.from!);
      await setBalance(tx.from!, ethers.utils.parseEther('1000'));
      const upgradeSigner = await hre.ethers.getSigner(tx.from!);
      await (await upgradeSigner.sendTransaction(tx)).wait();
    },
  );
};

/**
 * Fork-only: sends `populatedTx` from `signer`. If the call is timelocked for
 * the signer, it is scheduled via MidasTimelockManager, time is advanced past
 * the delay and the operation is executed by the timelock manager admin.
 */
export const sendOnForkWithTimelock = async (
  hre: HardhatRuntimeEnvironment,
  ac: MidasAccessControl,
  timelockManagerAdmin: SignerWithAddress,
  signer: SignerWithAddress,
  populatedTx: PopulatedTransaction,
) => {
  const timelockManagerAddress = await ac
    .timelockManager()
    .catch(() => constants.AddressZero);

  const timelockManager =
    timelockManagerAddress !== constants.AddressZero
      ? await hre.ethers.getContractAt(
          'MidasTimelockManager',
          timelockManagerAddress,
        )
      : undefined;

  const targetRole = await timelockManager
    ?.getTargetRole(populatedTx.to!, populatedTx.data!, signer.address)
    .catch(() => undefined);

  const delay = targetRole
    ? (await ac.getRoleTimelockDelay(targetRole[0], targetRole[1]))[0]
    : 0;

  if (!timelockManager || delay === 0) {
    return (await signer.sendTransaction(populatedTx)).wait();
  }

  await timelockManager.connect(signer).scheduleTimelockOperation({
    target: populatedTx.to!,
    data: populatedTx.data!,
  });

  await increase(delay + 1);
  await mine();

  return (
    await timelockManager
      .connect(timelockManagerAdmin)
      .executeTimelockOperation(populatedTx.to!, populatedTx.data!, true)
  ).wait();
};

const bigNumberMax = (bn1: BigNumber, bn2: BigNumber) => {
  return bn1.gt(bn2) ? bn1 : bn2;
};

const validateSimulateContractUpgrade = async (
  hre: HardhatRuntimeEnvironment,
  upgradeParams: GetVaultUpgradeTxParams,
  tx: PopulatedTransaction,
) => {
  const timelock = await getTimelockContract(hre);

  await increase((await timelock.getMinDelay()).toNumber());
  await mine();

  const proxyAdmin = await getProxyAdmin(hre);
  const proxyAdminOwner = await proxyAdmin.owner();

  if (proxyAdminOwner !== timelock.address) {
    const proxyAdminOwnerSigner = await hre.ethers.getSigner(proxyAdminOwner);
    await impersonateAccount(proxyAdminOwner);
    await setBalance(proxyAdminOwner, ethers.utils.parseEther('1000'));
    await proxyAdmin
      .connect(proxyAdminOwnerSigner)
      .transferOwnership(timelock.address);
  }

  // simulation runs against v2 vaults only
  const addresses = getCurrentAddresses(hre, 'v2');

  const acContract = await hre.ethers.getContractAt(
    'MidasAccessControl',
    addresses!.accessControl!,
  );

  const roles = getRolesForToken(upgradeParams.mToken);
  const acAdminAddress = '0xd4195CF4df289a4748C1A7B6dDBE770e27bA1227';

  for (const address of [tx.from!, acAdminAddress]) {
    await impersonateAccount(address);
    await setBalance(address, ethers.utils.parseEther('1000'));
  }

  const [testUser] = await hre.ethers.getSigners();

  await setBalance(testUser.address, ethers.utils.parseEther('1000'));

  const upgradeSigner = await hre.ethers.getSigner(tx.from!);
  const acAdminSigner = await hre.ethers.getSigner(acAdminAddress);

  await (await upgradeSigner.sendTransaction(tx)).wait();

  const send = (signer: SignerWithAddress, populatedTx: PopulatedTransaction) =>
    sendOnForkWithTimelock(hre, acContract, acAdminSigner, signer, populatedTx);

  const mToken = await hre.ethers.getContractAt(
    'IMToken',
    addresses![upgradeParams.mToken]!.token!,
    testUser,
  );
  const manageableVault = await hre.ethers.getContractAt(
    'ManageableVault',
    upgradeParams.proxyAddress,
    testUser,
  );
  const mTokenDataFeed = await hre.ethers.getContractAt(
    'DataFeed',
    await manageableVault.mTokenDataFeed(),
    testUser,
  );

  const aggregator = await hre.ethers.getContractAt(
    'CustomAggregatorV3CompatibleFeed',
    await mTokenDataFeed.aggregator(),
    testUser,
  );

  const newPToken = await (
    await hre.ethers.getContractFactory('ERC20Mock', testUser)
  ).deploy(18);

  const rolesToGrant = [
    roles.depositVaultAdmin,
    roles.redemptionVaultAdmin,
    roles.minter,
    roles.burner,
    roles.customFeedAdmin,
  ].filter((role): role is string => role !== null);

  for (const role of rolesToGrant) {
    if (await acContract.hasRole(role, testUser.address)) continue;
    await send(
      acAdminSigner,
      await acContract.populateTransaction.grantRoleMult([
        { role, account: testUser.address, delay: 0 },
      ]),
    );
  }

  if (roles.customFeedAdmin) {
    await send(
      testUser,
      await aggregator.populateTransaction.setRoundDataSafe(
        await aggregator.lastAnswer(),
      ),
    );
  }

  if (await manageableVault.greenlistEnabled()) {
    await send(
      testUser,
      await manageableVault.populateTransaction.setGreenlistEnable(false),
    );
  }

  await send(
    testUser,
    await manageableVault.populateTransaction.addPaymentToken(
      newPToken.address,
      mTokenDataFeed.address,
      0,
      constants.MaxUint256,
      false,
    ),
  );

  // lift all configured instant limit windows
  for (const { window } of await manageableVault.getInstantLimitStatuses()) {
    await send(
      testUser,
      await manageableVault.populateTransaction.setInstantLimitConfig(
        window,
        constants.MaxUint256,
      ),
    );
  }

  const minMTokenAmount = (await manageableVault.minAmount()).mul(2);

  if (upgradeParams.vaultType.startsWith('depositVault')) {
    const depositVault = await hre.ethers.getContractAt(
      'DepositVault',
      upgradeParams.proxyAddress,
      testUser,
    );

    if (!(await acContract.hasRole(roles.minter, depositVault.address))) {
      await send(
        acAdminSigner,
        await acContract.populateTransaction.grantRoleMult([
          { role: roles.minter, account: depositVault.address, delay: 0 },
        ]),
      );
    }

    const minForFirstDeposit = (
      await depositVault.minMTokenAmountForFirstDeposit()
    ).mul(2);

    const amountToDeposit = bigNumberMax(
      bigNumberMax(minMTokenAmount, minForFirstDeposit),
      parseUnits('10'),
    );

    await newPToken.mint(testUser.address, amountToDeposit.mul(4));
    await newPToken.approve(depositVault.address, amountToDeposit.mul(4));

    // regular deposit instant
    await depositVault['depositInstant(address,uint256,uint256,bytes32)'](
      newPToken.address,
      amountToDeposit,
      constants.Zero,
      constants.HashZero,
    );

    // deposit instant with custom recipient
    await depositVault[
      'depositInstant(address,uint256,uint256,bytes32,address)'
    ](
      newPToken.address,
      amountToDeposit,
      constants.Zero,
      constants.HashZero,
      testUser.address,
    );

    // regular deposit request
    await depositVault['depositRequest(address,uint256,bytes32)'](
      newPToken.address,
      amountToDeposit,
      constants.HashZero,
    );

    // deposit request with custom recipients and no instant share
    await depositVault[
      'depositRequest(address,uint256,bytes32,address,uint256,uint256,address)'
    ](
      newPToken.address,
      amountToDeposit,
      constants.HashZero,
      testUser.address,
      0,
      0,
      testUser.address,
    );
  } else if (upgradeParams.vaultType.startsWith('redemptionVault')) {
    const redemptionVault = await hre.ethers.getContractAt(
      'RedemptionVault',
      upgradeParams.proxyAddress,
      testUser,
    );

    if (!(await acContract.hasRole(roles.burner, redemptionVault.address))) {
      await send(
        acAdminSigner,
        await acContract.populateTransaction.grantRoleMult([
          { role: roles.burner, account: redemptionVault.address, delay: 0 },
        ]),
      );
    }

    const amountToRedeem = bigNumberMax(minMTokenAmount, parseUnits('10'));

    await send(
      testUser,
      await mToken.populateTransaction.mint(
        testUser.address,
        amountToRedeem.mul(4),
      ),
    );
    await mToken.approve(redemptionVault.address, amountToRedeem.mul(4));
    await newPToken.mint(redemptionVault.address, amountToRedeem.mul(8));

    // regular redeem instant
    await redemptionVault['redeemInstant(address,uint256,uint256)'](
      newPToken.address,
      amountToRedeem,
      constants.Zero,
    );

    // redeem instant with custom recipient
    await redemptionVault['redeemInstant(address,uint256,uint256,address)'](
      newPToken.address,
      amountToRedeem,
      constants.Zero,
      testUser.address,
    );

    // regular redeem request
    await redemptionVault['redeemRequest(address,uint256)'](
      newPToken.address,
      amountToRedeem,
    );

    // redeem request with custom recipients and no instant share
    await redemptionVault[
      'redeemRequest(address,uint256,address,uint256,uint256,address)'
    ](
      newPToken.address,
      amountToRedeem,
      testUser.address,
      0,
      0,
      testUser.address,
    );
  } else {
    throw new Error('Contract type not supported');
  }

  console.log('Contract upgrade validation passed');
};

export const proposeTimeLockTransferOwnershipTx = async (
  hre: HardhatRuntimeEnvironment,
  transferOwnershipParams: TransferOwnershipTxParams,
  salt: string,
) => {
  return await createTransferOwnershipTimelockTx(
    hre,
    transferOwnershipParams,
    salt,
    proposeTimelockTx,
  );
};

export const executeTimeLockTransferOwnershipTx = async (
  hre: HardhatRuntimeEnvironment,
  transferOwnershipParams: TransferOwnershipTxParams,
  salt: string,
) => {
  return await createTransferOwnershipTimelockTx(
    hre,
    transferOwnershipParams,
    salt,
    executeTimelockTx,
  );
};

export const proposeTimeLockUpdateDelayTx = async (
  hre: HardhatRuntimeEnvironment,
) => {
  return await createUpdateDelayTimelockTx(hre, proposeTimelockTx);
};

export const executeTimeLockUpdateDelayTx = async (
  hre: HardhatRuntimeEnvironment,
) => {
  return await createUpdateDelayTimelockTx(hre, executeTimelockTx);
};

const getUpgradeTx = async (
  hre: HardhatRuntimeEnvironment,
  { newImplementation, proxyAddress, initializerCalldata }: GetUpgradeTxParams,
) => {
  const admin = await getProxyAdmin(hre);

  const upgradeCallData = initializerCalldata
    ? admin.interface.encodeFunctionData('upgradeAndCall', [
        proxyAddress,
        newImplementation,
        initializerCalldata,
      ])
    : admin.interface.encodeFunctionData('upgrade', [
        proxyAddress,
        newImplementation,
      ]);

  return upgradeCallData;
};

const getTransferOwnershipTx = async (
  hre: HardhatRuntimeEnvironment,
  { newOwner }: { newOwner: string },
) => {
  const admin = await getProxyAdmin(hre);

  const upgradeCallData = admin.interface.encodeFunctionData(
    'transferOwnership',
    [newOwner],
  );

  return upgradeCallData;
};

const executeTimelockTx: PopulateTxFn = async (
  timelockContract: TimelockController,
  toAddress: string,
  saltHash: string,
  calldata: string,
  validateSimulation: boolean,
) => {
  const type = 'execute' as const;
  const params = [
    toAddress,
    0,
    calldata,
    constants.HashZero,
    saltHash,
  ] as const;

  const operationHash = await timelockContract.hashOperation(...params);

  const isOperationReady = await timelockContract.isOperationReady(
    operationHash,
  );

  if (validateSimulation && !isOperationReady) {
    throw new Error('Operation is not ready or not found');
  }

  const tx = await timelockContract.populateTransaction.execute(...params);

  return { tx, operationHash, type, verifyParameters: params };
};

const proposeTimelockTx: PopulateTxFn = async (
  timelockContract: TimelockController,
  toAddress: string,
  saltHash: string,
  calldata: string,
) => {
  const type = 'propose' as const;
  const params = [
    toAddress,
    0,
    calldata,
    constants.HashZero,
    saltHash,
  ] as const;

  const operationHash = await timelockContract.hashOperation(...params);

  const isOperationExists = await timelockContract.isOperation(operationHash);

  if (isOperationExists) {
    throw new Error('Operation is already exists');
  }
  const tx = await timelockContract.populateTransaction.schedule(
    ...params,
    await timelockContract.getMinDelay(),
  );

  return { tx, operationHash, type, verifyParameters: params };
};

type ValidateTimelockTxParams = (hre: HardhatRuntimeEnvironment) => Promise<{
  isValid: boolean;
  calldata?: string;
  txComments?: {
    propose: string;
    execute: string;
  };
}>;

const createUpgradeTimelockTx = async (
  hre: HardhatRuntimeEnvironment,
  params: GetUpgradeTxParams,
  salt: string,
  populateTx: PopulateTxFn,
  txSendCallback?: (tx: PopulatedTransaction) => Promise<unknown>,
) => {
  return createTimeLockTx(
    hre,
    salt,
    async (hre) => {
      const admin = await getProxyAdmin(hre);

      const currentImpl = await admin.getProxyImplementation(
        params.proxyAddress,
      );

      if (
        currentImpl.toLowerCase() === params.newImplementation.toLowerCase()
      ) {
        throw new Error(
          `Already using new implementation for ${params.proxyAddress}`,
        );
      }

      if (params.initializer && params.initializerCalldata) {
        console.log(
          `Using custom initializer ${params.initializer} with calldata ${params.initializerCalldata}`,
        );
      }

      // Runs even under skipValidation — this is the incident-preventing check.
      await assertReinitializerCovered({
        provider: hre.ethers.provider,
        proxyAddress: params.proxyAddress,
        newImplementation: params.newImplementation,
        abi: await getUpgradeAbi(hre, params),
        initializerCalldata: params.initializerCalldata,
      });

      return {
        isValid: true,
        calldata: await getUpgradeTx(hre, params),
        txComments: {
          propose: `Propose upgrade of ${params.proxyAddress} to impl. ${params.newImplementation}`,
          execute: `Execute upgrade of ${params.proxyAddress} to impl. ${params.newImplementation}`,
        },
      };
    },
    populateTx,
    txSendCallback,
  );
};

const getTimelockContract = async (hre: HardhatRuntimeEnvironment) => {
  const networkAddresses = getCurrentAddresses(hre);

  return await hre.ethers.getContractAt(
    'MidasTimelockController',
    networkAddresses!.timelock!,
  );
};

const createTransferOwnershipTimelockTx = async (
  hre: HardhatRuntimeEnvironment,
  params: TransferOwnershipTxParams,
  salt: string,
  populateTx: PopulateTxFn,
) => {
  return createTimeLockTx(
    hre,
    salt,
    async (hre) => {
      const timelockContract = await getTimelockContract(hre);

      const admin = await getProxyAdmin(hre);

      const currentOwner = await admin.owner();

      if (currentOwner.toLowerCase() === params.newOwner.toLowerCase()) {
        throw new Error(
          `NewOwner ${params.newOwner} is already the owner of proxy admin`,
        );
      }

      if (
        currentOwner.toLowerCase() !== timelockContract.address.toLowerCase()
      ) {
        throw new Error(
          `Owner ${currentOwner} is not the timelock contract ${timelockContract.address}`,
        );
      }

      return {
        isValid: true,
        calldata: await getTransferOwnershipTx(hre, params),
        txComments: {
          propose: `Propose transfer ProxyAdmin ownership to ${params.newOwner}`,
          execute: `Execute transfer ProxyAdmin ownership to ${params.newOwner}`,
        },
      };
    },
    populateTx,
  );
};

// Sets the on-chain min delay to the network's configured timelock.minDelay.
const createUpdateDelayTimelockTx = async (
  hre: HardhatRuntimeEnvironment,
  populateTx: PopulateTxFn,
) => {
  const newDelay =
    networkDeploymentConfigs[hre.network.config.chainId!]?.timelock?.minDelay;

  if (newDelay === undefined) {
    throw new Error('Timelock config is not found');
  }

  const timelockContract = await getTimelockContract(hre);
  const currentDelay = await timelockContract.getMinDelay();

  return createTimeLockTx(
    hre,
    // the same for propose and execute: the delay changes only on execution
    `timelock-update-delay-${currentDelay}-${newDelay}`,
    async () => {
      if (currentDelay.eq(newDelay)) {
        throw new Error(`Timelock min delay is already ${newDelay}`);
      }

      return {
        isValid: true,
        calldata: timelockContract.interface.encodeFunctionData('updateDelay', [
          newDelay,
        ]),
        txComments: {
          propose: `Propose timelock min delay update from ${currentDelay} to ${newDelay}`,
          execute: `Execute timelock min delay update from ${currentDelay} to ${newDelay}`,
        },
      };
    },
    populateTx,
    undefined,
    timelockContract.address,
  );
};

const createTimeLockTx = async (
  hre: HardhatRuntimeEnvironment,
  salt: string,
  validateParams: ValidateTimelockTxParams,
  populateTx: PopulateTxFn,
  txSendCallback?: (tx: PopulatedTransaction) => Promise<unknown>,
  // defaults to the ProxyAdmin
  targetAddress?: string,
): Promise<boolean> => {
  const { isValid, calldata, txComments } = await validateParams(hre);

  if (!isValid || !calldata) {
    console.log('Validation is not passed, skipping...');
    return false;
  }

  const admin = await getProxyAdmin(hre);
  const target = targetAddress ?? admin.address;

  const networkAddresses = getCurrentAddresses(hre);

  const timelockContract = await hre.ethers.getContractAt(
    'MidasTimelockController',
    networkAddresses!.timelock!,
  );

  const currentAdminOwner = await admin.owner();

  if (!hre.skipValidation) {
    await requireMidasTimelock(hre);

    if (
      currentAdminOwner.toLowerCase() !== timelockContract.address.toLowerCase()
    ) {
      throw new Error(
        `Admin owner ${currentAdminOwner} is not the timelock contract ${timelockContract.address}`,
      );
    }

    const { status, err } = await hre.ethers.provider
      .call({
        to: target,
        from: timelockContract.address,
        data: calldata,
      })
      .then((returnData) => {
        const revertReason = parseRevertReason(returnData);
        return { status: revertReason === null, err: revertReason };
      });

    if (!status) {
      throw new Error(`Simulation failed: ${err}`);
    }
  }

  const saltHash = solidityKeccak256(['string'], [salt]);

  const { operationHash, type, tx, verifyParameters } = await populateTx(
    timelockContract,
    target,
    saltHash,
    calldata,
    !hre.skipValidation,
  );

  if (!tx) {
    console.warn('Skipping sending tx, operation hash: ', operationHash);
    return false;
  }

  const [caller] =
    type === 'propose'
      ? await timelockContract.getInitialProposers()
      : await timelockContract.getInitialExecutors();

  console.log(`Timelock operation id for: ${operationHash}`);
  console.log('Verify parameters: ', verifyParameters);

  if (!txSendCallback) {
    const comment = txComments?.[type] ?? '';
    const res = await sendAndWaitForCustomTxSign(
      hre,
      tx,
      {
        action: 'update-timelock',
        subAction: 'timelock-call-upgrade',
        comment,
      },
      caller,
    );
    console.log('Transaction successfully submitted', res);
  } else {
    // simulations impersonate the actual timelock proposer / executor
    await txSendCallback({ ...tx, from: caller });
  }

  return true;
};

const getProxyAdmin = async (hre: HardhatRuntimeEnvironment) => {
  return (await hre.upgrades.admin.getInstance()).connect(
    hre.ethers.provider,
  ) as ProxyAdmin;
};

function parseRevertReason(data: string) {
  try {
    // 0x08c379a0 = Error(string)
    if (data.startsWith('0x08c379a0')) {
      const reason = ethers.utils.defaultAbiCoder.decode(
        ['string'],
        '0x' + data.slice(10), // strip function selector
      );
      return reason[0];
    }

    // 0x4e487b71 = Panic(uint256)
    if (data.startsWith('0x4e487b71')) {
      const code = ethers.utils.defaultAbiCoder.decode(
        ['uint256'],
        '0x' + data.slice(10),
      );
      return `Panic code: ${code[0].toString()}`;
    }

    return null;
  } catch (err) {
    return `Failed to decode: ${err}`;
  }
}
