// SAFE=0x… TO=0x… DATA=0x… [VALUE=<wei>] [COMMENT=…] [REPEAT=true] \
//   yarn hardhat runscript scripts/deploy/misc/propose_SafeTransaction.ts --action update-ac --network main
// Test networks use the hardhat signer, which executes from the deployer instead of proposing.

import { BigNumber } from 'ethers';
import { isAddress, isBytesLike } from 'ethers/lib/utils';
import { HardhatRuntimeEnvironment } from 'hardhat/types';

import { getActionOrThrow } from '../../../helpers/utils';
import { DeployFunction } from '../common/types';
import { sendAndWaitForCustomTxSign, TxSignMetadata } from '../common/utils';

const func: DeployFunction = async (hre: HardhatRuntimeEnvironment) => {
  const {
    SAFE = '',
    TO = '',
    DATA,
    VALUE = '0',
    COMMENT,
    REPEAT,
  } = process.env;

  const invalid = [
    !isAddress(SAFE) && 'SAFE (address)',
    !isAddress(TO) && 'TO (address)',
    !isBytesLike(DATA) && 'DATA (0x bytes)',
  ].filter(Boolean);
  if (invalid.length) {
    throw new Error(`Missing or invalid: ${invalid.join(', ')}`);
  }

  const action = getActionOrThrow(hre) as TxSignMetadata['action'];

  // without code at SAFE the send helper sends the call from the action wallet itself
  if ((await hre.ethers.provider.getCode(SAFE)) === '0x') {
    throw new Error(`${SAFE} is not a contract on ${hre.network.name}`);
  }

  await sendAndWaitForCustomTxSign(
    hre,
    { to: TO, data: DATA, value: BigNumber.from(VALUE) },
    { action, comment: COMMENT, repeatSafeTx: REPEAT === 'true' },
    SAFE,
  );
};

export default func;
