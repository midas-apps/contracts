import {
  setStorageAt,
  takeSnapshot,
} from '@nomicfoundation/hardhat-network-helpers';
import { expect } from 'chai';
import { constants } from 'ethers';
import hre from 'hardhat';

import { impersonateAndFundAccount, resetFork } from './helpers/fork.helpers';

import { chainIds, rpcUrls } from '../../config';
import {
  CHAINALYSIS_SANCTIONS_ORACLE,
  midasAddressesPerNetwork,
  REDSTONE_SANCTIONS_ORACLE,
} from '../../config/constants/addresses';
import { getVaultsWithDifferentSanctionsList } from '../../scripts/deploy/common/sanctions-list';
import migrateSanctionsList from '../../scripts/deploy/post-deploy/migrate_SanctionsList';
import setSanctionsList from '../../scripts/deploy/post-deploy/set_SanctionsList';
import verifySanctionsList from '../../scripts/deploy/post-deploy/verify_SanctionsList';

// Block before the migration, vaults use Chainalysis oracle
const FORK_BLOCK_NUMBER = 26742100;
// on the OFAC list
const SANCTIONED_USER = '0x098B716B8Aaf21512996dC57EB0615e2383E2f96';
const REGULAR_USER = '0x000000000000000000000000000000000000dEaD';

// `_roles` slot in AccessControlUpgradeable, see .openzeppelin/mainnet.json
const AC_ROLES_SLOT = 101;

const vaultFunctions = {
  deposit: [
    'function depositInstant(address,uint256,uint256,bytes32)',
    'function depositRequest(address,uint256,bytes32)',
  ],
  redeem: [
    'function redeemInstant(address,uint256,uint256)',
    'function redeemRequest(address,uint256)',
  ],
};

describe('SanctionsListMigration - Mainnet Fork Integration Tests', function () {
  this.timeout(600000);

  const originalName = hre.network.name;
  const originalChainId = hre.network.config.chainId;
  const originalGetCustomSigner = hre.getCustomSigner;

  let outdatedVaults: Awaited<
    ReturnType<typeof getVaultsWithDifferentSanctionsList>
  >;
  let sentTransactions = 0;

  const grantRole = async (role: string, account: string) => {
    const { keccak256, defaultAbiCoder, hexZeroPad } = hre.ethers.utils;
    const accessControl = await hre.ethers.getContractAt(
      'MidasAccessControl',
      midasAddressesPerNetwork.main!.accessControl!,
    );
    if (await accessControl.hasRole(role, account)) return;

    const roleDataSlot = keccak256(
      defaultAbiCoder.encode(['bytes32', 'uint256'], [role, AC_ROLES_SLOT]),
    );
    const memberSlot = keccak256(
      defaultAbiCoder.encode(['address', 'bytes32'], [account, roleDataSlot]),
    );
    await setStorageAt(
      accessControl.address,
      memberSlot,
      hexZeroPad('0x01', 32),
    );
    expect(await accessControl.hasRole(role, account)).eq(true);
  };

  /** Revert reasons of all the user functions of the vault when called by `user` */
  const getRevertReasons = async (
    { name, address }: { name: string; address: string },
    user: string,
  ) => {
    const signer = await hre.ethers.getSigner(user);
    const isDeposit = name.includes('depositVault');
    const vault = new hre.ethers.Contract(
      address,
      isDeposit ? vaultFunctions.deposit : vaultFunctions.redeem,
      signer,
    );
    const token = constants.AddressZero;
    const calls = isDeposit
      ? [
          () =>
            vault.callStatic.depositInstant(token, 0, 0, constants.HashZero),
          () => vault.callStatic.depositRequest(token, 0, constants.HashZero),
        ]
      : [
          () => vault.callStatic.redeemInstant(token, 0, 0),
          () => vault.callStatic.redeemRequest(token, 0),
        ];

    const reasons: string[] = [];
    for (const call of calls) {
      reasons.push(
        await call().then(
          () => 'not reverted',
          (e) => String(e.reason ?? e.errorArgs?.[0] ?? e.message),
        ),
      );
    }
    return reasons;
  };

  before(async () => {
    await resetFork(rpcUrls.main, FORK_BLOCK_NUMBER);
    // Scripts wait for 2 confirmations and ethers polls for them every 4 seconds.
    // Transactions are mined instantly here, so read the receipt right away instead
    hre.getCustomSigner = async () => {
      const customSigner = await originalGetCustomSigner();
      if (customSigner.type !== 'hardhatSigner') {
        throw new Error('Custom signer must not be used in tests');
      }
      return {
        ...customSigner,
        sendTransaction: async (transaction, txSignMetadata) => {
          const result = await customSigner.sendTransaction(
            transaction,
            txSignMetadata,
          );
          if (!('tx' in result)) throw new Error('Unexpected signer result');
          const receipt = await hre.ethers.provider.getTransactionReceipt(
            result.tx.hash,
          );
          expect(receipt.status).eq(1);
          sentTransactions++;
          result.tx.wait = async () => receipt;
          return result;
        },
      };
    };
    hre.network.name = 'main';
    hre.network.config.chainId = chainIds.main;

    outdatedVaults = await getVaultsWithDifferentSanctionsList(
      hre,
      REDSTONE_SANCTIONS_ORACLE,
    );
  });

  beforeEach(() => {
    sentTransactions = 0;
  });

  after(async () => {
    hre.getCustomSigner = originalGetCustomSigner;
    hre.network.name = originalName;
    hre.network.config.chainId = originalChainId;
    // drop the fork, as storage of the live contracts was modified
    await hre.network.provider.request({ method: 'hardhat_reset', params: [] });
  });

  it('verification should fail before the migration', async () => {
    // exact number at the fork block
    expect(outdatedVaults.length).eq(137);
    for (const { name, address } of outdatedVaults) {
      const vault = await hre.ethers.getContractAt('ManageableVault', address);
      expect(await vault.sanctionsList(), name).eq(
        CHAINALYSIS_SANCTIONS_ORACLE,
      );
    }
    await expect(verifySanctionsList(hre)).to.be.rejectedWith('do not use');
  });

  it('set script should update only the vaults of the selected deployment config', async () => {
    // the migration test needs the vaults in their original state
    const snapshot = await takeSnapshot();
    const { deployer } = await hre.getNamedAccounts();
    const { mLIQUIDITY, mGLO } = midasAddressesPerNetwork.main!;
    const getVault = (address?: string) =>
      hre.ethers.getContractAt('ManageableVault', address!);

    // redemptionVault doesn't have a sanctions list, the others use Chainalysis
    const defaultVaults = await Promise.all(
      [
        mLIQUIDITY!.depositVault,
        mLIQUIDITY!.depositVaultAave,
        mLIQUIDITY!.depositVaultMorpho,
        mLIQUIDITY!.redemptionVault,
        mLIQUIDITY!.redemptionVaultAave,
        mLIQUIDITY!.redemptionVaultMorpho,
      ].map(getVault),
    );
    const profileVault = await getVault(
      mGLO!.addressProfiles!.mGLO3F!.redemptionVaultSwapper,
    );
    for (const vault of [...defaultVaults, profileVault]) {
      await grantRole(await vault.sanctionsListAdminRole(), deployer);
    }

    await setSanctionsList(hre, 'mLIQUIDITY');
    for (const vault of defaultVaults) {
      expect(await vault.sanctionsList()).eq(REDSTONE_SANCTIONS_ORACLE);
    }
    expect(sentTransactions).eq(6);

    // nothing to send when all the vaults are updated
    await setSanctionsList(hre, 'mLIQUIDITY');
    expect(sentTransactions).eq(6);

    hre.deploymentConfig = 'mglo-3f';
    try {
      await setSanctionsList(hre, 'mGLO');
    } finally {
      hre.deploymentConfig = undefined;
    }
    expect(await profileVault.sanctionsList()).eq(REDSTONE_SANCTIONS_ORACLE);
    expect(sentTransactions).eq(7);

    await snapshot.restore();
  });

  it('should migrate all the vaults with sanctions list and keep the others', async () => {
    const { deployer } = await hre.getNamedAccounts();
    // the only vault without a sanctions list. The role is granted for it too,
    // so a wrong transaction would succeed and be noticed
    const vaultWithoutList = await hre.ethers.getContractAt(
      'ManageableVault',
      midasAddressesPerNetwork.main!.mLIQUIDITY!.redemptionVault!,
    );
    await grantRole(await vaultWithoutList.sanctionsListAdminRole(), deployer);
    for (const { address } of outdatedVaults) {
      const vault = await hre.ethers.getContractAt('ManageableVault', address);
      await grantRole(await vault.sanctionsListAdminRole(), deployer);
    }

    await migrateSanctionsList(hre);

    for (const { name, address } of outdatedVaults) {
      const vault = await hre.ethers.getContractAt('ManageableVault', address);
      expect(await vault.sanctionsList(), name).eq(REDSTONE_SANCTIONS_ORACLE);
    }
    expect(await vaultWithoutList.sanctionsList()).eq(constants.AddressZero);
    expect(sentTransactions).eq(137);
    await verifySanctionsList(hre);

    // nothing to send when all the vaults are migrated
    await migrateSanctionsList(hre);
    expect(sentTransactions).eq(137);
  });

  it('migrated vaults should reject only sanctioned users', async () => {
    await impersonateAndFundAccount(SANCTIONED_USER);
    await impersonateAndFundAccount(REGULAR_USER);

    const inconclusive: string[] = [];

    for (const entry of outdatedVaults) {
      const { name, address } = entry;
      const vault = await hre.ethers.getContractAt('ManageableVault', address);
      // greenlist is checked before sanctions
      const greenlistedRole = await vault.greenlistedRole();
      await grantRole(greenlistedRole, SANCTIONED_USER);
      await grantRole(greenlistedRole, REGULAR_USER);

      const isPaused = (reason: string) => /paused/i.test(reason);
      const sanctioned = await getRevertReasons(entry, SANCTIONED_USER);
      const regular = await getRevertReasons(entry, REGULAR_USER);

      sanctioned.forEach((reason) => {
        if (!isPaused(reason)) expect(reason, name).eq('WSL: sanctioned');
      });
      regular.forEach((reason) =>
        expect(reason, name).not.eq('WSL: sanctioned'),
      );

      // pause is checked before sanctions, so nothing to check for such vaults
      if (sanctioned.every(isPaused)) inconclusive.push(name);
    }

    // exact number of such vaults at the fork block
    expect(inconclusive.length, inconclusive.join(', ')).eq(32);
  });
});
