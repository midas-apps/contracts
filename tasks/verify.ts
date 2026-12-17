import { LibraryToAddress } from '@nomicfoundation/hardhat-verify/internal/solc/artifacts';
import {
  resolveConstructorArguments,
  resolveLibraries,
} from '@nomicfoundation/hardhat-verify/internal/utilities';
import { task } from 'hardhat/config';

import { chainIds, ENV, Network, verifyConfig } from '../config';
import { copyVerification } from '../helpers/copy-verification';
import {
  etherscanVerify,
  etherscanVerifyImplementation,
  withVerifyDispatcher,
} from '../helpers/utils';
import { getTransparentProxyConstructorArgs } from '../helpers/verify-proxy';

task('verifyProxy')
  .addPositionalParam('proxyAddress')
  .setAction(async ({ proxyAddress }, hre) => {
    await etherscanVerifyImplementation(hre, proxyAddress);
  });

/**
 * Verifies any OpenZeppelin TransparentUpgradeableProxy on an explorer.
 *
 * Recovers the original `(impl, admin, initData)` constructor args from the
 * proxy creation tx recorded in `.openzeppelin/<network>.json`, so it works
 * for every contract type (token, custom aggregators, data feeds, deposit /
 * redemption vault variants, …)
 */
task(
  'verify-transparent-proxy',
  'Verify OZ TransparentUpgradeableProxy (constructor args decoded from creation tx)',
)
  .addPositionalParam('proxy', 'Proxy contract address')
  .setAction(async ({ proxy }, hre) => {
    const { implementation, admin, initData } =
      await getTransparentProxyConstructorArgs(hre, proxy);

    console.log(
      `Recovered constructor args for ${proxy}:\n` +
        `  implementation: ${implementation}\n` +
        `  admin:          ${admin}\n` +
        `  initData:       ${initData}`,
    );

    await hre.run('verify:verify', {
      address: proxy,
      contract:
        '@openzeppelin/contracts/proxy/transparent/TransparentUpgradeableProxy.sol:TransparentUpgradeableProxy',
      constructorArguments: [implementation, admin, initData],
      libraries: {} as LibraryToAddress,
    });
  });

/**
 * Syncs verification (source, compiler settings, constructor args) between
 * all explorers in `verifyConfig`: takes it from the first explorer where the
 * contract is verified and submits it to the rest, e.g. arc.etherscan.io <->
 * explorer.arc.io. Defaults to all OZ manifest + config addresses
 */
task(
  'copy-verification',
  'Copy verified sources between the explorers configured for the network',
)
  .addOptionalParam(
    'addresses',
    'Comma separated addresses (default: OZ manifest + config addresses)',
  )
  .addFlag('force', 'Resubmit even if already verified on the target')
  .addFlag('dryRun', 'Only print what would be submitted')
  .setAction(async ({ addresses, force, dryRun }, hre) => {
    await copyVerification(hre, {
      addresses: addresses
        ?.split(',')
        .map((a: string) => a.trim())
        .filter(Boolean),
      force,
      dryRun,
    });
  });

task('verifyRegular')
  .addPositionalParam('address')
  .setAction(async ({ address }, hre) => {
    await etherscanVerify(hre, address);
  });

// override hardhat verify task
task('verify').setAction(
  async (
    args: {
      address?: string;
      constructorArgsParams: string[];
      constructorArgs?: string;
      libraries?: string;
      contract?: string;
      force: boolean;
      listNetworks: boolean;
    },
    hre,
  ) => {
    if (args.listNetworks) {
      await hre.run('verify:print-supported-networks');
      return;
    }

    const constructorArguments = await resolveConstructorArguments(
      args.constructorArgsParams,
      args.constructorArgs,
    );
    const libraries = await resolveLibraries(args.libraries);

    await hre.run('verify:verify', {
      address: args.address,
      constructorArguments,
      libraries,
      contract: args.contract,
      force: args.force,
    });
  },
);

// override hardhat verify:verify task
task('verify:verify').setAction(
  async (
    args: {
      address?: string;
      constructorArguments: string[];
      libraries: LibraryToAddress;
      contract?: string;
      force?: boolean;
    },
    hre,
    runSuper,
  ) => {
    const network = hre.network.name as Network;
    const configsRaw = verifyConfig[network];
    if (!configsRaw) {
      throw new Error(`No verify config found for network ${network}`);
    }

    const configs = Array.isArray(configsRaw) ? configsRaw : [configsRaw];

    if (!configs.length) {
      console.warn('No verify config found for network, skipping verification');
      return;
    }

    console.log(
      `Contract ${args.address} will be verified on ${configs
        .map((config) => config.browserUrl)
        .join(', ')}\n`,
    );

    for (const config of configs) {
      // reset verify configs
      hre.config.etherscan = {
        apiKey: 'no-key',
        enabled: false,
        customChains: [],
      };
      hre.config.sourcify = {
        enabled: false,
        apiUrl: undefined,
        browserUrl: undefined,
      };

      if (config.type === 'etherscan') {
        const apiKey = config.overrideApiKey ?? ENV.ETHERSCAN_API_KEY;

        if (!apiKey) {
          throw new Error('API key is required for etherscan verification');
        }

        hre.config.etherscan = {
          apiKey,
          enabled: true,
          customChains: [
            {
              chainId: chainIds[network],
              network,
              urls: {
                apiURL: 'https://api.etherscan.io/v2/api',
                browserURL: config.browserUrl,
              },
            },
          ],
        };
      } else if (config.type === 'custom') {
        const apiKey = config.apiKey;

        hre.config.etherscan = {
          apiKey: apiKey ? { [network]: apiKey } : { [network]: 'no-key' },
          enabled: true,
          customChains: [
            {
              chainId: chainIds[network],
              network,
              urls: {
                apiURL: config.apiUrl,
                browserURL: config.browserUrl,
              },
            },
          ],
        };
      } else if (config.type === 'sourcify') {
        hre.config.sourcify = {
          enabled: true,
          apiUrl:
            config.overrideApiUrl ??
            ENV.SOURCIFY_API_URL ??
            'https://sourcify.dev/server',
          browserUrl: config.browserUrl,
        };
      } else {
        throw new Error(`Unknown verify config type`);
      }

      await withVerifyDispatcher(() => runSuper(args));
    }

    console.log('Verification completed');
  },
);
