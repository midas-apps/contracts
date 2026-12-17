import { createSignAndSendFlow } from '@layerzerolabs/devtools';
import { types as devtoolsTypes } from '@layerzerolabs/devtools-evm-hardhat';
import {
  DebugLogger,
  KnownOutputs,
  KnownWarnings,
} from '@layerzerolabs/io-devtools';
import {
  endpointIdToChainType,
  endpointIdToNetwork,
  ChainType,
} from '@layerzerolabs/lz-definitions';
import { SUBTASK_LZ_OAPP_WIRE_CONFIGURE } from '@layerzerolabs/ua-devtools-evm-hardhat';
import { subtask, task, types } from 'hardhat/config';

import {
  getLayerZeroEid,
  isNonEvmNetwork,
  layerZeroEids,
  LzNetwork,
  MTokenName,
  Network,
  nonEvmLayerZeroEids,
  PaymentTokenName,
} from '../config';
import { getCurrentAddresses } from '../config/constants/addresses';
import { lzConfigsPerMToken } from '../config/misc';
import {
  getBlockExplorerLink,
  sendEvm,
  EvmArgs,
  SendResult,
  SignAndSendTaskArgs,
  createSigner,
  sendOVaultComposer,
  createOAppFactoryWithNonEvmPeers,
  nonEvmAddressToBytes32,
} from '../helpers/layerzero';
import { isMTokenName, isPaymentTokenName } from '../helpers/utils';

interface OVaultComposerArgs {
  dstNetwork: Network; // the destination chain we're receiving asset or share on
  amount: string; // amount to send
  to: string; // receiver wallet address
  tokenType: 'asset' | 'share'; // Whether we're sending asset or share
  minAmount?: string;
  lzReceiveGas?: number;
  lzReceiveValue?: string;
  lzComposeGas?: number;
  lzComposeValue?: string;
  mtoken: MTokenName;
  ptoken: PaymentTokenName;
}

task('lz:oft:send:midas', 'Sends OFT tokens cross‐chain from EVM chains')
  .addParam('mtoken', 'MToken')
  .addParam('amount', 'Amount', undefined, types.string)
  .addParam('receiverNetwork', 'Receiver Network')
  .addOptionalParam(
    'receiver',
    'Receiver address (required for a non-EVM receiver network)',
  )
  .setAction(async (taskArgs, hre) => {
    const { deployer } = await hre.getNamedAccounts();
    const deployerSigner = await hre.ethers.getSigner(deployer);
    const mtoken = taskArgs.mtoken;
    const amount = taskArgs.amount;
    const receiverNetwork = taskArgs.receiverNetwork as LzNetwork;

    if (mtoken) {
      if (!isMTokenName(mtoken)) {
        throw new Error('Invalid mtoken parameter');
      }
    }

    const srcEid = layerZeroEids[hre.network.name as Network];
    const dstEid = getLayerZeroEid(receiverNetwork);

    if (!srcEid || !dstEid) {
      throw new Error('EIDs not found for networks');
    }

    let receiver: string = taskArgs.receiver ?? deployerSigner.address;

    if (isNonEvmNetwork(receiverNetwork)) {
      if (!taskArgs.receiver) {
        throw new Error(`--receiver is required for ${receiverNetwork}`);
      }

      receiver = nonEvmAddressToBytes32(dstEid, taskArgs.receiver, {
        allowAccount: true,
      });
    }

    const addresses = getCurrentAddresses(hre);

    const oftAdapter = addresses?.[mtoken as MTokenName]?.layerZero?.oft;

    if (!oftAdapter) {
      throw new Error('OFT adapter not found');
    }

    const chainType = endpointIdToChainType(srcEid);
    let result: SendResult;

    if (oftAdapter) {
      DebugLogger.printWarning(
        KnownWarnings.USING_OVERRIDE_OFT,
        `For network: ${endpointIdToNetwork(srcEid)}, OFT: ${oftAdapter}`,
      );
    }

    // Only support EVM chains in this example
    if (chainType === ChainType.EVM) {
      result = await sendEvm(
        {
          srcEid,
          dstEid,
          to: receiver,
          amount,
          oftAddress: oftAdapter,
        } as EvmArgs,
        hre,
      );
    } else {
      throw new Error(
        `The chain type ${chainType} is not supported in this OFT example. Only EVM chains are supported.`,
      );
    }

    DebugLogger.printLayerZeroOutput(
      KnownOutputs.SENT_VIA_OFT,
      `Successfully sent ${amount} tokens from ${endpointIdToNetwork(
        srcEid,
      )} to ${endpointIdToNetwork(dstEid)}`,
    );

    // print the explorer link for the srcEid from metadata
    const explorerLink = await getBlockExplorerLink(srcEid, result.txHash);
    // if explorer link is available, print the tx hash link
    if (explorerLink) {
      DebugLogger.printLayerZeroOutput(
        KnownOutputs.TX_HASH,
        `Explorer link for source chain ${endpointIdToNetwork(
          srcEid,
        )}: ${explorerLink}`,
      );
    }

    // print the LayerZero Scan link from metadata
    DebugLogger.printLayerZeroOutput(
      KnownOutputs.EXPLORER_LINK,
      `LayerZero Scan link for tracking all cross-chain transaction details: ${result.scanLink}`,
    );
  });

task('lz:oapp:wire:midas', 'Runs a user-defined script')
  .addOptionalParam(
    'oappConfig',
    'Path to your LayerZero OApp config',
    undefined,
    types.string,
  )
  .addOptionalParam('mtoken', 'MToken')
  .addOptionalParam('ptoken', 'Payment Token')
  .addOptionalParam('originalNetwork', 'Original Network')
  .addOptionalParam(
    'logLevel',
    'error | warn | info | verbose | debug (verbose prints the current on-chain values)',
    'info',
    devtoolsTypes.logLevel,
  )
  .addFlag('dryRun', 'Will not execute any transactions')
  .addFlag(
    'assert',
    'Will not execute transactions and fails if configuration is incomplete',
  )
  .setAction(async (taskArgs, hre) => {
    const mtoken = taskArgs.mtoken;
    const ptoken = taskArgs.ptoken;
    const originalNetwork = taskArgs.originalNetwork;

    if (mtoken) {
      if (!isMTokenName(mtoken)) {
        throw new Error('Invalid mtoken parameter');
      }

      hre.mtoken = mtoken;
    }

    if (ptoken) {
      if (!isPaymentTokenName(ptoken)) {
        throw new Error('Invalid ptoken parameter');
      }
      hre.paymentToken = ptoken;
    }

    if (originalNetwork) {
      hre.layerZero = {
        originalNetwork,
      };
    }

    await hre.run('lz:oapp:wire', {
      oappConfig: './config/misc/layerzero.config.ts',
      configureSubtask: '::lz:oapp:wire:configure:midas',
      signAndSendSubtask: '::lz:sign-and-send:midas',
      // the config has no connections from non-EVM networks, never wire them
      skipConnectionsFromEids: nonEvmLayerZeroEids.map(String),
      logLevel: taskArgs.logLevel,
      dryRun: taskArgs.dryRun,
      assert: taskArgs.assert,
    });
  });

// overriding default sdk to support peers on non-EVM networks
subtask(
  '::lz:oapp:wire:configure:midas',
  'Create a list of OmniTransactions that configure the OApp',
  async ({ graph }, hre) =>
    hre.run(SUBTASK_LZ_OAPP_WIRE_CONFIGURE, {
      graph,
      sdkFactory: createOAppFactoryWithNonEvmPeers(),
    }),
).addParam('graph', 'Configuration graph', undefined, devtoolsTypes.any);

task(
  'lz:ovault:send:midas',
  'Sends assets or shares through OVaultComposer with automatic composeMsg creation',
)
  .addOptionalParam('mtoken', 'MToken')
  .addOptionalParam('ptoken', 'Payment Token')
  .addOptionalParam('dstNetwork', 'Destination Network')
  .addParam(
    'amount',
    'Amount to send (human readable units, e.g. "1.5")',
    undefined,
    types.string,
  )
  .addOptionalParam(
    'to',
    'Recipient address (20-byte hex for EVM)',
    undefined,
    types.string,
  )
  .addParam(
    'tokenType',
    'Token type to send: "asset" (to get shares) or "share" (to get assets)',
    undefined,
    types.string,
  )

  .addOptionalParam(
    'minAmount',
    'Minimum amount to receive in case of custom slippage or fees (human readable units, e.g. "1.5")',
    undefined,
    types.string,
  )
  .addOptionalParam(
    'lzReceiveGas',
    'Gas for lzReceive operation',
    undefined,
    types.int,
  )
  .addOptionalParam(
    'lzReceiveValue',
    'Value for lzReceive operation (in wei)',
    undefined,
    types.string,
  )
  .addOptionalParam(
    'lzComposeGas',
    'Gas for lzCompose operation (defaults: 175k for hub destination, 375k for cross-chain)',
    undefined,
    types.int,
  )
  .addOptionalParam(
    'lzComposeValue',
    'Value for lzCompose operation (in wei)',
    undefined,
    types.string,
  )
  .setAction(async (args: OVaultComposerArgs, hre) => {
    const mToken = args.mtoken;
    const pToken = args.ptoken;
    const dstNetwork = args.dstNetwork;

    const hubNetwork = Object.entries(lzConfigsPerMToken).find(
      ([, networkConfig]) => {
        return !!networkConfig[mToken];
      },
    )?.[0] as Network | undefined;

    if (!hubNetwork) {
      throw new Error('Hub network not found');
    }

    console.log('hubNetwork', hubNetwork);

    await sendOVaultComposer(
      {
        ...args,
        dstEid: layerZeroEids[dstNetwork]!,
        srcEid: layerZeroEids[hre.network.name as Network]!,
        hubEid: layerZeroEids[hubNetwork]!,
        mToken,
        pToken,
      },
      hre,
    );
  });

// overriding default sign to support custom signer
subtask(
  '::lz:sign-and-send:midas',
  'Sign and send a list of transactions using a local signer',
  async ({ transactions, ...args }: SignAndSendTaskArgs) => {
    const hre = await import('hardhat');
    return createSignAndSendFlow({ ...args, createSigner: createSigner(hre) })({
      transactions,
    });
  },
)
  .addFlag(
    'ci',
    'Continuous integration (non-interactive) mode. Will not ask for any input from the user',
  )
  .addParam(
    'transactions',
    'List of OmniTransaction objects',
    undefined,
    devtoolsTypes.any,
  )
  .addParam(
    'createSigner',
    'Function that creates a signer for a particular network',
    undefined,
    devtoolsTypes.fn,
  )
  .addParam(
    'logger',
    'Logger object (see @layerzerolabs/io-devtools',
    undefined,
    types.any,
    true,
  )
  .addParam(
    'onFailure',
    'Function that handles sign & send failures',
    undefined,
    devtoolsTypes.fn,
    true,
  );
