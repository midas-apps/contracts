import { HardhatRuntimeEnvironment } from 'hardhat/types';

import { chainIds, chainIdToNetwork, Network } from '../../../config';
import { getCurrentAddresses } from '../../../config/constants/addresses';
import { getHreByNetworkName } from '../../../helpers/hardhat';
import { grantTimelockCancellerRole } from '../common/roles';
import { DeployFunction } from '../common/types';
import { networkDeploymentConfigs } from '../configs/network-configs';

const localNetworks: Network[] = ['hardhat', 'localhost'];

const errorMessage = (error: unknown) =>
  (error instanceof Error ? error.message : String(error)).split('\n')[0];

/**
 * Grants the timelock canceller role to the guardian Safe on every network
 * of `networkDeploymentConfigs` (see `grantTimelockCancellerRole`). A failed
 * network does not stop the run. Prints the networks that got a tx and the
 * ones that did not, with the reason
 */
const func: DeployFunction = async (hre: HardhatRuntimeEnvironment) => {
  const sent: string[] = [];
  const notSent: string[] = [];
  let failed = 0;

  for (const [chainId, config] of Object.entries(networkDeploymentConfigs)) {
    const network = chainIdToNetwork[Number(chainId)];

    if (!network) {
      notSent.push(`chain ${chainId}: unknown network`);
      continue;
    }

    if (!config.safes?.guardianSafe) {
      notSent.push(`${network}: no guardian Safe config`);
      continue;
    }

    console.log(`\n=== ${network} ===`);

    try {
      const networkHre =
        hre.network.name === network ? hre : await getHreByNetworkName(network);

      if (!getCurrentAddresses(networkHre)?.timelock) {
        notSent.push(`${network}: no timelock address`);
        continue;
      }

      const status = await grantTimelockCancellerRole(networkHre);
      const tx = hre.calldata ? 'printed' : 'sent';

      if (status === 'proposed') {
        sent.push(`${network}: grant proposal ${tx}`);
      } else if (status === 'executed') {
        sent.push(`${network}: grant execution ${tx}`);
      } else if (status === 'pending') {
        notSent.push(`${network}: grant waits in the timelock`);
      } else {
        notSent.push(`${network}: already granted`);
      }
    } catch (error) {
      console.error(error);
      failed++;
      notSent.push(`${network}: failed, ${errorMessage(error)}`);
    }
  }

  for (const network of Object.keys(chainIds) as Network[]) {
    if (localNetworks.includes(network)) continue;
    if (networkDeploymentConfigs[chainIds[network]]) continue;

    notSent.push(`${network}: no network config`);
  }

  const printList = (title: string, items: string[]) =>
    console.log(
      [`\n${title} (${items.length}):`, ...items.map((v) => `  ${v}`)].join(
        '\n',
      ),
    );

  printList('Sent', sent);
  printList('Not sent', notSent);

  if (failed) process.exitCode = 1;
};

export default func;
