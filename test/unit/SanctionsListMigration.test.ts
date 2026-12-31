import { loadFixture } from '@nomicfoundation/hardhat-network-helpers';
import { expect } from 'chai';
import { constants } from 'ethers';
import hre from 'hardhat';

import {
  MidasAddresses,
  midasAddressesPerNetwork,
} from '../../config/constants/addresses';
import {
  assertSanctionsOracleIsHealthy,
  formatVaultEntry,
  getVaultEntries,
  KNOWN_NOT_SANCTIONED_ADDRESS,
  KNOWN_SANCTIONED_ADDRESS,
  readVaultsByState,
} from '../../scripts/deploy/common/sanctions-list';
import { SanctionsListMock__factory } from '../../typechain-types';
import { defaultDeploy } from '../common/fixtures';
import { setSanctionsList } from '../common/with-sanctions-list.helpers';

const address = (id: number) =>
  hre.ethers.utils.hexZeroPad(hre.ethers.utils.hexlify(id), 20);

describe('Sanctions list migration helpers', () => {
  describe('getVaultEntries', () => {
    const addresses: MidasAddresses = {
      accessControl: address(1),
      timelock: address(2),
      paymentTokens: { usdc: { token: address(3) } },
      mTBILL: {
        token: address(4),
        dataFeed: address(5),
        depositVault: address(6),
        depositVaultMToken: address(7),
        redemptionVaultMToken: address(8),
      },
      mFONE: {
        redemptionVaultSwapper: address(9),
        addressProfiles: {
          mFONEUnloop: {
            dataFeed: address(10),
            redemptionVaultSwapper: address(11),
          },
        },
      },
    };

    it('should return vaults of all mTokens, including address profiles, and nothing else', () => {
      expect(
        getVaultEntries(addresses).map((v) => [formatVaultEntry(v), v.address]),
      ).to.have.deep.members([
        ['mTBILL depositVault', address(6)],
        ['mTBILL depositVaultMToken', address(7)],
        ['mTBILL redemptionVaultMToken', address(8)],
        ['mFONE redemptionVaultSwapper', address(9)],
        ['mFONE[mFONEUnloop] redemptionVaultSwapper', address(11)],
      ]);
    });

    it('should return only vaults of the provided mToken', () => {
      expect(getVaultEntries(addresses, 'mFONE').map((v) => v.address)).deep.eq(
        [address(9), address(11)],
      );
      expect(getVaultEntries(addresses, 'mBASIS')).deep.eq([]);
    });

    it('should find each deposit and redemption vault from the address book', () => {
      // independent from the implementation: walks over all the nested keys
      const collect = (value: unknown): string[] =>
        Object.entries((value ?? {}) as Record<string, unknown>).flatMap(
          ([key, nested]) => {
            if (typeof nested === 'object') return collect(nested);
            return /^(deposit|redemption)Vault/.test(key)
              ? [nested as string]
              : [];
          },
        );

      for (const networkAddresses of Object.values(midasAddressesPerNetwork)) {
        const actual = getVaultEntries(networkAddresses ?? {}).map(
          (v) => v.address,
        );
        expect(actual).to.have.members(collect(networkAddresses));
      }
    });
  });

  describe('readVaultsByState', () => {
    const originalAddresses = midasAddressesPerNetwork.hardhat;

    afterEach(() => {
      midasAddressesPerNetwork.hardhat = originalAddresses;
    });

    /** mTBILL has vaults with the mocked and zero lists, mFONE has one with other list */
    const prepareVaults = async () => {
      const {
        owner,
        depositVault,
        redemptionVault,
        depositVaultWithUSTB,
        mockedSanctionsList,
      } = await loadFixture(defaultDeploy);

      await setSanctionsList(
        { withSanctionsList: redemptionVault, owner },
        constants.AddressZero,
      );
      await setSanctionsList(
        { withSanctionsList: depositVaultWithUSTB, owner },
        address(1),
      );

      midasAddressesPerNetwork.hardhat = {
        mTBILL: {
          depositVault: depositVault.address,
          redemptionVault: redemptionVault.address,
        },
        mFONE: { depositVaultUstb: depositVaultWithUSTB.address },
      };

      return { list: mockedSanctionsList.address };
    };

    const read = async (...params: [list?: string, mToken?: 'mFONE']) => {
      const result = await readVaultsByState(hre, ...params);
      const format = (vaults: typeof result.expected) =>
        vaults.map((v) => [formatVaultEntry(v), v.current]);
      return {
        total: result.total,
        expected: format(result.expected),
        disabled: format(result.disabled),
        outdated: format(result.outdated),
      };
    };

    it('should group vaults by state, ignoring the address case', async () => {
      const { list } = await prepareVaults();
      const result = {
        total: 3,
        expected: [['mTBILL depositVault', list]],
        disabled: [['mTBILL redemptionVault', constants.AddressZero]],
        outdated: [['mFONE depositVaultUstb', address(1)]],
      };

      expect(await read(list)).deep.eq(result);
      expect(await read(list.toLowerCase())).deep.eq(result);
    });

    it('should not have expected vaults when the list is not provided', async () => {
      const { list } = await prepareVaults();

      expect(await read()).deep.eq({
        total: 3,
        expected: [],
        disabled: [['mTBILL redemptionVault', constants.AddressZero]],
        outdated: [
          ['mTBILL depositVault', list],
          ['mFONE depositVaultUstb', address(1)],
        ],
      });
    });

    it('should read only vaults of the provided mToken', async () => {
      const { list } = await prepareVaults();

      expect(await read(list, 'mFONE')).deep.eq({
        total: 1,
        expected: [],
        disabled: [],
        outdated: [['mFONE depositVaultUstb', address(1)]],
      });
    });

    it('should fail: when one of the vaults cannot be read', async () => {
      const { list } = await prepareVaults();
      midasAddressesPerNetwork.hardhat!.mFONE!.depositVaultUstb = address(1000);

      await expect(readVaultsByState(hre, list)).to.be.rejected;
    });

    it('should fail: when there are no vaults', async () => {
      await expect(readVaultsByState(hre)).to.be.rejectedWith(
        'No vaults found',
      );

      await prepareVaults();
      await expect(
        readVaultsByState(hre, undefined, 'mBASIS'),
      ).to.be.rejectedWith('No vaults found');
    });
  });

  describe('assertSanctionsOracleIsHealthy', () => {
    const deployOracle = async () => {
      const [owner] = await hre.ethers.getSigners();
      const oracle = await new SanctionsListMock__factory(owner).deploy();
      await oracle.setSanctioned(KNOWN_SANCTIONED_ADDRESS, true);
      return { oracle };
    };

    it('should pass when oracle tells addresses apart', async () => {
      const { oracle } = await loadFixture(deployOracle);
      await assertSanctionsOracleIsHealthy(hre, oracle.address);
    });

    it('should fail: when oracle is not deployed', async () => {
      await expect(
        assertSanctionsOracleIsHealthy(hre, address(1000)),
      ).to.be.rejectedWith('is not deployed');
    });

    it('should fail: when sanctioned address is not flagged', async () => {
      const { oracle } = await loadFixture(deployOracle);
      await oracle.setSanctioned(KNOWN_SANCTIONED_ADDRESS, false);

      await expect(
        assertSanctionsOracleIsHealthy(hre, oracle.address),
      ).to.be.rejectedWith("doesn't flag");
    });

    it('should fail: when regular address is flagged', async () => {
      const { oracle } = await loadFixture(deployOracle);
      await oracle.setSanctioned(KNOWN_NOT_SANCTIONED_ADDRESS, true);

      await expect(
        assertSanctionsOracleIsHealthy(hre, oracle.address),
      ).to.be.rejectedWith('flags');
    });
  });
});
