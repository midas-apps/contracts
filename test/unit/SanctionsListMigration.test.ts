import { loadFixture } from '@nomicfoundation/hardhat-network-helpers';
import { expect } from 'chai';
import { constants } from 'ethers';
import hre from 'hardhat';

import { chainIds } from '../../config';
import {
  MidasAddresses,
  midasAddressesPerNetwork,
  sanctionListContracts,
} from '../../config/constants/addresses';
import {
  assertSanctionsOracleIsFresh,
  assertSanctionsOracleIsHealthy,
  formatVaultEntry,
  getDeploymentVaultEntries,
  getVaultEntries,
  getVaultSanctionsListState,
  KNOWN_NOT_SANCTIONED_ADDRESS,
  KNOWN_SANCTIONED_ADDRESS,
  readVaultSanctionsLists,
  REDSTONE_MAX_AGE_SECONDS,
} from '../../scripts/deploy/common/sanctions-list';
import { SanctionsListMock__factory } from '../../typechain-types';
import { defaultDeploy } from '../common/fixtures';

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

    it('getDeploymentVaultEntries should return only vaults of the selected deployment config', () => {
      const get = (config?: string) =>
        getDeploymentVaultEntries(addresses, 'mFONE', config).map(
          (v) => v.address,
        );
      expect(get()).deep.eq([address(9)]);
      expect(get('default')).deep.eq([address(9)]);
      expect(get('mfone-unloop')).deep.eq([address(11)]);
      expect(() => get('mglo-3f')).throw('is not available for mFONE');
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

  it('getVaultSanctionsListState', () => {
    const list = sanctionListContracts[chainIds.main]!;
    expect(getVaultSanctionsListState(list, list)).eq('expected');
    expect(getVaultSanctionsListState(list.toLowerCase(), list)).eq('expected');
    expect(getVaultSanctionsListState(address(1), list)).eq('outdated');
    expect(getVaultSanctionsListState(address(1), undefined)).eq('outdated');
    expect(getVaultSanctionsListState(constants.AddressZero, list)).eq(
      'disabled',
    );
    expect(getVaultSanctionsListState(constants.AddressZero, undefined)).eq(
      'disabled',
    );
  });

  it('assertSanctionsOracleIsFresh', () => {
    const now = 1_800_000_000;
    assertSanctionsOracleIsFresh(now, now);
    assertSanctionsOracleIsFresh(now - REDSTONE_MAX_AGE_SECONDS, now);
    expect(() =>
      assertSanctionsOracleIsFresh(now - REDSTONE_MAX_AGE_SECONDS - 1, now),
    ).throw('is stale');
    expect(() => assertSanctionsOracleIsFresh(0, now)).throw('is stale');
    expect(() => assertSanctionsOracleIsFresh(now * 1000, now)).throw(
      'is in the future',
    );
  });

  describe('readVaultSanctionsLists', () => {
    it('should read the list of each vault', async () => {
      const { depositVault, redemptionVault, mockedSanctionsList } =
        await loadFixture(defaultDeploy);

      const entries = getVaultEntries({
        mTBILL: {
          depositVault: depositVault.address,
          redemptionVault: redemptionVault.address,
        },
      });

      const result = await readVaultSanctionsLists(
        hre,
        entries,
        mockedSanctionsList.address,
      );

      expect(
        result.map((v) => [v.type, v.current, v.state]),
      ).to.have.deep.members([
        ['depositVault', mockedSanctionsList.address, 'expected'],
        ['redemptionVault', mockedSanctionsList.address, 'expected'],
      ]);
    });

    it('should fail: when one of the vaults cannot be read', async () => {
      const { depositVault } = await loadFixture(defaultDeploy);

      const entries = getVaultEntries({
        mTBILL: {
          depositVault: depositVault.address,
          redemptionVault: address(1000),
        },
      });

      await expect(readVaultSanctionsLists(hre, entries)).to.be.rejected;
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
