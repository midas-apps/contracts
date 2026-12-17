import { HardhatRuntimeEnvironment } from 'hardhat/types';

import { updateSafes } from './set_Safes';

import { chainIds, chainIdToNetwork, Network } from '../../../config';
import { getHreByNetworkName } from '../../../helpers/hardhat';
import { DeployFunction } from '../common/types';
import { networkDeploymentConfigs } from '../configs/network-configs';

const localNetworks: Network[] = ['hardhat', 'localhost'];

const errorMessage = (error: unknown) =>
  (error instanceof Error ? error.message : String(error)).split('\n')[0];

/**
 * Applies `safes.configs` of every network of `networkDeploymentConfigs`
 * (see `set_Safes.ts`). A failed network does not stop the run. Prints the
 * networks that got txs and the ones that did not, with the reason
 */
const func: DeployFunction = async (hre: HardhatRuntimeEnvironment) => {
  const migrated: string[] = [];
  const notMigrated: string[] = [];
  let failed = 0;

  for (const [chainId, config] of Object.entries(networkDeploymentConfigs)) {
    const network = chainIdToNetwork[Number(chainId)];

    if (!network) {
      notMigrated.push(`chain ${chainId}: unknown network`);
      continue;
    }

    if (!config.safes?.configs?.length) {
      notMigrated.push(`${network}: no safe config`);
      continue;
    }

    console.log(`\n=== ${network} ===`);

    try {
      const networkHre =
        hre.network.name === network ? hre : await getHreByNetworkName(network);

      const { sent, scheduled } = await updateSafes(networkHre);

      const waiting = `${scheduled} DEFAULT_ADMIN_ROLE revoke(s) wait in the timelock`;

      if (sent) {
        migrated.push(
          `${network}: ${sent} tx(s) ${hre.calldata ? 'printed' : 'sent'}${
            scheduled ? `, ${waiting}` : ''
          }`,
        );
      } else if (scheduled) {
        notMigrated.push(`${network}: nothing to send, ${waiting}`);
      } else {
        notMigrated.push(`${network}: already migrated`);
      }
    } catch (error) {
      console.error(error);
      failed++;
      // txs sent before the failure are in the log above
      notMigrated.push(`${network}: failed, ${errorMessage(error)}`);
    }
  }

  for (const network of Object.keys(chainIds) as Network[]) {
    if (localNetworks.includes(network)) continue;
    if (networkDeploymentConfigs[chainIds[network]]) continue;

    notMigrated.push(`${network}: no network config`);
  }

  const printList = (title: string, items: string[]) =>
    console.log(
      [`\n${title} (${items.length}):`, ...items.map((v) => `  ${v}`)].join(
        '\n',
      ),
    );

  printList('Migrated', migrated);
  printList('Not migrated', notMigrated);

  if (failed) process.exitCode = 1;
};

export default func;
