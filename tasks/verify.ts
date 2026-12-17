import { Etherscan } from '@nomicfoundation/hardhat-verify/etherscan';
import { NetworkRequestError } from '@nomicfoundation/hardhat-verify/internal/errors';
import { LibraryToAddress } from '@nomicfoundation/hardhat-verify/internal/solc/artifacts';
import { ContractStatus } from '@nomicfoundation/hardhat-verify/internal/sourcify.types';
import {
  resolveConstructorArguments,
  resolveLibraries,
} from '@nomicfoundation/hardhat-verify/internal/utilities';
import { Sourcify } from '@nomicfoundation/hardhat-verify/sourcify';
import { subtask, task } from 'hardhat/config';
import { HardhatPluginError } from 'hardhat/plugins';
import { HardhatRuntimeEnvironment } from 'hardhat/types';

import { chainIds, ENV, Network, verifyConfig } from '../config';
import { copyVerification } from '../helpers/copy-verification';
import {
  delay,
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

const sourcifyRequest = async (url: string, body?: unknown) => {
  const res = await fetch(
    url,
    body
      ? {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify(body),
        }
      : undefined,
  ).catch((e) => {
    throw new NetworkRequestError(e);
  });
  if (res.status === 429 || res.status >= 500) {
    throw new NetworkRequestError(new Error(`${url}: HTTP ${res.status}`));
  }
  return { status: res.status, json: await res.json() };
};

Sourcify.prototype.isVerified = async function (address) {
  const { json } = await sourcifyRequest(
    `${this.apiUrl}/v2/contract/${this.chainId}/${address}`,
  );
  if (json.match === 'exact_match') return ContractStatus.PERFECT;
  if (json.match === 'match') return ContractStatus.PARTIAL;
  return false;
};

subtask('verify:sourcify-attempt-verification').setAction(
  async (
    { address, contractInformation, verificationInterface: sourcify },
    hre,
  ) => {
    const { sourceName, contractName } = contractInformation;
    const stdJsonInput = await hre.run('verify:etherscan-get-minimal-input', {
      sourceName,
    });
    stdJsonInput.settings.libraries = contractInformation.libraries;

    const api = `${sourcify.apiUrl}/v2/verify`;
    const { json: submitted } = await sourcifyRequest(
      `${api}/${sourcify.chainId}/${address}`,
      {
        stdJsonInput,
        compilerVersion: contractInformation.solcLongVersion,
        contractIdentifier: `${sourceName}:${contractName}`,
      },
    );
    if (!submitted.verificationId) {
      return { success: false, message: JSON.stringify(submitted) };
    }

    for (let i = 0; i < 100; i++) {
      await delay(3_000);
      const { json: job } = await sourcifyRequest(
        `${api}/${submitted.verificationId}`,
      );
      if (!job.isJobCompleted) continue;
      if (!job.contract?.match) {
        return {
          success: false,
          message: job.error?.message ?? JSON.stringify(job),
        };
      }
      console.log(
        `Successfully verified contract ${contractName} on Sourcify (${job.contract.match}).\n`,
      );
      return {
        success: true,
        message: 'Contract successfully verified on Sourcify',
      };
    }
    throw new NetworkRequestError(
      new Error(`Sourcify job ${submitted.verificationId} is still running`),
    );
  },
);

const isOklink = (etherscan: Etherscan) => {
  const host = new URL(etherscan.apiUrl).hostname;
  return host === 'oklink.com' || host.endsWith('.oklink.com');
};

const isVerifiedOnOklink = async (etherscan: Etherscan, address: string) => {
  const chain = etherscan.apiUrl.split('/').pop();
  const url = `https://www.oklink.com/api/v5/explorer/contract/verify-contract-info?chainShortName=${chain}&contractAddress=${address}`;
  const res = await fetch(url).catch((e) => {
    throw new NetworkRequestError(e);
  });
  if (!res.ok) {
    throw new NetworkRequestError(new Error(`${url}: HTTP ${res.status}`));
  }
  const json = await res.json();
  return json.data?.length > 0;
};

const oklinkStatus = (verified: boolean) =>
  ({
    status: verified ? 1 : 0,
    message: verified ? 'Pass - Verified' : 'Fail - Unable to verify',
    isPending: () => false,
    isFailure: () => !verified,
    isSuccess: () => verified,
    isBytecodeMissingInNetworkError: () => false,
    isAlreadyVerified: () => false,
    isOk: () => verified,
  } as Awaited<ReturnType<Etherscan['getVerificationStatus']>>);

const { isVerified, verify, getVerificationStatus } = Etherscan.prototype;

Etherscan.prototype.isVerified = async function (address) {
  return isOklink(this)
    ? isVerifiedOnOklink(this, address)
    : isVerified.call(this, address);
};

Etherscan.prototype.verify = async function (address, ...rest) {
  const response = await verify.call(this, address, ...rest);
  return isOklink(this)
    ? ({ ...response, message: address } as typeof response)
    : response;
};

Etherscan.prototype.getVerificationStatus = async function (guid) {
  if (!isOklink(this)) return getVerificationStatus.call(this, guid);
  for (let i = 0; i < 24; i++) {
    await delay(5_000);
    if (await isVerifiedOnOklink(this, guid).catch(() => false)) {
      return oklinkStatus(true);
    }
  }
  return oklinkStatus(false);
};

const VERIFY_ATTEMPTS = 5;
const VERIFY_RETRY_DELAY_MS = 5_000;

const INCONCLUSIVE_ERRORS = [
  'NetworkRequestError',
  'ContractStatusPollingResponseNotOkError',
  'ContractStatusPollingInvalidStatusCodeError',
  'ContractVerificationInvalidStatusCodeError',
  'ContractVerificationMissingBytecodeError',
];

const isInconclusive = (e: Error) =>
  INCONCLUSIVE_ERRORS.includes(e.name) || /rate limit/i.test(e.message);

const verifyUntilVerdict = async (
  run: () => Promise<unknown>,
  explorer: string,
) => {
  for (let attempt = 1; ; attempt++) {
    try {
      await run();
      return;
    } catch (e) {
      if (!(e instanceof Error)) throw e;
      if (e.name === 'ContractAlreadyVerifiedError') return;
      if (!isInconclusive(e) || attempt === VERIFY_ATTEMPTS) throw e;
      const wait = VERIFY_RETRY_DELAY_MS * (1 + Math.random());
      console.warn(
        `${explorer}: ${e.message}\n` +
          `No verdict yet, checking again in ${Math.round(
            wait / 1000,
          )}s (attempt ${attempt + 1}/${VERIFY_ATTEMPTS})...\n`,
      );
      await delay(wait);
    }
  }
};

const stripMetadata = (hex: string) =>
  hex.slice(0, hex.length - (parseInt(hex.slice(-4), 16) + 2) * 2);

const matchesIgnoringImmutables = (reference: string, deployed: string) => {
  if (!reference.length || reference.length !== deployed.length) return false;
  for (let i = 0; i < reference.length; i++) {
    if (reference[i] !== deployed[i] && reference[i] !== '0') return false;
  }
  return true;
};

const resolveContractFqn = async (
  hre: HardhatRuntimeEnvironment,
  address: string,
) => {
  const code = await hre.ethers.provider.getCode(address);
  if (code === '0x') return undefined;

  const deployed = code.slice(2);
  const candidates: { fqn: string; bytecode: string }[] = [];
  for (const fqn of await hre.artifacts.getAllFullyQualifiedNames()) {
    const bytecode = (
      await hre.artifacts.readArtifact(fqn)
    ).deployedBytecode.slice(2);
    if (
      matchesIgnoringImmutables(
        stripMetadata(bytecode),
        stripMetadata(deployed),
      )
    ) {
      candidates.push({ fqn, bytecode });
    }
  }

  const exact = candidates.filter(({ bytecode }) =>
    matchesIgnoringImmutables(bytecode, deployed),
  );
  const matches = (exact.length ? exact : candidates).map(({ fqn }) => fqn);

  if (matches.length !== 1) {
    throw new Error(
      matches.length
        ? `Bytecode at ${address} matches several contracts, pass one as --contract:\n${matches.join(
            '\n',
          )}`
        : `No compiled contract matches the bytecode at ${address} on ${hre.network.name}. ` +
          `Compile the commit it was deployed from.`,
    );
  }

  return matches[0];
};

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

    const contract =
      args.contract ??
      (args.address ? await resolveContractFqn(hre, args.address) : undefined);
    const results: string[] = [];
    let failed = false;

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

      try {
        await verifyUntilVerdict(
          () => withVerifyDispatcher(() => runSuper({ ...args, contract })),
          config.browserUrl,
        );
        results.push(`${config.browserUrl}: verified`);
      } catch (e) {
        failed = true;
        results.push(
          `${config.browserUrl}: FAILED\n${
            e instanceof Error ? e.message : String(e)
          }`,
        );
      }
    }

    const summary = `Verification of ${args.address}:\n${results.join('\n')}`;
    if (failed) {
      throw new HardhatPluginError('verify', summary);
    }

    console.log(summary);
  },
);
