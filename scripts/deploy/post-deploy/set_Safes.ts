import { BigNumber, constants, utils } from 'ethers';
import { HardhatRuntimeEnvironment } from 'hardhat/types';

import { getCurrentAddresses } from '../../../config/constants/addresses';
import { DeployFunction, NetworkDeploymentConfig } from '../common/types';
import { sendAndWaitForCustomTxSign } from '../common/utils';
import { networkDeploymentConfigs } from '../configs/network-configs';

type SafeConfig = NonNullable<
  NonNullable<NetworkDeploymentConfig[number]['safes']>['configs']
>[number];

/**
 * Applies the network config `safes.configs` via the custom signer with the Safe as
 * the caller: owner swaps and threshold change in one Safe tx (several are
 * batched via MultiSendCallOnly, operation = delegatecall), DEFAULT_ADMIN_ROLE
 * revokes in separate Safe txs, via the timelock if timelocked.
 * Changes already applied or scheduled are skipped
 */
const SENTINEL_OWNERS = '0x0000000000000000000000000000000000000001';

/** canonical MultiSendCallOnly deployments, the first one with code is used */
const multiSendCallOnlyCandidates = [
  { version: '1.4.1', address: '0x9641d764fc13c8B624c04430C7356C1C7C8102e2' },
  { version: '1.3.0', address: '0x40A2aCCbd92BCA938b02010E17A5b8929b49130D' },
  {
    version: '1.3.0 eip155',
    address: '0xA1dabEF33b3B82c7814B6D82A79e50F4AC44102B',
  },
];

const safeInterface = new utils.Interface([
  'function VERSION() view returns (string)',
  'function getOwners() view returns (address[])',
  'function getThreshold() view returns (uint256)',
  'function swapOwner(address prevOwner, address oldOwner, address newOwner)',
  'function changeThreshold(uint256 _threshold)',
]);

const multiSendInterface = new utils.Interface([
  'function multiSend(bytes transactions)',
]);

type Call = { to: string; data: string; description: string };

/** txs sent for the config and DEFAULT_ADMIN_ROLE revokes waiting in the timelock */
export type SafesUpdateResult = { sent: number; scheduled: number };

const sameAddress = (a: string, b: string) =>
  a.toLowerCase() === b.toLowerCase();

/** MultiSend packed encoding of calls (operation = call) */
const encodeMultiSend = (calls: Call[]) =>
  multiSendInterface.encodeFunctionData('multiSend', [
    utils.hexConcat(
      calls.map(({ to, data }) =>
        utils.solidityPack(
          ['uint8', 'address', 'uint256', 'uint256', 'bytes'],
          [0, to, 0, utils.hexDataLength(data), data],
        ),
      ),
    ),
  ]);

/** Safe tx: a single call as is, several calls via MultiSendCallOnly */
const buildSafeTx = async (hre: HardhatRuntimeEnvironment, calls: Call[]) => {
  if (calls.length === 1) {
    return { to: calls[0].to, data: calls[0].data, delegateCall: false };
  }

  for (const { address } of multiSendCallOnlyCandidates) {
    if ((await hre.ethers.provider.getCode(address)) === '0x') continue;

    return { to: address, data: encodeMultiSend(calls), delegateCall: true };
  }

  throw new Error('No MultiSendCallOnly deployment found');
};

/** Safe calls of the config that are not applied on-chain yet */
const getPendingCalls = (
  config: SafeConfig,
  owners: string[],
  threshold: BigNumber,
) => {
  const calls: Call[] = [];
  const swaps = config.swapOwners ?? [];

  // chained swaps (A -> B, B -> C) cannot be told apart from applied ones
  const addresses = swaps.flatMap((v) => [v.old, v.new]);
  if (
    new Set(addresses.map((v) => v.toLowerCase())).size !== addresses.length
  ) {
    throw new Error(`swapOwners of ${config.safe} repeat an address`);
  }

  // owners after the swaps queued so far, a swap keeps the owner position
  const current = [...owners];
  const isOwner = (address: string) =>
    current.some((v) => sameAddress(v, address));

  for (const { old: oldOwner, new: newOwner } of swaps) {
    if (!isOwner(oldOwner) && isOwner(newOwner)) {
      console.log(`  swapOwner ${oldOwner} -> ${newOwner}: already applied`);
      continue;
    }
    if (!isOwner(oldOwner)) {
      throw new Error(`${oldOwner} is not an owner of ${config.safe}`);
    }
    if (isOwner(newOwner)) {
      throw new Error(`${newOwner} is already an owner of ${config.safe}`);
    }

    // owners are a linked list starting at the sentinel
    const index = current.findIndex((v) => sameAddress(v, oldOwner));
    const prevOwner = index === 0 ? SENTINEL_OWNERS : current[index - 1];
    current[index] = newOwner;

    calls.push({
      to: config.safe,
      data: safeInterface.encodeFunctionData('swapOwner', [
        prevOwner,
        oldOwner,
        newOwner,
      ]),
      description: `swapOwner(${prevOwner}, ${oldOwner}, ${newOwner})`,
    });
  }

  if (config.threshold !== undefined) {
    // swapOwner keeps the owner count
    if (config.threshold < 1 || config.threshold > owners.length) {
      throw new Error(
        `Threshold ${config.threshold} is out of 1..${owners.length} for ${config.safe}`,
      );
    }

    if (threshold.eq(config.threshold)) {
      console.log(`  changeThreshold: already ${config.threshold}`);
    } else {
      calls.push({
        to: config.safe,
        data: safeInterface.encodeFunctionData('changeThreshold', [
          config.threshold,
        ]),
        description: `changeThreshold(${config.threshold})`,
      });
    }
  }

  return calls;
};

/** timelock operation statuses that are scheduled and not finished yet */
const inFlightStatuses = [1, 2, 3, 4, 5];

/**
 * Revokes DEFAULT_ADMIN_ROLE from the accounts, one Safe tx per account,
 * scheduled via the timelock if the role is timelocked. Skips the accounts
 * without the role or with the revoke already scheduled
 */
const revokeDefaultAdmin = async (
  hre: HardhatRuntimeEnvironment,
  config: SafeConfig,
): Promise<SafesUpdateResult> => {
  const result = { sent: 0, scheduled: 0 };
  if (!config.revokeDefaultAdmin?.length) return result;

  const acAddress = getCurrentAddresses(hre)?.accessControl;
  if (!acAddress) throw new Error('Access control address is not set');

  const ac = await hre.ethers.getContractAt('MidasAccessControl', acAddress);
  const timelockManager = await hre.ethers.getContractAt(
    'MidasTimelockManager',
    await ac.timelockManager(),
  );
  const role = constants.HashZero;

  for (const account of config.revokeDefaultAdmin) {
    if (sameAddress(account, config.safe)) {
      throw new Error(`${config.safe} cannot revoke DEFAULT_ADMIN_ROLE itself`);
    }

    if (!(await ac.hasRole(role, account))) {
      console.log(`  revoke DEFAULT_ADMIN_ROLE ${account}: already revoked`);
      continue;
    }

    const data = ac.interface.encodeFunctionData('revokeRole', [role, account]);

    const operationId = await timelockManager.getOperationId(ac.address, data);
    const status = await timelockManager.getOperationStatus(operationId);
    if (inFlightStatuses.includes(status)) {
      console.log(
        `  revoke DEFAULT_ADMIN_ROLE ${account}: already scheduled (${operationId}, status ${status})`,
      );
      result.scheduled++;
      continue;
    }

    await sendAndWaitForCustomTxSign(
      hre,
      { to: ac.address, data },
      {
        action: 'update-ac',
        comment: `Revoke DEFAULT_ADMIN_ROLE from ${account}`,
      },
      config.safe,
    );
    result.sent++;
  }

  return result;
};

/** Owner swaps and threshold change in one Safe tx, returns the txs sent */
const updateOwners = async (
  hre: HardhatRuntimeEnvironment,
  config: SafeConfig,
  owners: string[],
  threshold: BigNumber,
) => {
  const calls = getPendingCalls(config, owners, threshold);
  if (!calls.length) return 0;

  console.log('  owner changes:');
  calls.forEach((v, i) => console.log(`    ${i + 1}. ${v.description}`));

  const { to, data, delegateCall } = await buildSafeTx(hre, calls);

  await sendAndWaitForCustomTxSign(
    hre,
    { to, data },
    {
      action: 'update-ac',
      comment: `Update Safe owners: ${calls
        .map((v) => v.description)
        .join('; ')}`,
      safeDelegateCall: delegateCall,
    },
    config.safe,
  );

  return 1;
};

const updateSafe = async (
  hre: HardhatRuntimeEnvironment,
  config: SafeConfig,
): Promise<SafesUpdateResult> => {
  const safe = new hre.ethers.Contract(
    config.safe,
    safeInterface,
    hre.ethers.provider,
  );

  const [version, owners, threshold]: [string, string[], BigNumber] =
    await Promise.all([safe.VERSION(), safe.getOwners(), safe.getThreshold()]);

  console.log(`\nSafe ${config.safe} v${version}`);
  console.log(`  threshold: ${threshold}/${owners.length}`);
  console.log(`  owners:\n    ${owners.join('\n    ')}`);

  // before the owner changes: a raised threshold stops a 1-of-N Safe from
  // being executed by the action wallet directly
  const result = await revokeDefaultAdmin(hre, config);
  result.sent += await updateOwners(hre, config, owners, threshold);

  return result;
};

/** Applies `safes.configs` of the network of `hre` */
export const updateSafes = async (
  hre: HardhatRuntimeEnvironment,
): Promise<SafesUpdateResult> => {
  const chainId = hre.network.config.chainId!;
  const safes = networkDeploymentConfigs[chainId]?.safes?.configs;

  if (!safes?.length) {
    throw new Error(`No safes configured for chain ${chainId}`);
  }

  const result = { sent: 0, scheduled: 0 };

  for (const config of safes) {
    const { sent, scheduled } = await updateSafe(hre, config);
    result.sent += sent;
    result.scheduled += scheduled;
  }

  return result;
};

const func: DeployFunction = async (hre: HardhatRuntimeEnvironment) => {
  await updateSafes(hre);
};

export default func;
