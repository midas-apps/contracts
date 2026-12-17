import { HardhatRuntimeEnvironment } from 'hardhat/types';

import { MTokenName, PaymentTokenName } from '../../../../config';
import { getCurrentAddresses } from '../../../../config/constants/addresses';
import { requireOneOfMTokenOrPaymentToken } from '../../../../helpers/utils';
import { DeployFunction } from '../../common/types';
import {
  getConfiguredLzOwner,
  getDeployer,
  sendAndWaitForCustomTxSign,
} from '../../common/utils';

const func: DeployFunction = async (
  hre: HardhatRuntimeEnvironment,
  mToken?: MTokenName,
  paymentToken?: PaymentTokenName,
) => {
  const selected = requireOneOfMTokenOrPaymentToken(mToken, paymentToken);

  const deployer = await getDeployer(hre);
  const addresses = getCurrentAddresses(hre);

  const address = selected.mToken
    ? addresses?.[selected.mToken]?.layerZero?.oft
    : addresses?.paymentTokens?.[selected.paymentToken]?.layerZero?.oft;
  const newOwner = getConfiguredLzOwner(
    hre,
    selected.mToken,
    selected.paymentToken,
  );

  if (!address) {
    throw new Error('OFT address is not found');
  }

  if (!newOwner) {
    throw new Error('New owner is not found');
  }

  const contract = await hre.ethers.getContractAt('Ownable', address, deployer);

  await sendAndWaitForCustomTxSign(
    hre,
    await contract.populateTransaction.transferOwnership(newOwner),
    {
      action: 'deployer',
      comment: `transfer ${
        selected.mToken ?? selected.paymentToken
      } layerzero oft ownership to ${newOwner}`,
    },
    await contract.owner(),
  );
};

export default func;
