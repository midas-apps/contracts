import { HardhatRuntimeEnvironment } from 'hardhat/types';

import { getCurrentAddresses } from '../../../config/constants/addresses';
import { MidasAccessControl__factory } from '../../../typechain-types';
import { roleHashOf } from '../common/roles';
import { DeployFunction, NO_DELAY, NULL_DELAY } from '../common/types';
import {
  FieldChange,
  logSkipped,
  sendAndWaitForCustomTxSign,
} from '../common/utils';
import { networkDeploymentConfigs } from '../configs/network-configs';

const isCallException = (e: unknown) =>
  (e as { code?: string })?.code === 'CALL_EXCEPTION';

const formatDelay = (delay: number) =>
  delay === NO_DELAY ? 'NO_DELAY' : delay === NULL_DELAY ? 'NULL_DELAY' : delay;

/**
 * Sets the own timelock delays of the roles from `accessControl.roleDelays`
 * of the network config in one `setRoleDelayMult`. Delays that already match
 * are skipped. Timelocked by the current `DEFAULT_ADMIN_ROLE` delay
 */
const func: DeployFunction = async (hre: HardhatRuntimeEnvironment) => {
  const acAddress = getCurrentAddresses(hre)?.accessControl;

  if (!acAddress) {
    throw new Error('Access control address is not set');
  }

  const roleDelays =
    networkDeploymentConfigs[hre.network.config.chainId!]?.accessControl
      ?.roleDelays;

  if (!roleDelays || !Object.keys(roleDelays).length) {
    console.log('No role delays in the network config');
    return;
  }

  const ac = MidasAccessControl__factory.connect(
    acAddress,
    hre.ethers.provider,
  );

  const params: { role: string; delay: number }[] = [];
  const changes: FieldChange[] = [];

  for (const [roleName, target] of Object.entries(roleDelays)) {
    const role = roleHashOf(roleName);

    // the v1 access control has no role delays
    const res = await ac.getRoleTimelockDelay(role, NULL_DELAY).catch((e) => {
      if (!isCallException(e)) throw e;
      return undefined;
    });

    if (!res) {
      logSkipped('access control is not upgraded to v2: no role delays');
      return;
    }

    const [actual, isDefault] = res;
    const current = isDefault ? NULL_DELAY : actual === 0 ? NO_DELAY : actual;

    if (current === target) {
      console.log(`${roleName} delay is already ${formatDelay(target)} — skip`);
      continue;
    }

    console.log(
      `Setting ${roleName} delay: ${formatDelay(current)} -> ${formatDelay(
        target,
      )}`,
    );
    params.push({ role, delay: target });
    changes.push({
      field: `ac.roleDelay[${roleName}]`,
      current: formatDelay(current),
      target: formatDelay(target),
    });
  }

  if (!params.length) return;

  const txRes = await sendAndWaitForCustomTxSign(
    hre,
    await ac.populateTransaction.setRoleDelayMult(params),
    {
      action: 'update-ac',
      comment: `set ${params.length} role delays`,
      changes,
    },
  );

  console.log('Role delays tx initiated', txRes);
};

export default func;
