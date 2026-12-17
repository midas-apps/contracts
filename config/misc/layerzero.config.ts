import { ExecutorOptionType } from '@layerzerolabs/lz-v2-utilities';
import {
  TwoWayConfig,
  generateConnectionsConfig,
} from '@layerzerolabs/metadata-tools';
import { OAppEnforcedOption } from '@layerzerolabs/toolbox-hardhat';
import type { OmniPointHardhat } from '@layerzerolabs/toolbox-hardhat';
import { HardhatRuntimeEnvironment } from 'hardhat/types';

import {
  getLayerZeroBlockFinality,
  getLayerZeroEid,
  isNonEvmNetwork,
  isTestnetNetwork,
  LzNetwork,
  MTokenName,
  Network,
  nonEvmLayerZeroEids,
  NonEvmNetwork,
  PartialConfigPerNetwork,
  PaymentTokenName,
} from '..';
import { getMTokenOrPaymentTokenOrThrow } from '../../helpers/utils';
import { midasAddressesPerNetwork } from '../constants/addresses';

export enum DVN {
  LayerZeroLabs = 'LayerZero Labs',
  DeutscheTelekom = 'Deutsche Telekom',
  Canary = 'Canary',
  BCWGroup = 'BCW Group',
  // Formerly "Nethermind" in LZ metadata; same DVN addresses, renamed by LayerZero
  Twinstake = 'Twinstake',
  BitGo = 'BitGo',
  P2P = 'P2P',
  Frax = 'Frax',
}

type PathwayDVNConfig = {
  /** Override required DVNs for a direct pathway to a linked network. */
  dvnsByLinkedNetwork?: Partial<Record<LzNetwork, DVN[]>>;
  dvns?: DVN[];
  excludedDVNs?: DVN[];
};

type ConfigPerNetwork<TKey extends string> = Partial<
  Record<
    TKey,
    PathwayDVNConfig & {
      /**
       * @default 'all'
       */
      pathways?: 'direct-only' | 'all';
      /** non-EVM networks are only wired on the EVM side */
      linkedNetworks: LzNetwork[];
    }
  >
>;

const defaultDVNs = [
  DVN.LayerZeroLabs,
  DVN.DeutscheTelekom,
  DVN.Canary,
  DVN.Twinstake,
];

export const getRateLimitNetworks = (
  currentNetwork: Network,
  originalNetwork: Network,
  linkedNetworks: LzNetwork[],
  pathways?: 'direct-only' | 'all',
): LzNetwork[] => {
  if (
    currentNetwork !== originalNetwork &&
    !linkedNetworks.includes(currentNetwork)
  ) {
    throw new Error(
      `${currentNetwork} is not in the active LayerZero topology`,
    );
  }
  if (pathways === 'direct-only') {
    return currentNetwork === originalNetwork
      ? linkedNetworks
      : [originalNetwork];
  }

  return [...linkedNetworks, originalNetwork].filter(
    (network) => network !== currentNetwork,
  );
};

export const getPathwayDVNs = (
  config: PathwayDVNConfig,
  originalNetwork: Network,
  networkA: LzNetwork,
  networkB: LzNetwork,
): DVN[] => {
  const linkedNetwork =
    networkA === originalNetwork
      ? networkB
      : networkB === originalNetwork
      ? networkA
      : undefined;
  const dvns =
    (linkedNetwork && config.dvnsByLinkedNetwork?.[linkedNetwork]) ??
    config.dvns ??
    defaultDVNs;

  return dvns.filter((dvn) => !config.excludedDVNs?.includes(dvn));
};

export const lzConfigsPerMToken: PartialConfigPerNetwork<
  ConfigPerNetwork<MTokenName>
> = {
  sepolia: {
    mTBILL: {
      linkedNetworks: ['arbitrumSepolia'],
    },
    dnTEST: {
      linkedNetworks: ['stellarTestnet'],
    },
  },
  hyperevm: {
    obeatUSD: {
      linkedNetworks: ['main'],
    },
    liquidHYPE: {
      linkedNetworks: ['scroll'],
    },
  },
  main: {
    mROX: {
      pathways: 'direct-only',
      linkedNetworks: ['monad'],
      dvns: [DVN.LayerZeroLabs, DVN.DeutscheTelekom, DVN.Canary, DVN.Twinstake],
    },
    mGLO: {
      // Mainnet <-> Base, Robinhood, Optimism, Monad and X Layer only.
      pathways: 'direct-only',
      linkedNetworks: ['base', 'robinhood', 'optimism', 'monad', 'xlayer'],
      dvnsByLinkedNetwork: {
        robinhood: [DVN.LayerZeroLabs, DVN.P2P, DVN.Canary, DVN.Twinstake],
        monad: [DVN.LayerZeroLabs, DVN.DeutscheTelekom, DVN.Canary, DVN.Frax],
        xlayer: [DVN.LayerZeroLabs, DVN.DeutscheTelekom, DVN.Canary, DVN.Frax],
      },
    },
    mGLOeuro: {
      pathways: 'direct-only',
      linkedNetworks: ['ink'],
      dvns: [DVN.LayerZeroLabs, DVN.DeutscheTelekom, DVN.Canary, DVN.Frax],
    },
    mHYPER: {
      pathways: 'direct-only',
      linkedNetworks: ['monad', 'plasma'],
    },
    mHyperBTC: {
      pathways: 'direct-only',
      linkedNetworks: ['monad'],
    },
    mFONE: {
      // Mainnet <-> Robinhood only.
      pathways: 'direct-only',
      linkedNetworks: ['robinhood'],
    },
    mArbETH: {
      // Mainnet <-> Monad only.
      pathways: 'direct-only',
      linkedNetworks: ['monad'],
    },
    mArb: {
      // Mainnet <-> Monad only.
      pathways: 'direct-only',
      linkedNetworks: ['monad'],
    },
    mArbBTC: {
      // Mainnet <-> Monad only.
      pathways: 'direct-only',
      linkedNetworks: ['monad'],
    },
    bondUSD: {
      linkedNetworks: ['zerog'],
    },
    bondETH: {
      linkedNetworks: ['zerog'],
    },
    bondBTC: {
      linkedNetworks: ['zerog'],
    },
  },
};

export const lzConfigsPerPaymentToken: PartialConfigPerNetwork<
  ConfigPerNetwork<PaymentTokenName>
> = {
  sepolia: {
    usdt: {
      linkedNetworks: ['arbitrumSepolia'],
    },
  },
};

/**
 * OFTs on non-EVM networks: the peers of the EVM adapters. Keep in sync with
 * the addresses of the network's own codebase
 */
export const nonEvmOftAddresses: Partial<
  Record<NonEvmNetwork, Partial<Record<MTokenName | PaymentTokenName, string>>>
> = {
  stellarTestnet: {
    dnTEST: 'CDD5TP5GJQF4N4SNKAQTZSRFBJIQHRJ7YTWXGJ4DZ7TPA2NWR62ZPTA2',
  },
};

/**
 * Pathways that are being decommissioned. The outer key is the network the
 * product is retired on. Used by deprecate_Ofts.ts and as a wiring/grant
 * guard; it never generates active connections. Only the outer network's
 * adapter is retired; surviving adapters retain their roles and other peers.
 * linkedNetworks are required counterparties; the retirement script also
 * discovers other registered OFTs for this token. Keep entries as tombstones
 * to prevent deployment tooling from reactivating retired adapters.
 */
export const deprecatedLzConfigsPerMToken: PartialConfigPerNetwork<
  Partial<Record<MTokenName, { linkedNetworks: Network[] }>>
> = {
  katana: {
    mHYPER: {
      linkedNetworks: ['main'],
    },
  },
  scroll: {
    weEUR: {
      linkedNetworks: ['optimism'],
    },
    liquidRESERVE: {
      linkedNetworks: ['optimism'],
    },
  },
};

export function assertLzNetworkNotRetired(
  network: Network,
  mToken: MTokenName,
) {
  if (deprecatedLzConfigsPerMToken[network]?.[mToken]) {
    throw new Error(`${mToken} LayerZero adapter on ${network} is retired`);
  }
}

const EVM_ENFORCED_OPTIONS: OAppEnforcedOption[] = [
  {
    msgType: 1,
    optionType: ExecutorOptionType.LZ_RECEIVE,
    gas: 160_000,
    value: 0,
  },
  {
    msgType: 2,
    optionType: ExecutorOptionType.LZ_RECEIVE,
    gas: 160_000,
    value: 0,
  },
  {
    msgType: 2,
    optionType: ExecutorOptionType.COMPOSE,
    index: 0,
    gas: 600_000,
    value: 0,
  },
];

/**
 * EVM -> non-EVM: executed on the non-EVM network, gas is in its own units.
 * non-EVM -> EVM options are set from the network's own codebase
 */
const NON_EVM_ENFORCED_OPTIONS: Record<NonEvmNetwork, OAppEnforcedOption[]> = {
  stellarTestnet: [
    {
      msgType: 1,
      optionType: ExecutorOptionType.LZ_RECEIVE,
      gas: 2_200_000,
      value: 0,
    },
    {
      msgType: 2,
      optionType: ExecutorOptionType.LZ_RECEIVE,
      gas: 2_200_000,
      value: 0,
    },
  ],
};

const enforceOptionsAdditionalGas: PartialConfigPerNetwork<number> = {
  monad: 100_000,
};

const getLzConfigPerNetwork = (hre: HardhatRuntimeEnvironment) => {
  const { mToken, paymentToken } = getMTokenOrPaymentTokenOrThrow(hre);

  return mToken
    ? lzConfigsPerMToken?.[hre.network.name as Network]?.[mToken]
    : lzConfigsPerPaymentToken?.[hre.network.name as Network]?.[paymentToken];
};

const getAdapterAddress = (
  hre: HardhatRuntimeEnvironment,
  network: LzNetwork,
) => {
  const { mToken, paymentToken } = getMTokenOrPaymentTokenOrThrow(hre);

  if (isNonEvmNetwork(network)) {
    return nonEvmOftAddresses[network]?.[mToken ?? paymentToken!];
  }

  const networkAddresses = midasAddressesPerNetwork[network];

  if (!networkAddresses) {
    throw new Error(`Network addresses not found for network: ${network}`);
  }

  return mToken
    ? networkAddresses[mToken]?.layerZero?.oft
    : networkAddresses?.paymentTokens?.[paymentToken!]?.layerZero?.oft;
};

const getEnforcedOptionsForNetwork = (network: LzNetwork) => {
  if (isNonEvmNetwork(network)) return NON_EVM_ENFORCED_OPTIONS[network];

  const additionalGas = enforceOptionsAdditionalGas[network] ?? 0;
  return EVM_ENFORCED_OPTIONS.map((v) => {
    if ('gas' in v) {
      return {
        ...v,
        gas: BigInt(v.gas) + BigInt(additionalGas),
      };
    }
    return v;
  });
};

export default async function () {
  const pathways: TwoWayConfig[] = [];

  const hre = await import('hardhat');

  const network = hre.network.name as Network;

  const uniqueContracts: OmniPointHardhat[] = [];

  const tokenConfig = getLzConfigPerNetwork(hre);

  if (!tokenConfig) {
    throw new Error(`Token config not found`);
  }

  const allNetworks: LzNetwork[] = [...tokenConfig.linkedNetworks, network];

  if (hre.mtoken)
    allNetworks.forEach(
      (n) => isNonEvmNetwork(n) || assertLzNetworkNotRetired(n, hre.mtoken!),
    );

  allNetworks.forEach((network) => {
    const adapter = getAdapterAddress(hre, network);

    if (!adapter) {
      throw new Error(`Mint burn adapter not found for token on ${network}`);
    }

    // a non-EVM OFT is only a peer: nothing is configured or sent on it
    if (isNonEvmNetwork(network)) return;

    uniqueContracts.push({
      eid: getLayerZeroEid(network)!,
      address: adapter,
    });
  });

  for (const networkA of allNetworks) {
    for (const networkB of allNetworks) {
      if (networkA === networkB) {
        continue;
      }

      // wired from the non-EVM codebases
      if (isNonEvmNetwork(networkA) && isNonEvmNetwork(networkB)) {
        continue;
      }

      // for 'direct-only' pathways we only create pathways between main network and linked networks
      // for 'all' pathways we also create pathways between linked networks as well
      if (
        tokenConfig.pathways === 'direct-only' &&
        networkA !== network &&
        networkB !== network
      ) {
        continue;
      }

      const mTokenAdapterNetworkA = getAdapterAddress(hre, networkA);

      const mTokenAdapterNetworkB = getAdapterAddress(hre, networkB);

      if (!mTokenAdapterNetworkA || !mTokenAdapterNetworkB) {
        throw new Error(
          `Mint burn adapter not found for token on ${networkA} or ${networkB}`,
        );
      }

      const dvnsWoExcluded = getPathwayDVNs(
        tokenConfig,
        network,
        networkA,
        networkB,
      );

      console.log('dvnsWoExcluded', dvnsWoExcluded);

      const blockFinalityA = getLayerZeroBlockFinality(networkA);
      const blockFinalityB = getLayerZeroBlockFinality(networkB);

      if (!blockFinalityA || !blockFinalityB) {
        throw new Error(
          `Block finality not found for network ${networkA} or ${networkB}`,
        );
      }

      pathways.push([
        {
          eid: getLayerZeroEid(networkA)!,
          address: mTokenAdapterNetworkA,
        }, // Chain A contract
        {
          eid: getLayerZeroEid(networkB)!,
          address: mTokenAdapterNetworkB,
        }, // Chain B contract
        [
          isTestnetNetwork(networkA) || isTestnetNetwork(networkB)
            ? [DVN.LayerZeroLabs]
            : dvnsWoExcluded,
          [],
        ], // [ requiredDVN[], [ optionalDVN[], threshold ] ]
        [blockFinalityA, blockFinalityB], // [A to B confirmations, B to A confirmations]
        [
          getEnforcedOptionsForNetwork(networkB),
          getEnforcedOptionsForNetwork(networkA),
        ],
      ]);
    }
  }

  const uniquePathways: TwoWayConfig[] = [];

  for (const pathway of pathways) {
    if (
      !uniquePathways.find(
        (p) =>
          (p[0].eid === pathway[0].eid && p[1].eid === pathway[1].eid) ||
          (p[0].eid === pathway[1].eid && p[1].eid === pathway[0].eid),
      )
    ) {
      uniquePathways.push(pathway);
    }
  }

  // Generate the connections config based on the pathways. Connections from
  // non-EVM networks are not generated: only their EVM side is wired here
  const connections = await generateConnectionsConfig(uniquePathways, {
    skipFromEids: nonEvmLayerZeroEids,
  });

  return {
    contracts: uniqueContracts.map((v) => ({ contract: v })),
    connections,
  };
}
