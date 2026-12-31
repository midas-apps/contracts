import {
  setCode,
  setStorageAt,
} from '@nomicfoundation/hardhat-network-helpers';
import { expect } from 'chai';
import { constants } from 'ethers';
import hre from 'hardhat';

import { impersonateAndFundAccount, resetFork } from './helpers/fork.helpers';
import { MAINNET_ADDRESSES } from './helpers/mainnet-addresses';

import { chainIds, rpcUrls } from '../../config';
import {
  midasAddressesPerNetwork,
  sanctionListContracts,
} from '../../config/constants/addresses';
import {
  formatVaultEntry,
  getVaultEntries,
  KNOWN_NOT_SANCTIONED_ADDRESS,
  KNOWN_SANCTIONED_ADDRESS,
  readVaultSanctionsLists,
  VaultEntry,
} from '../../scripts/deploy/common/sanctions-list';
import migrateSanctionsList from '../../scripts/deploy/post-deploy/migrate_SanctionsList';
import verifySanctionsList from '../../scripts/deploy/post-deploy/verify_SanctionsList';

// Block before the migration, vaults use Chainalysis oracle
const FORK_BLOCK_NUMBER = 26742100;

const REDSTONE_ORACLE = sanctionListContracts[chainIds.main]!;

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

  const entries = getVaultEntries(midasAddressesPerNetwork.main!);
  let initialVaults: Awaited<ReturnType<typeof readVaultSanctionsLists>>;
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
    { type, address }: VaultEntry,
    user: string,
  ) => {
    const signer = await hre.ethers.getSigner(user);
    const isDeposit = type.startsWith('depositVault');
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

    initialVaults = await readVaultSanctionsLists(
      hre,
      entries,
      REDSTONE_ORACLE,
    );
  });

  after(async () => {
    hre.getCustomSigner = originalGetCustomSigner;
    hre.network.name = originalName;
    hre.network.config.chainId = originalChainId;
    // drop the fork, as storage of the live contracts was modified
    await hre.network.provider.request({ method: 'hardhat_reset', params: [] });
  });

  it('verification should fail before the migration', async () => {
    expect(initialVaults.length).gt(0);
    expect(
      initialVaults.every(
        (v) =>
          v.current === MAINNET_ADDRESSES.CHAINALYSIS_SANCTIONS_ORACLE ||
          v.current === constants.AddressZero,
      ),
    ).eq(true);
    await expect(verifySanctionsList(hre)).to.be.rejectedWith(
      'do not use the configured sanctions list',
    );
  });

  it('should not send anything when the oracle is not healthy', async () => {
    const code = await hre.ethers.provider.getCode(REDSTONE_ORACLE);
    // oracle that responds, but doesn't have any sanctioned addresses
    const { deployedBytecode } = await hre.artifacts.readArtifact(
      'SanctionsListMock',
    );
    await setCode(REDSTONE_ORACLE, deployedBytecode);

    await expect(migrateSanctionsList(hre)).to.be.rejectedWith("doesn't flag");
    expect(sentTransactions).eq(0);

    await setCode(REDSTONE_ORACLE, code);
  });

  it('should migrate all the vaults with sanctions list and keep the others', async () => {
    const { deployer } = await hre.getNamedAccounts();
    for (const { address } of entries) {
      const vault = await hre.ethers.getContractAt('ManageableVault', address);
      await grantRole(await vault.sanctionsListAdminRole(), deployer);
    }

    await migrateSanctionsList(hre);

    const migrated = await readVaultSanctionsLists(
      hre,
      entries,
      REDSTONE_ORACLE,
    );
    expect(migrated.map((v) => v.current)).deep.eq(
      initialVaults.map((v) =>
        v.current === constants.AddressZero
          ? constants.AddressZero
          : REDSTONE_ORACLE,
      ),
    );

    expect(sentTransactions).eq(
      initialVaults.filter((v) => v.state === 'outdated').length,
    );

    await verifySanctionsList(hre);
  });

  it('should not send anything when all the vaults are migrated', async () => {
    const sentBefore = sentTransactions;
    await migrateSanctionsList(hre);
    expect(sentTransactions).eq(sentBefore);
  });

  it('migrated vaults should reject only sanctioned users', async () => {
    await impersonateAndFundAccount(KNOWN_SANCTIONED_ADDRESS);
    await impersonateAndFundAccount(KNOWN_NOT_SANCTIONED_ADDRESS);

    const inconclusive: string[] = [];

    for (const entry of initialVaults.filter((v) => v.state === 'outdated')) {
      const name = formatVaultEntry(entry);
      const vault = await hre.ethers.getContractAt(
        'ManageableVault',
        entry.address,
      );
      // greenlist is checked before sanctions
      const greenlistedRole = await vault.greenlistedRole();
      await grantRole(greenlistedRole, KNOWN_SANCTIONED_ADDRESS);
      await grantRole(greenlistedRole, KNOWN_NOT_SANCTIONED_ADDRESS);

      const isPaused = (reason: string) => /paused/i.test(reason);
      const sanctioned = await getRevertReasons(
        entry,
        KNOWN_SANCTIONED_ADDRESS,
      );
      const regular = await getRevertReasons(
        entry,
        KNOWN_NOT_SANCTIONED_ADDRESS,
      );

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
