import {
  ChainType,
  endpointIdToChainType,
} from '@layerzerolabs/lz-definitions';
import { hexlify } from 'ethers/lib/utils';

const BASE32_ALPHABET = 'ABCDEFGHIJKLMNOPQRSTUVWXYZ234567';

// strkey version bytes
const STELLAR_ACCOUNT_VERSION = 6 << 3; // G...
const STELLAR_CONTRACT_VERSION = 2 << 3; // C...

const crc16XModem = (bytes: Uint8Array) => {
  let crc = 0;
  for (const byte of bytes) {
    crc ^= byte << 8;
    for (let i = 0; i < 8; i++) {
      crc = (crc & 0x8000 ? (crc << 1) ^ 0x1021 : crc << 1) & 0xffff;
    }
  }
  return crc;
};

type NonEvmAddressOptions = {
  /** also accept account addresses (stellar `G...`), e.g. for a recipient */
  allowAccount?: boolean;
};

/**
 * 32 bytes of a stellar `C...` contract id (or of a `G...` account with
 * `allowAccount`) as 0x hex
 */
export const stellarAddressToBytes32 = (
  address: string,
  { allowAccount = false }: NonEvmAddressOptions = {},
) => {
  if (!/^[A-Z2-7]{56}$/.test(address)) {
    throw new Error(`Invalid stellar address: ${address}`);
  }

  // version (1) + payload (32) + crc16 (2)
  const bytes = new Uint8Array(35);
  let buffer = 0;
  let bits = 0;
  let index = 0;

  for (const char of address) {
    buffer = (buffer << 5) | BASE32_ALPHABET.indexOf(char);
    bits += 5;
    if (bits >= 8) {
      bits -= 8;
      bytes[index++] = (buffer >>> bits) & 0xff;
      buffer &= (1 << bits) - 1;
    }
  }

  const checksum = bytes[33] | (bytes[34] << 8);
  if (checksum !== crc16XModem(bytes.subarray(0, 33))) {
    throw new Error(`Invalid stellar address checksum: ${address}`);
  }

  const version = bytes[0];
  if (
    version !== STELLAR_CONTRACT_VERSION &&
    !(allowAccount && version === STELLAR_ACCOUNT_VERSION)
  ) {
    throw new Error(
      `Stellar address has to be a contract id (C...)${
        allowAccount ? ' or an account (G...)' : ''
      }: ${address}`,
    );
  }

  return hexlify(bytes.subarray(1, 33));
};

/**
 * bytes32 form of an address on a non-EVM LayerZero endpoint. LayerZero
 * devtools can't convert these (`normalizePeer` throws for the chain type)
 */
export const nonEvmAddressToBytes32 = (
  eid: number,
  address: string,
  options?: NonEvmAddressOptions,
) => {
  const chainType = endpointIdToChainType(eid);

  if (chainType === ChainType.STELLAR) {
    return stellarAddressToBytes32(address, options);
  }

  throw new Error(
    `Addresses of ${chainType} networks are not supported (eid ${eid})`,
  );
};
