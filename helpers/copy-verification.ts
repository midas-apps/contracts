import { HardhatRuntimeEnvironment } from 'hardhat/types';

import { existsSync, readFileSync } from 'fs';
import { join } from 'path';

import { getOpenZeppelinManifestFileName } from './verify-proxy';

import { chainIds, ENV, Network, VerifyConfig, verifyConfig } from '../config';
import { midasAddressesPerNetwork } from '../config/constants/addresses';

const ETHERSCAN_V2_API_URL = 'https://api.etherscan.io/v2/api';
const ADDRESS_REGEX = /^0x[0-9a-fA-F]{40}$/;

type EtherscanSourceRow = {
  SourceCode?: string;
  ContractName?: string;
  ContractFileName?: string;
  FileName?: string;
  AdditionalSources?: { Filename?: string; SourceCode?: string }[];
  CompilerVersion?: string;
  OptimizationUsed?: string;
  Runs?: string;
  ConstructorArguments?: string;
  EVMVersion?: string;
  Library?: string;
};

type BlockscoutContract = {
  name?: string;
  language?: string;
  file_path?: string;
  source_code?: string;
  additional_sources?: { file_path: string; source_code: string }[];
  compiler_version?: string;
  compiler_settings?: Record<string, unknown>;
  constructor_args?: string | null;
  optimization_enabled?: boolean;
  optimization_runs?: number | null;
  evm_version?: string | null;
  external_libraries?: { name: string; address_hash: string }[];
};

type SourcifyContract = {
  stdJsonInput?: StandardJsonInput;
  compilation?: { fullyQualifiedName?: string; compilerVersion?: string };
  creationBytecode?: {
    transformationValues?: { constructorArguments?: string };
  };
};

type StandardJsonInput = {
  language: string;
  sources: Record<string, { content: string }>;
  settings: Record<string, unknown>;
};

type VerificationPayload = {
  input: StandardJsonInput;
  /** fully qualified, `path:Name` */
  contractName: string;
  /** `v0.8.x+commit.y` */
  compilerVersion: string;
  /** hex without 0x */
  constructorArgs: string;
};

type SubmitOutcome = 'verified' | 'already';

type Explorer = {
  label: string;
  /** returns undefined when the contract is not verified on the explorer */
  lookup: (
    address: string,
  ) => Promise<{ load: () => Promise<VerificationPayload> } | undefined>;
  submit: (
    address: string,
    payload: VerificationPayload,
  ) => Promise<SubmitOutcome>;
};

type ApiResponse = { status?: string; message?: string; result?: unknown };

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

const withQuery = (apiUrl: string, params: Record<string, string>) => {
  const url = new URL(apiUrl);
  for (const [k, v] of Object.entries(params)) url.searchParams.set(k, v);
  return url.toString();
};

const describeHttpError = (res: Response, url: string) => {
  const hint =
    res.status === 402 || res.status === 401
      ? ' (missing or invalid API key)'
      : res.status === 403
      ? ' (blocked, likely Cloudflare; use an API host instead of the explorer UI host)'
      : '';
  return `HTTP ${res.status} for ${url.split('?')[0]}${hint}`;
};

/** throttled fetch, explorer free tiers allow ~5 req/s */
const request = async (url: string, init?: RequestInit) => {
  await sleep(250);
  return fetch(url, {
    ...init,
    headers: { Accept: 'application/json', ...init?.headers },
  });
};

const getJson = async <T = ApiResponse>(url: string): Promise<T> => {
  const res = await request(url);
  if (!res.ok) throw new Error(describeHttpError(res, url));
  return (await res.json()) as T;
};

const normalizeCompilerVersion = (version: string) => {
  if (/vyper/i.test(version)) {
    throw new Error(`vyper contracts are not supported (${version})`);
  }
  return version.startsWith('v') ? version : `v${version}`;
};

const strip0x = (hex?: string | null) => (hex ?? '').replace(/^0x/, '');

const findContractFile = (
  sources: Record<string, { content: string }>,
  name: string,
  kind = 'contract|library',
) => {
  const declaration = new RegExp(
    `^\\s*(abstract\\s+)?(${kind})\\s+${name}\\b`,
    'm',
  );
  const matches = Object.keys(sources).filter((path) =>
    declaration.test(sources[path].content),
  );

  if (matches.length === 1) return matches[0];

  const byFileName = matches.filter(
    (path) => path.split('/').pop() === `${name}.sol`,
  );
  if (byFileName.length === 1) return byFileName[0];

  throw new Error(
    `cannot resolve source file for ${name}: ${
      matches.length ? matches.join(', ') : 'no declaration found'
    }`,
  );
};

const basicSettings = (
  optimizer: boolean,
  runs: number | undefined,
  evmVersion: string | null | undefined,
) => ({
  optimizer: { enabled: optimizer, runs: runs || 200 },
  ...(evmVersion && !/default/i.test(evmVersion)
    ? { evmVersion: evmVersion.toLowerCase() }
    : {}),
});

/**
 * Rebuilds the compiler input from an Etherscan-style `getsourcecode` row.
 * Standard JSON is wrapped in double braces, multi-file sources are a plain
 * `{ path: { content } }` map and single files are text (Blockscout puts
 * the other files in `AdditionalSources`)
 */
const payloadFromEtherscanRow = (
  row: EtherscanSourceRow,
): VerificationPayload => {
  const raw = row.SourceCode!.trim();
  const name = row.ContractName!;
  const compilerVersion = normalizeCompilerVersion(row.CompilerVersion!);

  const legacySettings = () => {
    if (row.Library?.trim()) {
      throw new Error(
        'non standard-json source with linked libraries is not supported',
      );
    }
    return basicSettings(
      row.OptimizationUsed === '1' || row.OptimizationUsed === 'true',
      Number(row.Runs),
      row.EVMVersion,
    );
  };

  let input: StandardJsonInput;

  if (raw.startsWith('{{')) {
    input = JSON.parse(raw.slice(1, -1));
  } else if (raw.startsWith('{')) {
    const parsed = JSON.parse(raw);
    input =
      parsed.language && parsed.sources
        ? parsed
        : { language: 'Solidity', sources: parsed, settings: legacySettings() };
  } else {
    const sources: StandardJsonInput['sources'] = {
      [row.FileName || `${name}.sol`]: { content: raw },
    };
    for (const extra of row.AdditionalSources ?? []) {
      if (extra.Filename && extra.SourceCode) {
        sources[extra.Filename] = { content: extra.SourceCode };
      }
    }
    input = { language: 'Solidity', sources, settings: legacySettings() };
  }

  const fileHint = row.ContractFileName || row.FileName;
  const file =
    fileHint && input.sources[fileHint]
      ? fileHint
      : findContractFile(input.sources, name);

  return {
    input,
    contractName: `${file}:${name}`,
    compilerVersion,
    constructorArgs: strip0x(row.ConstructorArguments),
  };
};

/**
 * Blockscout's Etherscan-style `getsourcecode` omits the full compiler
 * settings, its v2 API has them
 */
const loadBlockscoutV2 = async (
  apiUrl: string,
  apiKey: string | undefined,
  address: string,
): Promise<VerificationPayload | undefined> => {
  const url = withQuery(
    `${apiUrl.replace(/\/$/, '')}/v2/smart-contracts/${address}`,
    apiKey ? { apikey: apiKey } : {},
  );
  const res = await request(url);
  if (!res.ok) return undefined;

  const contract = (await res
    .json()
    .catch(() => undefined)) as BlockscoutContract;
  if (!contract?.source_code || !contract.name || !contract.compiler_version) {
    return undefined;
  }
  if (contract.language && !/solidity/i.test(contract.language)) {
    throw new Error(`${contract.language} contracts are not supported`);
  }

  const mainPath = contract.file_path || `${contract.name}.sol`;
  const sources: StandardJsonInput['sources'] = {
    [mainPath]: { content: contract.source_code },
  };
  for (const extra of contract.additional_sources ?? []) {
    sources[extra.file_path] = { content: extra.source_code };
  }

  const settings: Record<string, unknown> = contract.compiler_settings ?? {
    ...basicSettings(
      !!contract.optimization_enabled,
      contract.optimization_runs ?? undefined,
      contract.evm_version,
    ),
  };

  const libraries = (settings.libraries ?? {}) as Record<
    string,
    Record<string, string>
  >;
  for (const lib of contract.external_libraries ?? []) {
    const libName = lib.name.split(':').pop()!;
    const alreadyLinked = Object.values(libraries).some((l) => libName in l);
    if (alreadyLinked) continue;
    const file = findContractFile(sources, libName, 'library');
    libraries[file] = { ...libraries[file], [libName]: lib.address_hash };
  }
  if (Object.keys(libraries).length) settings.libraries = libraries;

  return {
    input: { language: 'Solidity', sources, settings },
    contractName: `${mainPath}:${contract.name}`,
    compilerVersion: normalizeCompilerVersion(contract.compiler_version),
    constructorArgs: strip0x(contract.constructor_args),
  };
};

/** Etherscan and Etherscan-compatible (Blockscout, etc.) APIs */
const etherscanLikeExplorer = (
  label: string,
  apiUrl: string,
  query: Record<string, string>,
): Explorer => ({
  label,
  lookup: async (address) => {
    const json = await getJson(
      withQuery(apiUrl, {
        ...query,
        module: 'contract',
        action: 'getsourcecode',
        address,
      }),
    );
    const row = Array.isArray(json.result)
      ? (json.result[0] as EtherscanSourceRow | undefined)
      : undefined;

    if (!row || typeof row !== 'object') {
      // unverified contracts on some explorers come back as status 0
      if (json.status === '0' && /not.?verified/i.test(String(json.result))) {
        return undefined;
      }
      throw new Error(`getsourcecode failed: ${JSON.stringify(json)}`);
    }

    if (!row.SourceCode?.trim()) return undefined;

    return {
      load: async () => {
        if (row.SourceCode!.trim().startsWith('{')) {
          return payloadFromEtherscanRow(row);
        }
        return (
          (await loadBlockscoutV2(apiUrl, query.apikey, address)) ??
          payloadFromEtherscanRow(row)
        );
      },
    };
  },
  submit: async (address, payload) => {
    const postUrl = withQuery(apiUrl, query);
    const res = await request(postUrl, {
      method: 'POST',
      headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
      body: new URLSearchParams({
        ...query,
        module: 'contract',
        action: 'verifysourcecode',
        contractaddress: address,
        sourceCode: JSON.stringify(payload.input),
        codeformat: 'solidity-standard-json-input',
        contractname: payload.contractName,
        compilerversion: payload.compilerVersion,
        // sic, etherscan param name; blockscout reads the correct spelling
        constructorArguements: payload.constructorArgs,
        constructorArguments: payload.constructorArgs,
      }),
    });
    if (!res.ok) throw new Error(describeHttpError(res, postUrl));

    const json = (await res.json()) as ApiResponse;
    const result = String(json.result ?? json.message ?? '');

    if (/already verified/i.test(result)) return 'already';
    if (json.status !== '1') throw new Error(`submit failed: ${result}`);

    const guid = result;
    for (let i = 0; i < 40; i++) {
      await sleep(3000);
      const status = await getJson(
        withQuery(apiUrl, {
          ...query,
          module: 'contract',
          action: 'checkverifystatus',
          guid,
        }),
      );
      const statusResult = String(status.result ?? status.message ?? '');

      if (/pending|queue/i.test(statusResult)) continue;
      if (/already verified/i.test(statusResult)) return 'already';
      if (/^pass/i.test(statusResult) || status.status === '1') {
        return 'verified';
      }

      throw new Error(`verification failed: ${statusResult}`);
    }

    throw new Error(`verification status timeout (guid ${guid})`);
  },
});

/** Sourcify v2 API */
const sourcifyExplorer = (
  label: string,
  serverUrl: string,
  chainId: number,
): Explorer => {
  const server = serverUrl.replace(/\/$/, '');

  return {
    label,
    lookup: async (address) => {
      const url = `${server}/v2/contract/${chainId}/${address}?fields=all`;
      const res = await request(url);
      if (res.status === 404) return undefined;
      if (!res.ok) throw new Error(describeHttpError(res, url));

      const contract = (await res.json()) as SourcifyContract;
      if (!contract.stdJsonInput) return undefined;

      return {
        load: async () => {
          const { compilation, stdJsonInput } = contract;
          if (
            !compilation?.fullyQualifiedName ||
            !compilation.compilerVersion
          ) {
            throw new Error('sourcify response misses compilation info');
          }
          return {
            input: stdJsonInput!,
            contractName: compilation.fullyQualifiedName,
            compilerVersion: normalizeCompilerVersion(
              compilation.compilerVersion,
            ),
            constructorArgs: strip0x(
              contract.creationBytecode?.transformationValues
                ?.constructorArguments,
            ),
          };
        },
      };
    },
    submit: async (address, payload) => {
      const url = `${server}/v2/verify/${chainId}/${address}`;
      const res = await request(url, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          stdJsonInput: payload.input,
          compilerVersion: payload.compilerVersion.replace(/^v/, ''),
          contractIdentifier: payload.contractName,
        }),
      });
      if (res.status === 409) return 'already';
      if (!res.ok) {
        const body = await res.text().catch(() => '');
        throw new Error(`${describeHttpError(res, url)}: ${body}`);
      }

      const { verificationId } = (await res.json()) as {
        verificationId: string;
      };

      for (let i = 0; i < 40; i++) {
        await sleep(3000);
        const job = await getJson<{
          isJobCompleted?: boolean;
          contract?: { match?: string | null };
          error?: { customCode?: string; message?: string };
        }>(`${server}/v2/verify/${verificationId}`);

        if (!job.isJobCompleted) continue;
        if (job.contract?.match) return 'verified';
        if (job.error?.customCode === 'already_verified') return 'already';

        throw new Error(
          `verification failed: ${job.error?.message ?? 'no match'}`,
        );
      }

      throw new Error(`verification status timeout (job ${verificationId})`);
    },
  };
};

const toExplorer = (network: Network, config: VerifyConfig): Explorer => {
  const chainId = chainIds[network];

  switch (config.type) {
    case 'etherscan': {
      const apiKey = config.overrideApiKey ?? ENV.ETHERSCAN_API_KEY;
      if (!apiKey) throw new Error('ETHERSCAN_API_KEY is required');
      return etherscanLikeExplorer(config.browserUrl, ETHERSCAN_V2_API_URL, {
        chainid: chainId.toString(),
        apikey: apiKey,
      });
    }
    case 'custom':
      return etherscanLikeExplorer(
        config.browserUrl,
        config.apiUrl,
        config.apiKey ? { apikey: config.apiKey } : {},
      );
    case 'sourcify':
      return sourcifyExplorer(
        config.browserUrl,
        config.overrideApiUrl ??
          ENV.SOURCIFY_API_URL ??
          'https://sourcify.dev/server',
        chainId,
      );
  }
};

const collectAddresses = (value: unknown, out: Set<string>) => {
  if (typeof value === 'string') {
    if (ADDRESS_REGEX.test(value)) out.add(value);
    return;
  }
  if (value && typeof value === 'object') {
    for (const v of Object.values(value)) collectAddresses(v, out);
  }
};

/**
 * Default address set: everything in the OZ manifest (proxy admin, proxies,
 * current and old implementations) plus `midasAddressesPerNetwork`
 */
const getDefaultAddresses = (hre: HardhatRuntimeEnvironment) => {
  const network = hre.network.name as Network;
  const found = new Set<string>();

  const manifestPath = join(
    process.cwd(),
    '.openzeppelin',
    getOpenZeppelinManifestFileName(hre.network.config.chainId!),
  );

  if (existsSync(manifestPath)) {
    const manifest = JSON.parse(readFileSync(manifestPath, 'utf-8'));
    collectAddresses(manifest.admin?.address, found);
    for (const proxy of manifest.proxies ?? []) {
      collectAddresses(proxy.address, found);
    }
    for (const impl of Object.values<{
      address: string;
      allAddresses?: string[];
    }>(manifest.impls ?? {})) {
      collectAddresses(impl.address, found);
      collectAddresses(impl.allAddresses, found);
    }
  } else {
    console.warn(`OZ manifest not found at ${manifestPath}`);
  }

  collectAddresses(midasAddressesPerNetwork[network], found);

  // dedupe case-insensitively, keep first spelling
  const byLower = new Map<string, string>();
  for (const address of found) {
    if (!byLower.has(address.toLowerCase())) {
      byLower.set(address.toLowerCase(), address);
    }
  }
  return [...byLower.values()];
};

/**
 * Syncs verification between all explorers configured for the network in
 * `verifyConfig`. For every address the source (compiler input + constructor
 * args) is taken from the first explorer, in config order, where it is
 * verified and submitted to every explorer where it is not. Old
 * implementations therefore verify against the exact source they were
 * deployed with
 */
export const copyVerification = async (
  hre: HardhatRuntimeEnvironment,
  {
    addresses,
    force,
    dryRun,
  }: { addresses?: string[]; force?: boolean; dryRun?: boolean },
) => {
  const network = hre.network.name as Network;
  const configsRaw = verifyConfig[network];
  const configs = configsRaw
    ? Array.isArray(configsRaw)
      ? configsRaw
      : [configsRaw]
    : [];

  if (configs.length < 2) {
    throw new Error(
      `Need at least 2 verify configs for network ${network} to sync`,
    );
  }

  const explorers = configs.map((config) => toExplorer(network, config));

  const list = addresses?.length ? addresses : getDefaultAddresses(hre);

  for (const address of list) {
    if (!ADDRESS_REGEX.test(address)) {
      throw new Error(`Invalid address: ${address}`);
    }
  }

  console.log(
    `Syncing verification of ${list.length} contract(s) between ${explorers
      .map((e) => e.label)
      .join(', ')}\n`,
  );

  const results = {
    verified: [] as string[],
    alreadyEverywhere: [] as string[],
    dryRun: [] as string[],
    notVerifiedAnywhere: [] as string[],
    failed: [] as string[],
  };

  for (const address of list) {
    const handles: (Awaited<ReturnType<Explorer['lookup']>> | null)[] = [];

    for (const explorer of explorers) {
      try {
        handles.push(await explorer.lookup(address));
      } catch (err) {
        // unknown status: neither used as a source nor as a target
        console.error(`${address} @ ${explorer.label}: lookup failed: ${err}`);
        results.failed.push(`${address} @ ${explorer.label}: ${err}`);
        handles.push(null);
      }
    }

    const targets = explorers.filter((_, i) =>
      force ? handles[i] !== null : handles[i] === undefined,
    );

    if (handles.every((h) => h === undefined)) {
      console.log(`${address}: not verified on any explorer`);
      results.notVerifiedAnywhere.push(address);
      continue;
    }

    if (!targets.length) {
      console.log(`${address}: already verified everywhere`);
      results.alreadyEverywhere.push(address);
      continue;
    }

    let payload: VerificationPayload | undefined;
    let sourceIndex = -1;

    for (let i = 0; i < explorers.length && !payload; i++) {
      const handle = handles[i];
      if (!handle) continue;
      try {
        payload = await handle.load();
        sourceIndex = i;
      } catch (err) {
        console.error(
          `${address} @ ${explorers[i].label}: failed to load source: ${err}`,
        );
      }
    }

    if (!payload) {
      results.failed.push(`${address}: could not load source anywhere`);
      continue;
    }

    const source = explorers[sourceIndex];

    for (const target of targets) {
      if (target === source) continue;

      const label = `${address} (${payload.contractName}) ${source.label} -> ${target.label}`;

      if (dryRun) {
        console.log(
          `${label}: would verify (${payload.compilerVersion}, ${
            Object.keys(payload.input.sources).length
          } sources, constructor args: ${payload.constructorArgs || 'none'})`,
        );
        results.dryRun.push(label);
        continue;
      }

      try {
        const outcome = await target.submit(address, payload);
        console.log(`${label}: ${outcome}`);
        if (outcome === 'verified') results.verified.push(label);
      } catch (err) {
        console.error(`${label}: ${err}`);
        results.failed.push(`${label}: ${err}`);
      }
    }
  }

  console.log('\nSummary:');
  for (const [key, values] of Object.entries(results)) {
    if (!values.length) continue;
    console.log(`  ${key}: ${values.length}`);
    if (key !== 'alreadyEverywhere') {
      for (const v of values) console.log(`    ${v}`);
    }
  }
};
