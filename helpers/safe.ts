import { BigNumberish, constants, utils } from 'ethers';

export const safeInterface = new utils.Interface([
  'function execTransaction(address to, uint256 value, bytes data, uint8 operation, uint256 safeTxGas, uint256 baseGas, uint256 gasPrice, address gasToken, address refundReceiver, bytes signatures)',
]);

/**
 * `execTransaction` calldata of a Safe tx signed by `owner` with a
 * pre-validated signature (v = 1): valid only when `owner` sends it and the
 * Safe threshold is 1
 */
export const encodeSafeExecByOwner = (
  transaction: {
    to: string;
    data: string;
    value?: BigNumberish;
    operation?: 0 | 1;
  },
  owner: string,
) =>
  safeInterface.encodeFunctionData('execTransaction', [
    transaction.to,
    transaction.value ?? 0,
    transaction.data,
    transaction.operation ?? 0,
    0,
    0,
    0,
    constants.AddressZero,
    constants.AddressZero,
    utils.hexConcat([utils.hexZeroPad(owner, 32), constants.HashZero, '0x01']),
  ]);
