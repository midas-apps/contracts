import {
  formatEid,
  serializePoint,
  type OmniAddress,
  type OmniPoint,
  type OmniTransaction,
} from '@layerzerolabs/devtools';
import { createConnectedContractFactory } from '@layerzerolabs/devtools-evm-hardhat';
import { EndpointId } from '@layerzerolabs/lz-definitions';
import type { OAppFactory } from '@layerzerolabs/ua-devtools';
import { OApp } from '@layerzerolabs/ua-devtools-evm';
import { constants } from 'ethers';

import { nonEvmAddressToBytes32 } from './non-evm';

import { nonEvmLayerZeroEids } from '../../config';

const isNonEvmEid = (eid: EndpointId) => nonEvmLayerZeroEids.includes(eid);

/**
 * EVM OApp SDK that also reads and sets peers of non-EVM endpoints: the
 * default one can't convert their addresses
 */
class OAppWithNonEvmPeers extends OApp {
  override async getPeer(eid: EndpointId): Promise<OmniAddress | undefined> {
    if (!isNonEvmEid(eid)) return super.getPeer(eid);

    const peer: string = await this.contract.contract.peers(eid);
    return peer === constants.HashZero ? undefined : peer.toLowerCase();
  }

  override async hasPeer(
    eid: EndpointId,
    address: OmniAddress | null | undefined,
  ): Promise<boolean> {
    if (!isNonEvmEid(eid)) return super.hasPeer(eid, address);

    const expected = address ? nonEvmAddressToBytes32(eid, address) : undefined;
    return (await this.getPeer(eid)) === expected;
  }

  override async setPeer(
    eid: EndpointId,
    address: OmniAddress | null | undefined,
  ): Promise<OmniTransaction> {
    if (!isNonEvmEid(eid)) return super.setPeer(eid, address);

    const peer = address
      ? nonEvmAddressToBytes32(eid, address)
      : constants.HashZero;
    const data = this.contract.contract.interface.encodeFunctionData(
      'setPeer',
      [eid, peer],
    );

    return {
      ...this.createTransaction(data),
      description: `Setting peer for eid ${eid} (${formatEid(
        eid,
      )}) to ${address} (${peer})`,
    };
  }
}

export const createOAppFactoryWithNonEvmPeers = (): OAppFactory => {
  const contractFactory = createConnectedContractFactory();
  const sdks = new Map<string, Promise<OApp>>();

  return (point: OmniPoint) => {
    const key = serializePoint(point);
    const cached = sdks.get(key);

    if (cached) return cached;

    const sdk = Promise.resolve(contractFactory(point)).then(
      (contract) => new OAppWithNonEvmPeers(contract),
    );
    sdks.set(key, sdk);
    sdk.catch(() => sdks.delete(key));

    return sdk;
  };
};
