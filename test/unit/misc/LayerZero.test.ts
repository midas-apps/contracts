import { addressToBytes32, Options } from '@layerzerolabs/lz-v2-utilities';
import {
  loadFixture,
  setBalance,
} from '@nomicfoundation/hardhat-network-helpers';
import { expect } from 'chai';
import { constants, ethers } from 'ethers';
import { formatUnits, parseUnits } from 'ethers/lib/utils';
import hre from 'hardhat';

import {
  getLayerZeroEid,
  isNonEvmNetwork,
  NonEvmNetwork,
} from '../../../config';
import {
  getRateLimitNetworks,
  nonEvmOftAddresses,
} from '../../../config/misc/layerzero.config';
import {
  nonEvmAddressToBytes32,
  stellarAddressToBytes32,
} from '../../../helpers/layerzero/non-evm';
import { pickOAppExecutor } from '../../../helpers/layerzero/utils';
import {
  DeprecationRoute,
  getDeprecationChanges,
} from '../../../scripts/deploy/misc/layerzero/deprecate_Ofts';
import {
  MidasLzOFTAdapter__factory,
  MidasLzVaultComposerSyncTester,
} from '../../../typechain-types';
import { acErrors, blackList } from '../../common/ac.helpers';
import { approveBase18, mintToken } from '../../common/common.helpers';
import { setRoundData } from '../../common/data-feed.helpers';
import { deployProxyContract } from '../../common/deploy.helpers';
import { layerZeroFixture } from '../../common/fixtures';
import {
  depositAndSend,
  redeemAndSend,
  sendOft,
  sendOftLockBox,
  setRateLimitConfig,
} from '../../common/layerzero.helpers';
import {
  addPaymentTokenTest,
  setInstantFeeTest,
  setMinAmountTest,
} from '../../common/manageable-vault.helpers';
import { mint } from '../../common/mtoken.helpers';

describe('LayerZero', function () {
  describe('wiring executor', () => {
    const deployer = '0x00000000000000000000000000000000000000d1';
    const safe = '0x00000000000000000000000000000000000000a5';
    const otherSafe = '0x00000000000000000000000000000000000000b6';

    it('uses the configured owner while the deployer still owns the adapter', () => {
      expect(pickOAppExecutor(deployer, false, safe)).eq(safe);
    });

    it('uses the on-chain owner once the transfer is mined', () => {
      expect(pickOAppExecutor(safe, true, safe)).eq(safe);
    });

    it('keeps a contract owner even if the config names another one', () => {
      expect(pickOAppExecutor(safe, true, otherSafe)).eq(safe);
    });

    it('keeps the on-chain owner when the config has no owner', () => {
      expect(pickOAppExecutor(deployer, false, undefined)).eq(deployer);
    });

    it('compares addresses case-insensitively', () => {
      expect(pickOAppExecutor(safe.toUpperCase(), false, safe)).eq(
        safe.toUpperCase(),
      );
    });
  });

  describe('route deprecation', () => {
    const bn = ethers.BigNumber.from;
    const peer = ethers.utils.hexZeroPad('0x01', 32);
    const blockedLibrary = '0x0000000000000000000000000000000000000001';
    const active: DeprecationRoute = {
      label: 'main -> katana',
      expectedPeer: peer,
      peer,
      confirmedPeer: peer,
      limit: bn(100),
      confirmedLimit: bn(100),
      sendLibrary: constants.AddressZero,
      confirmedSendLibrary: constants.AddressZero,
      blockedLibrary,
      outbound: bn(19),
      confirmedOutbound: bn(19),
      lazyInbound: bn(19),
      pending: [],
    };
    const disabled = {
      ...active,
      limit: bn(0),
      confirmedLimit: bn(0),
      sendLibrary: blockedLibrary,
      confirmedSendLibrary: blockedLibrary,
    };

    it('requires confirmed shutdown and drain, preserves unused routes, and skips completed work', () => {
      expect(getDeprecationChanges(active, 'disable')).deep.eq([
        'rate',
        'block-send',
      ]);
      expect(getDeprecationChanges(disabled, 'disable')).deep.eq([]);
      expect(() => getDeprecationChanges(active, 'finalize')).to.throw(
        'disable',
      );
      expect(getDeprecationChanges(disabled, 'finalize')).deep.eq(['peer']);
      for (const overrides of [
        { confirmedLimit: bn(100) },
        { confirmedSendLibrary: constants.AddressZero },
        { outbound: bn(20) },
        { outbound: bn(20), confirmedOutbound: bn(20) },
        { pending: ['7'] },
      ])
        expect(() =>
          getDeprecationChanges({ ...disabled, ...overrides }, 'finalize'),
        ).to.throw();
      const unlinked = {
        ...disabled,
        peer: constants.HashZero,
        confirmedPeer: constants.HashZero,
      };
      expect(getDeprecationChanges(unlinked, 'verify')).deep.eq([]);
      expect(() =>
        getDeprecationChanges({ ...unlinked, confirmedPeer: peer }, 'verify'),
      ).to.throw('confirmed');
      // A leftover rate on an unselected, disconnected route is not a live link.
      expect(
        getDeprecationChanges(
          {
            ...active,
            peer: constants.HashZero,
            confirmedPeer: constants.HashZero,
          },
          'audit',
        ),
      ).deep.eq([]);
      expect(() => getDeprecationChanges(active, 'audit')).to.throw(
        'outside configured scope',
      );
    });

    it('prequeues only peer removals, retaining drain and unexpected-peer checks', () => {
      expect(getDeprecationChanges(active, 'queue-finalize')).deep.eq(['peer']);
      expect(() =>
        getDeprecationChanges({ ...active, pending: ['7'] }, 'queue-finalize'),
      ).to.throw('drained');
      expect(() =>
        getDeprecationChanges(
          { ...active, peer: ethers.utils.hexZeroPad('0x02', 32) },
          'queue-finalize',
        ),
      ).to.throw('unexpected peer');
    });

    it('reverts both send directions after unlinking without burning user funds', async () => {
      const fixture = await loadFixture(layerZeroFixture);
      const { owner, mTBILL, oftAdapterA, oftAdapterB, eidA, eidB } = fixture;
      await mint({ owner, tokenContract: mTBILL }, owner, parseUnits('100'));
      await oftAdapterA.setPeer(eidB, constants.HashZero);
      await oftAdapterB.setPeer(eidA, constants.HashZero);
      const balance = await mTBILL.balanceOf(owner.address);
      const supply = await mTBILL.totalSupply();
      for (const direction of ['A_TO_B', 'B_TO_A'] as const) {
        await sendOft(
          fixture,
          { direction },
          {
            revertCustomError: {
              contract: direction === 'A_TO_B' ? oftAdapterA : oftAdapterB,
              customErrorName: 'NoPeer',
            },
          },
        );
        expect(await mTBILL.balanceOf(owner.address)).eq(balance);
        expect(await mTBILL.totalSupply()).eq(supply);
      }
    });
  });
  describe('non-EVM networks', () => {
    // js-stellar-base strkey test vector
    const contractId =
      'CA3D5KRYM6CB7OWQ6TWYRR3Z4T7GNZLKERYNZGGA5SOAOPIFY6YQGAXE';
    const account = 'GA3D5KRYM6CB7OWQ6TWYRR3Z4T7GNZLKERYNZGGA5SOAOPIFY6YQHES5';
    const payload =
      '0x363eaa3867841fbad0f4ed88c779e4fe66e56a2470dc98c0ec9c073d05c7b103';

    it('converts stellar addresses to bytes32', () => {
      expect(stellarAddressToBytes32(contractId)).eq(payload);
      expect(stellarAddressToBytes32(account, { allowAccount: true })).eq(
        payload,
      );
      expect(
        nonEvmAddressToBytes32(getLayerZeroEid('stellarTestnet')!, contractId),
      ).eq(payload);
    });

    it('rejects invalid stellar addresses', () => {
      // an account is not a peer
      expect(() => stellarAddressToBytes32(account)).to.throw('contract id');
      expect(() =>
        stellarAddressToBytes32(contractId.slice(0, -1) + 'F'),
      ).to.throw('checksum');
      expect(() => stellarAddressToBytes32(contractId.slice(1))).to.throw(
        'Invalid stellar address',
      );
      expect(() => stellarAddressToBytes32(payload)).to.throw(
        'Invalid stellar address',
      );
      expect(() =>
        nonEvmAddressToBytes32(getLayerZeroEid('sepolia')!, contractId),
      ).to.throw('not supported');
    });

    it('has valid OFT addresses configured', () => {
      for (const [network, ofts] of Object.entries(nonEvmOftAddresses)) {
        const eid = getLayerZeroEid(network as NonEvmNetwork)!;
        for (const oft of Object.values(ofts)) {
          expect(nonEvmAddressToBytes32(eid, oft)).length(66);
        }
      }
    });

    it('rate limits non-EVM linked networks', () => {
      expect(isNonEvmNetwork('stellarTestnet')).eq(true);
      expect(isNonEvmNetwork('sepolia')).eq(false);

      expect(
        getRateLimitNetworks('sepolia', 'sepolia', ['stellarTestnet']),
      ).deep.eq(['stellarTestnet']);
      expect(
        getRateLimitNetworks('arbitrumSepolia', 'sepolia', [
          'arbitrumSepolia',
          'stellarTestnet',
        ]),
      ).deep.eq(['stellarTestnet', 'sepolia']);
      // only the hub is linked to the non-EVM network
      expect(
        getRateLimitNetworks(
          'arbitrumSepolia',
          'sepolia',
          ['arbitrumSepolia', 'stellarTestnet'],
          'direct-only',
        ),
      ).deep.eq(['sepolia']);
    });
  });

  describe('MidasLzMintBurnOFTAdapter', () => {
    it('deployment', async () => {
      const fixture = await loadFixture(layerZeroFixture);
      const {
        oftAdapterA,
        oftAdapterB,
        mTBILL,
        mockEndpointA,
        mockEndpointB,
        owner,
        eidA,
        eidB,
      } = fixture;

      expect(await oftAdapterA.decimalConversionRate()).to.equal(
        parseUnits('1', 9),
      );
      expect(await oftAdapterB.decimalConversionRate()).to.equal(
        parseUnits('1', 9),
      );
      expect(await oftAdapterA.sharedDecimals()).to.equal(9);
      expect(await oftAdapterB.sharedDecimals()).to.equal(9);
      expect(await oftAdapterA.token()).to.equal(mTBILL.address);
      expect(await oftAdapterB.token()).to.equal(mTBILL.address);
      expect(await oftAdapterA.endpoint()).to.equal(mockEndpointA.address);
      expect(await oftAdapterB.endpoint()).to.equal(mockEndpointB.address);
      expect(await oftAdapterA.owner()).to.equal(owner.address);
      expect(await oftAdapterB.owner()).to.equal(owner.address);
      const rateLimitA = await oftAdapterA.getRateLimit(eidB);
      expect(rateLimitA.limit).to.equal(parseUnits('1000000000', 18));
      expect(rateLimitA.window).to.equal(60);
      const rateLimitB = await oftAdapterB.getRateLimit(eidA);
      expect(rateLimitB.limit).to.equal(parseUnits('1000000000', 18));
      expect(rateLimitB.window).to.equal(60);
    });

    describe('send()', () => {
      it('Send mTBILL from A to B', async () => {
        const fixture = await loadFixture(layerZeroFixture);

        await mint(
          { owner: fixture.owner, tokenContract: fixture.mTBILL },
          fixture.owner,
          parseUnits('100', 18),
        );

        await sendOft(fixture, {});
      });

      it('Send mTBILL from B to A', async () => {
        const fixture = await loadFixture(layerZeroFixture);

        await mint(
          { owner: fixture.owner, tokenContract: fixture.mTBILL },
          fixture.owner,
          parseUnits('100', 18),
        );

        await sendOft(fixture, {});
      });

      it('when having dust on transfer because of decimal convertion (A to B)', async () => {
        const fixture = await loadFixture(layerZeroFixture);
        const { oftAdapterB, eidB, regularAccounts } = fixture;

        await mint(
          { owner: fixture.owner, tokenContract: fixture.mTBILL },
          fixture.owner,
          parseUnits('1000000', 18),
        );

        await sendOft(fixture, {
          amount: 10.1234567891234,
          recipient: regularAccounts[0].address,
        });
      });

      it('should fail: from A to B when A adapter does not have burner role', async () => {
        const fixture = await loadFixture(layerZeroFixture);
        const { oftAdapterA, eidB, accessControl, roles } = fixture;

        await accessControl.revokeRole(
          roles.tokenRoles.mTBILL.burner,
          oftAdapterA.address,
        );

        await mint(
          { owner: fixture.owner, tokenContract: fixture.mTBILL },
          fixture.owner,
          parseUnits('1000000', 18),
        );

        await sendOft(
          fixture,
          { amount: 1000000 },
          {
            revertCustomError: acErrors.WMAC_HASNT_PERMISSION(
              undefined,
              fixture.mTBILL,
            ),
          },
        );
      });

      it('should fail: from A to B when B adapter does not have minter role', async () => {
        const fixture = await loadFixture(layerZeroFixture);
        const { oftAdapterB, oftAdapterA, eidB, accessControl, roles } =
          fixture;

        await accessControl.revokeRole(
          roles.tokenRoles.mTBILL.minter,
          oftAdapterB.address,
        );

        await mint(
          { owner: fixture.owner, tokenContract: fixture.mTBILL },
          fixture.owner,
          parseUnits('1000000', 18),
        );

        await sendOft(fixture, { amount: 100 }, { revertOnDst: true });
      });

      it('should fail: from A to B when sender is blacklisted', async () => {
        const fixture = await loadFixture(layerZeroFixture);
        const { owner, regularAccounts, accessControl, mTBILL } = fixture;

        const blacklisted = regularAccounts[0];

        await mint(
          { owner, tokenContract: mTBILL },
          blacklisted,
          parseUnits('100', 18),
        );

        await blackList(
          { blacklistable: mTBILL, accessControl, owner },
          blacklisted,
        );

        await sendOft(
          fixture,
          { amount: 100 },
          {
            from: blacklisted,
            revertCustomError: acErrors.WMAC_BLACKLISTED(undefined, mTBILL),
          },
        );
      });

      it('should fail: send mTBILL from A to B with rate limit exceeded', async () => {
        const fixture = await loadFixture(layerZeroFixture);
        const { oftAdapterA, eidB } = fixture;

        await mint(
          { owner: fixture.owner, tokenContract: fixture.mTBILL },
          fixture.owner,
          parseUnits('1000000000', 18),
        );

        await setRateLimitConfig(
          { oftAdapter: oftAdapterA, owner: fixture.owner },
          { dstEid: eidB, limit: parseUnits('100'), window: 60 },
        );

        await sendOft(
          fixture,
          { amount: 101 },
          {
            revertCustomError: {
              contract: oftAdapterA,
              customErrorName: 'RateLimitExceeded',
            },
          },
        );
      });
    });

    describe('mint()', () => {
      it('should mint tokens when caller is the contract itself', async () => {
        const fixture = await loadFixture(layerZeroFixture);
        const { oftAdapterB, regularAccounts } = fixture;

        // await impersonateAccount(oftAdapterB.address);
        const impersonatedContract = await hre.ethers.getImpersonatedSigner(
          oftAdapterB.address,
        );

        await setBalance(oftAdapterB.address, parseUnits('100', 18));

        await expect(
          oftAdapterB
            .connect(impersonatedContract)
            .mint(regularAccounts[0].address, parseUnits('100', 18)),
        ).not.reverted;
      });

      it('should fail: when caller is not the contract itself', async () => {
        const fixture = await loadFixture(layerZeroFixture);
        const { oftAdapterB, regularAccounts } = fixture;

        await expect(
          oftAdapterB.mint(regularAccounts[0].address, parseUnits('100', 18)),
        ).revertedWithCustomError(oftAdapterB, 'SenderNotThis');
      });
    });

    describe('burn()', () => {
      it('should burn tokens when caller is the contract itself', async () => {
        const fixture = await loadFixture(layerZeroFixture);
        const { oftAdapterB, regularAccounts } = fixture;

        // await impersonateAccount(oftAdapterB.address);
        const impersonatedContract = await hre.ethers.getImpersonatedSigner(
          oftAdapterB.address,
        );

        await setBalance(oftAdapterB.address, parseUnits('100', 18));

        await mint(
          { owner: fixture.owner, tokenContract: fixture.mTBILL },
          regularAccounts[0].address,
          parseUnits('100', 18),
        );

        await expect(
          oftAdapterB
            .connect(impersonatedContract)
            .burn(regularAccounts[0].address, parseUnits('100', 18)),
        ).not.reverted;
      });

      it('should fail: when caller is not the contract itself', async () => {
        const fixture = await loadFixture(layerZeroFixture);
        const { oftAdapterB, regularAccounts } = fixture;

        await expect(
          oftAdapterB.burn(regularAccounts[0].address, parseUnits('100', 18)),
        ).revertedWithCustomError(oftAdapterB, 'SenderNotThis');
      });
    });

    describe('setRateLimits()', () => {
      it('should set rate limits', async () => {
        const fixture = await loadFixture(layerZeroFixture);
        const { oftAdapterB, eidB } = fixture;

        await oftAdapterB.setRateLimits([
          { dstEid: eidB, limit: parseUnits('100'), window: 60 },
        ]);
      });

      it('should fail: when call from non-owner', async () => {
        const fixture = await loadFixture(layerZeroFixture);
        const { oftAdapterB, regularAccounts } = fixture;

        await expect(
          oftAdapterB.connect(regularAccounts[0]).setRateLimits([]),
        ).revertedWith('Ownable: caller is not the owner');
      });

      it('should fail: when limit is greater than uint128 max', async () => {
        const fixture = await loadFixture(layerZeroFixture);
        const { oftAdapterB, eidB } = fixture;

        const maxLimit = constants.MaxUint256.shr(128);

        await expect(
          oftAdapterB.setRateLimits([
            { dstEid: eidB, limit: maxLimit.add(1), window: 60 },
          ]),
        )
          .revertedWithCustomError(oftAdapterB, 'RateLimitTooHigh')
          .withArgs(maxLimit.add(1));

        await expect(
          oftAdapterB.setRateLimits([
            { dstEid: eidB, limit: maxLimit, window: 60 },
          ]),
        ).not.reverted;
      });

      it('when call with empty rate limit configs without changing anything', async () => {
        const fixture = await loadFixture(layerZeroFixture);
        const { oftAdapterB, regularAccounts, eidA } = fixture;

        await expect(oftAdapterB.setRateLimits([])).not.reverted;
        const rateLimit = await oftAdapterB.getRateLimit(eidA);
        expect(rateLimit.limit).to.equal(parseUnits('1000000000', 18));
        expect(rateLimit.window).to.equal(60);
      });
    });
  });

  describe('MidasLzOFT', () => {
    it('deployment', async () => {
      const fixture = await loadFixture(layerZeroFixture);
      const { pTokenLzOft, owner, mockEndpointB } = fixture;

      expect(await pTokenLzOft.decimals()).to.equal(18);
      expect(await pTokenLzOft.sharedDecimals()).to.equal(9);
      expect(await pTokenLzOft.decimalConversionRate()).to.equal(
        parseUnits('1', 9),
      );
      expect(await pTokenLzOft.name()).to.equal('LZ Payment Token OFT');
      expect(await pTokenLzOft.symbol()).to.equal('PTOFT');
      expect(await pTokenLzOft.owner()).to.equal(owner.address);
      expect(await pTokenLzOft.endpoint()).to.equal(mockEndpointB.address);
      expect(await pTokenLzOft.token()).to.equal(pTokenLzOft.address);
    });

    describe('send()', () => {
      it('Send PTOFT from B to A', async () => {
        const fixture = await loadFixture(layerZeroFixture);

        await mintToken(fixture.stableCoins.usdt, fixture.owner, 100);

        await approveBase18(
          fixture.owner,
          fixture.stableCoins.usdt,
          fixture.pTokenLzOftAdapter,
          100,
        );

        await sendOftLockBox(
          { ...fixture, pToken: fixture.stableCoins.usdt },
          { direction: 'A_TO_B' },
        );

        await sendOftLockBox(
          { ...fixture, pToken: fixture.stableCoins.usdt },
          { direction: 'B_TO_A' },
        );
      });
    });
  });

  describe('MidasLzOFTAdapter', () => {
    it('deployment', async () => {
      const fixture = await loadFixture(layerZeroFixture);
      const { pTokenLzOftAdapter, owner, mockEndpointA, stableCoins } = fixture;

      expect(await pTokenLzOftAdapter.sharedDecimals()).to.equal(9);
      expect(await pTokenLzOftAdapter.decimalConversionRate()).to.equal(
        parseUnits('1', 9),
      );
      expect(await pTokenLzOftAdapter.owner()).to.equal(owner.address);
      expect(await pTokenLzOftAdapter.endpoint()).to.equal(
        mockEndpointA.address,
      );
      expect(await pTokenLzOftAdapter.token()).to.equal(
        stableCoins.usdt.address,
      );
    });

    describe('send()', () => {
      it('Send from A to B', async () => {
        const fixture = await loadFixture(layerZeroFixture);

        await mintToken(fixture.stableCoins.usdt, fixture.owner, 100);

        await approveBase18(
          fixture.owner,
          fixture.stableCoins.usdt,
          fixture.pTokenLzOftAdapter,
          100,
        );
        await sendOftLockBox(
          { ...fixture, pToken: fixture.stableCoins.usdt },
          { direction: 'A_TO_B' },
        );
      });
    });
  });

  describe('MidasLzVaultComposerSync', () => {
    it('deployment', async () => {
      const fixture = await loadFixture(layerZeroFixture);
      const {
        composer,
        depositVault,
        redemptionVault,
        pTokenLzOftAdapter,
        oftAdapterA,
        stableCoins,
        mTBILL,
      } = fixture;

      expect(await composer.depositVault()).to.equal(depositVault.address);
      expect(await composer.redemptionVault()).to.equal(
        redemptionVault.address,
      );
      expect(await composer.paymentTokenOft()).to.equal(
        pTokenLzOftAdapter.address,
      );
      expect(await composer.mTokenOft()).to.equal(oftAdapterA.address);
      expect(await composer.mTokenErc20()).to.equal(mTBILL.address);
      expect(await composer.paymentTokenErc20()).to.equal(
        stableCoins.usdt.address,
      );

      expect(await composer.paymentTokenDecimals()).to.equal(
        await stableCoins.usdt.decimals(),
      );
      expect(
        await stableCoins.usdt.allowance(
          composer.address,
          pTokenLzOftAdapter.address,
        ),
      ).to.equal(constants.MaxUint256);
      expect(
        await stableCoins.usdt.allowance(
          composer.address,
          depositVault.address,
        ),
      ).to.equal(constants.MaxUint256);
      expect(
        await mTBILL.allowance(composer.address, redemptionVault.address),
      ).to.equal(constants.MaxUint256);
    });

    describe('depositAndSend', () => {
      it('should deposit and send mTBILL from A to A', async () => {
        const fixture = await loadFixture(layerZeroFixture);
        const { composer, depositVault, stableCoins, owner, dataFeed } =
          fixture;

        await addPaymentTokenTest(
          { vault: depositVault, owner },
          stableCoins.usdt,
          dataFeed.address,
          0,
          true,
        );

        await setMinAmountTest({ vault: depositVault, owner }, 0);

        await mintToken(stableCoins.usdt, fixture.owner, 100);
        await approveBase18(fixture.owner, stableCoins.usdt, composer, 100);

        await depositAndSend(fixture, {
          amount: 100,
        });
      });

      it('should deposit and send mTBILL from A to B', async () => {
        const fixture = await loadFixture(layerZeroFixture);
        const { composer, depositVault, stableCoins, owner, dataFeed } =
          fixture;

        await addPaymentTokenTest(
          { vault: depositVault, owner },
          stableCoins.usdt,
          dataFeed.address,
          0,
          true,
        );

        await setMinAmountTest({ vault: depositVault, owner }, 0);

        await mintToken(stableCoins.usdt, fixture.owner, 100);
        await approveBase18(fixture.owner, stableCoins.usdt, composer, 100);

        await depositAndSend(fixture, {
          amount: 100,
          direction: 'A_TO_B',
        });
      });

      it('should deposit and send mTBILL from B to A', async () => {
        const fixture = await loadFixture(layerZeroFixture);
        const {
          depositVault,
          stableCoins,
          owner,
          dataFeed,
          pTokenLzOftAdapter,
        } = fixture;

        await addPaymentTokenTest(
          { vault: depositVault, owner },
          stableCoins.usdt,
          dataFeed.address,
          0,
          true,
        );

        await setMinAmountTest({ vault: depositVault, owner }, 0);

        await mintToken(stableCoins.usdt, fixture.owner, 100);
        await approveBase18(
          fixture.owner,
          stableCoins.usdt,
          pTokenLzOftAdapter,
          100,
        );

        await sendOftLockBox(
          { ...fixture, pToken: stableCoins.usdt },
          { direction: 'A_TO_B' },
        );

        await depositAndSend(fixture, {
          amount: 100,
          direction: 'B_TO_A',
        });
      });

      it('should deposit and send mTBILL from B to B', async () => {
        const fixture = await loadFixture(layerZeroFixture);
        const {
          depositVault,
          stableCoins,
          owner,
          dataFeed,
          pTokenLzOftAdapter,
        } = fixture;

        await addPaymentTokenTest(
          { vault: depositVault, owner },
          stableCoins.usdt,
          dataFeed.address,
          0,
          true,
        );

        await setMinAmountTest({ vault: depositVault, owner }, 0);

        await mintToken(stableCoins.usdt, fixture.owner, 100);
        await approveBase18(
          fixture.owner,
          stableCoins.usdt,
          pTokenLzOftAdapter,
          100,
        );

        await sendOftLockBox(
          { ...fixture, pToken: stableCoins.usdt },
          { direction: 'A_TO_B' },
        );

        await depositAndSend(fixture, {
          amount: 100,
          direction: 'B_TO_B',
        });
      });

      it('should deposit and send mTBILL from B to B when referrerId is provided', async () => {
        const fixture = await loadFixture(layerZeroFixture);
        const {
          depositVault,
          stableCoins,
          owner,
          dataFeed,
          pTokenLzOftAdapter,
        } = fixture;

        await addPaymentTokenTest(
          { vault: depositVault, owner },
          stableCoins.usdt,
          dataFeed.address,
          0,
          true,
        );

        await setMinAmountTest({ vault: depositVault, owner }, 0);

        await mintToken(stableCoins.usdt, fixture.owner, 100);
        await approveBase18(
          fixture.owner,
          stableCoins.usdt,
          pTokenLzOftAdapter,
          100,
        );

        await sendOftLockBox(
          { ...fixture, pToken: stableCoins.usdt },
          { direction: 'A_TO_B' },
        );

        await depositAndSend(fixture, {
          amount: 100,
          direction: 'B_TO_B',
          referrerId: ethers.utils.solidityKeccak256(
            ['string'],
            ['TEST_REFERRER_ID'],
          ),
        });
      });

      it('should refund when calling B to B and minAmountLD is lower then amountWoDust', async () => {
        const fixture = await loadFixture(layerZeroFixture);
        const {
          depositVault,
          stableCoins,
          owner,
          dataFeed,
          pTokenLzOftAdapter,
        } = fixture;

        await addPaymentTokenTest(
          { vault: depositVault, owner },
          stableCoins.usdt,
          dataFeed.address,
          0,
          true,
        );

        await setMinAmountTest({ vault: depositVault, owner }, 0);

        await mintToken(stableCoins.usdt, fixture.owner, 100);
        await approveBase18(
          fixture.owner,
          stableCoins.usdt,
          pTokenLzOftAdapter,
          100,
        );

        await sendOftLockBox(
          { ...fixture, pToken: stableCoins.usdt },
          { direction: 'A_TO_B' },
        );

        await depositAndSend(
          fixture,
          {
            amount: 99.1234567891234,
            direction: 'B_TO_B',
            minAmountLD: parseUnits('19.626444444222', 18),
          },
          {
            refundOnDst: true,
          },
        );
      });

      it('when OFT amount is less then SD limit that leads to 0 value oft transfer', async () => {
        const fixture = await loadFixture(layerZeroFixture);
        const { composer, depositVault, stableCoins, owner, dataFeed } =
          fixture;

        await addPaymentTokenTest(
          { vault: depositVault, owner },
          stableCoins.usdt,
          dataFeed.address,
          0,
          true,
        );

        await setMinAmountTest({ vault: depositVault, owner }, 0);

        await mintToken(stableCoins.usdt, fixture.owner, 100);
        await approveBase18(fixture.owner, stableCoins.usdt, composer, 100);

        await depositAndSend(
          fixture,
          {
            amount: +formatUnits('1', 9),
            direction: 'A_TO_B',
            minAmountLD: 0,
          },
          {
            expectedMintAmountWoDust: 0,
          },
        );
      });

      it('should refund when calling B to B', async () => {
        const fixture = await loadFixture(layerZeroFixture);
        const {
          depositVault,
          stableCoins,
          owner,
          dataFeed,
          pTokenLzOftAdapter,
          composer,
        } = fixture;

        await addPaymentTokenTest(
          { vault: depositVault, owner },
          stableCoins.usdt,
          dataFeed.address,
          0,
          true,
        );

        await setMinAmountTest({ vault: depositVault, owner }, 0);

        await mintToken(stableCoins.usdt, fixture.owner, 100);
        await approveBase18(
          fixture.owner,
          stableCoins.usdt,
          pTokenLzOftAdapter,
          100,
        );

        await sendOftLockBox(
          { ...fixture, pToken: stableCoins.usdt },
          { direction: 'A_TO_B' },
        );

        await composer.setHandleComposeType(2);

        await depositAndSend(
          fixture,
          {
            amount: 100,
            direction: 'B_TO_B',
          },
          {
            refundOnDst: true,
          },
        );
      });

      it('should refund when calling B to A', async () => {
        const fixture = await loadFixture(layerZeroFixture);
        const {
          depositVault,
          stableCoins,
          owner,
          dataFeed,
          pTokenLzOftAdapter,
          composer,
        } = fixture;

        await addPaymentTokenTest(
          { vault: depositVault, owner },
          stableCoins.usdt,
          dataFeed.address,
          0,
          true,
        );

        await setMinAmountTest({ vault: depositVault, owner }, 0);

        await mintToken(stableCoins.usdt, fixture.owner, 100);
        await approveBase18(
          fixture.owner,
          stableCoins.usdt,
          pTokenLzOftAdapter,
          100,
        );

        await sendOftLockBox(
          { ...fixture, pToken: stableCoins.usdt },
          { direction: 'A_TO_B' },
        );

        await composer.setHandleComposeType(2);

        await depositAndSend(
          fixture,
          {
            amount: 100,
            direction: 'B_TO_A',
          },
          {
            refundOnDst: true,
          },
        );
      });

      it('should fail: deposit and send mTBILL from A to A when msg.value is not 0', async () => {
        const fixture = await loadFixture(layerZeroFixture);
        const { composer, depositVault, stableCoins, owner, dataFeed } =
          fixture;

        await addPaymentTokenTest(
          { vault: depositVault, owner },
          stableCoins.usdt,
          dataFeed.address,
          0,
          true,
        );

        await setMinAmountTest({ vault: depositVault, owner }, 0);

        await mintToken(stableCoins.usdt, fixture.owner, 100);
        await approveBase18(fixture.owner, stableCoins.usdt, composer, 100);

        await depositAndSend(
          fixture,
          {
            amount: 100,
            direction: 'A_TO_A',
          },
          {
            overrideValue: '1',
            revertCustomError: {
              contract: composer,
              customErrorName: 'NoMsgValueExpected',
            },
          },
        );
      });

      it('should fail: deposit and send mTBILL from A to B when B does not have minter role', async () => {
        const fixture = await loadFixture(layerZeroFixture);
        const {
          composer,
          depositVault,
          stableCoins,
          owner,
          dataFeed,
          accessControl,
          roles,
          oftAdapterB,
        } = fixture;

        await addPaymentTokenTest(
          { vault: depositVault, owner },
          stableCoins.usdt,
          dataFeed.address,
          0,
          true,
        );

        await setMinAmountTest({ vault: depositVault, owner }, 0);

        await mintToken(stableCoins.usdt, fixture.owner, 100);
        await approveBase18(fixture.owner, stableCoins.usdt, composer, 100);
        await accessControl.revokeRole(
          roles.tokenRoles.mTBILL.minter,
          oftAdapterB.address,
        );

        await depositAndSend(
          fixture,
          {
            amount: 100,
            direction: 'A_TO_B',
          },
          {
            revertOnDst: true,
          },
        );
      });

      it('should deposit when referrerId is provided', async () => {
        const fixture = await loadFixture(layerZeroFixture);
        const { composer, depositVault, stableCoins, owner, dataFeed } =
          fixture;

        await addPaymentTokenTest(
          { vault: depositVault, owner },
          stableCoins.usdt,
          dataFeed.address,
          0,
          true,
        );

        await setMinAmountTest({ vault: depositVault, owner }, 0);

        await mintToken(stableCoins.usdt, fixture.owner, 100);
        await approveBase18(fixture.owner, stableCoins.usdt, composer, 100);

        await depositAndSend(fixture, {
          amount: 100,
          direction: 'A_TO_B',
          referrerId: ethers.utils.solidityKeccak256(
            ['string'],
            ['TEST_REFERRER_ID'],
          ),
        });
      });

      it('should fail: when minAmountLD worked for sippage but then oft send fails because of the truncation', async () => {
        const fixture = await loadFixture(layerZeroFixture);
        const {
          composer,
          depositVault,
          stableCoins,
          owner,
          dataFeed,
          oftAdapterA,
        } = fixture;

        await addPaymentTokenTest(
          { vault: depositVault, owner },
          stableCoins.usdt,
          dataFeed.address,
          0,
          true,
        );

        await setMinAmountTest({ vault: depositVault, owner }, 0);

        await mintToken(stableCoins.usdt, fixture.owner, 100);
        await approveBase18(fixture.owner, stableCoins.usdt, composer, 100);

        await depositAndSend(
          fixture,
          {
            amount: 99.1234567891234,
            direction: 'A_TO_B',
            minAmountLD: parseUnits('19.6264444441', 18),
          },
          {
            revertCustomError: {
              contract: oftAdapterA,
              customErrorName: 'SlippageExceeded',
            },
          },
        );
      });
    });

    describe('redeemAndSend', () => {
      it('should redeem and send USDT from A to A', async () => {
        const fixture = await loadFixture(layerZeroFixture);
        const {
          composer,
          redemptionVault,
          mTBILL,
          stableCoins,
          owner,
          dataFeed,
        } = fixture;

        await addPaymentTokenTest(
          { vault: redemptionVault, owner },
          stableCoins.usdt,
          dataFeed.address,
          0,
          true,
        );

        await setMinAmountTest({ vault: redemptionVault, owner }, 0);

        await mintToken(mTBILL, fixture.owner, 100);
        await mintToken(stableCoins.usdt, redemptionVault, 10000);
        await approveBase18(fixture.owner, mTBILL, composer, 100);
        await setInstantFeeTest({ vault: redemptionVault, owner }, 0);

        await redeemAndSend(fixture, {
          amount: 100,
        });
      });

      it('should redeem and send USDT from A to B', async () => {
        const fixture = await loadFixture(layerZeroFixture);
        const {
          composer,
          redemptionVault,
          mTBILL,
          stableCoins,
          owner,
          dataFeed,
        } = fixture;

        await addPaymentTokenTest(
          { vault: redemptionVault, owner },
          stableCoins.usdt,
          dataFeed.address,
          0,
          true,
        );

        await setMinAmountTest({ vault: redemptionVault, owner }, 0);
        await setInstantFeeTest({ vault: redemptionVault, owner }, 0);

        await mintToken(mTBILL, fixture.owner, 100);
        await mintToken(stableCoins.usdt, redemptionVault, 10000);
        await approveBase18(fixture.owner, mTBILL, composer, 100);

        await redeemAndSend(fixture, {
          amount: 100,
          direction: 'A_TO_B',
        });
      });

      it('should redeem and send USDT from B to A', async () => {
        const fixture = await loadFixture(layerZeroFixture);
        const {
          composer,
          redemptionVault,
          mTBILL,
          stableCoins,
          owner,
          dataFeed,
        } = fixture;

        await addPaymentTokenTest(
          { vault: redemptionVault, owner },
          stableCoins.usdt,
          dataFeed.address,
          0,
          true,
        );

        await setMinAmountTest({ vault: redemptionVault, owner }, 0);
        await setInstantFeeTest({ vault: redemptionVault, owner }, 0);

        await mintToken(mTBILL, fixture.owner, 100);
        await mintToken(stableCoins.usdt, redemptionVault, 10000);

        await redeemAndSend(fixture, {
          amount: 100,
          direction: 'B_TO_A',
        });
      });

      it('should redeem and send USDT from B to B', async () => {
        const fixture = await loadFixture(layerZeroFixture);
        const {
          composer,
          redemptionVault,
          mTBILL,
          stableCoins,
          owner,
          dataFeed,
        } = fixture;

        await addPaymentTokenTest(
          { vault: redemptionVault, owner },
          stableCoins.usdt,
          dataFeed.address,
          0,
          true,
        );

        await setMinAmountTest({ vault: redemptionVault, owner }, 0);
        await setInstantFeeTest({ vault: redemptionVault, owner }, 0);

        await mintToken(mTBILL, fixture.owner, 100);
        await mintToken(stableCoins.usdt, redemptionVault, 10000);

        await redeemAndSend(fixture, {
          amount: 100,
          direction: 'B_TO_B',
        });
      });

      it('should refund when calling B to B', async () => {
        const fixture = await loadFixture(layerZeroFixture);
        const {
          composer,
          redemptionVault,
          mTBILL,
          stableCoins,
          owner,
          dataFeed,
        } = fixture;

        await addPaymentTokenTest(
          { vault: redemptionVault, owner },
          stableCoins.usdt,
          dataFeed.address,
          0,
          true,
        );

        await setMinAmountTest({ vault: redemptionVault, owner }, 0);
        await setInstantFeeTest({ vault: redemptionVault, owner }, 0);

        await mintToken(mTBILL, fixture.owner, 100);
        await mintToken(stableCoins.usdt, redemptionVault, 10000);

        await composer.setHandleComposeType(2);

        await redeemAndSend(
          fixture,
          {
            amount: 100,
            direction: 'B_TO_B',
          },
          {
            refundOnDst: true,
          },
        );
      });

      it('should refund when calling B to A', async () => {
        const fixture = await loadFixture(layerZeroFixture);
        const {
          composer,
          redemptionVault,
          mTBILL,
          stableCoins,
          owner,
          dataFeed,
        } = fixture;

        await addPaymentTokenTest(
          { vault: redemptionVault, owner },
          stableCoins.usdt,
          dataFeed.address,
          0,
          true,
        );

        await setMinAmountTest({ vault: redemptionVault, owner }, 0);
        await setInstantFeeTest({ vault: redemptionVault, owner }, 0);

        await mintToken(mTBILL, fixture.owner, 100);
        await mintToken(stableCoins.usdt, redemptionVault, 10000);

        await composer.setHandleComposeType(2);

        await redeemAndSend(
          fixture,
          {
            amount: 100,
            direction: 'B_TO_A',
          },
          {
            refundOnDst: true,
          },
        );
      });

      it('should fail: redeem and send USDT from A to A when msg.value is not 0', async () => {
        const fixture = await loadFixture(layerZeroFixture);
        const {
          composer,
          redemptionVault,
          mTBILL,
          stableCoins,
          owner,
          dataFeed,
        } = fixture;

        await addPaymentTokenTest(
          { vault: redemptionVault, owner },
          stableCoins.usdt,
          dataFeed.address,
          0,
          true,
        );

        await setMinAmountTest({ vault: redemptionVault, owner }, 0);
        await setInstantFeeTest({ vault: redemptionVault, owner }, 0);

        await mintToken(mTBILL, fixture.owner, 100);
        await mintToken(stableCoins.usdt, redemptionVault, 10000);
        await approveBase18(fixture.owner, mTBILL, composer, 100);

        await redeemAndSend(
          fixture,
          {
            amount: 100,
            direction: 'A_TO_A',
          },
          {
            overrideValue: '1',
            revertCustomError: {
              contract: composer,
              customErrorName: 'NoMsgValueExpected',
            },
          },
        );
      });
    });

    describe('handleCompose()', () => {
      it('should fail: when caller is not self', async () => {
        const fixture = await loadFixture(layerZeroFixture);
        const { composer, owner, oftAdapterA } = fixture;

        await expect(
          composer.handleCompose(owner.address, constants.HashZero, '0x', 0),
        ).revertedWithCustomError(composer, 'OnlySelf');
      });
    });

    describe('lzCompose()', () => {
      it('should fail: when caller is not the endpoint', async () => {
        const fixture = await loadFixture(layerZeroFixture);
        const { composer, owner } = fixture;

        await expect(
          composer.lzCompose(
            owner.address,
            constants.HashZero,
            '0x',
            owner.address,
            '0x',
          ),
        ).revertedWithCustomError(composer, 'OnlyEndpoint');
      });

      it('should fail: when caller is not the pToken OFT or mToken OFT', async () => {
        const fixture = await loadFixture(layerZeroFixture);
        const { composer, owner, mockEndpointA } = fixture;

        const endpointSigner = await hre.ethers.getImpersonatedSigner(
          mockEndpointA.address,
        );
        await setBalance(endpointSigner.address, parseUnits('100', 18));

        await expect(
          composer
            .connect(endpointSigner)
            .lzCompose(
              owner.address,
              constants.HashZero,
              '0x',
              owner.address,
              '0x',
            ),
        ).revertedWithCustomError(composer, 'OnlyValidComposeCaller');
      });

      it('should fail: when insufficient native error is throwns', async () => {
        const fixture = await loadFixture(layerZeroFixture);
        const { composer, owner, mockEndpointA, oftAdapterA, eidA } = fixture;

        const endpointSigner = await hre.ethers.getImpersonatedSigner(
          mockEndpointA.address,
        );
        await setBalance(endpointSigner.address, parseUnits('100', 18));

        const composeMsg = ethers.utils.defaultAbiCoder.encode(
          [
            'tuple(uint32,bytes32,uint256,uint256,bytes,bytes,bytes)',
            'uint256',
          ],
          [
            [
              eidA,
              addressToBytes32(owner.address),
              parseUnits('100'),
              0,
              Options.newOptions().toHex(),
              '0x',
              '0x',
            ],
            0,
          ],
        );

        await composer.setHandleComposeType(1);
        await expect(
          composer
            .connect(endpointSigner)
            .lzCompose(
              oftAdapterA.address,
              constants.HashZero,
              composeMsg,
              owner.address,
              '0x',
            ),
        ).revertedWithCustomError(composer, 'InsufficientMsgValue');
      });

      it('when error is thrown, should perform the refund for redeem operation', async () => {
        const fixture = await loadFixture(layerZeroFixture);
        const {
          composer,
          owner,
          mockEndpointA,
          oftAdapterA,
          mTBILL,
          eidA,
          eidB,
        } = fixture;

        const endpointSigner = await hre.ethers.getImpersonatedSigner(
          mockEndpointA.address,
        );
        await setBalance(endpointSigner.address, parseUnits('100', 18));
        await mintToken(mTBILL, composer, 100);

        const composeMsg = ethers.utils.defaultAbiCoder.encode(
          [
            'tuple(uint32,bytes32,uint256,uint256,bytes,bytes,bytes)',
            'uint256',
            'bytes',
          ],
          [
            [
              eidB,
              addressToBytes32(owner.address),
              parseUnits('100'),
              0,
              Options.newOptions().toHex(),
              '0x',
              '0x',
            ],
            0,
            '0x',
          ],
        );

        const composeMsgHeader = ethers.utils.solidityPack(
          ['uint64', 'uint32', 'uint256', 'bytes32'],
          [1, eidB, parseUnits('100'), addressToBytes32(owner.address)],
        );

        const composeMsgWithHeader = composeMsgHeader.concat(
          composeMsg.replace('0x', ''),
        );

        await composer.setHandleComposeType(2);

        const lzParams = {
          amountLD: parseUnits('100'),
          composeMsg: '0x',
          dstEid: eidB,
          extraOptions: Options.newOptions().toHex(),
          minAmountLD: 0,
          oftCmd: '0x',
          to: addressToBytes32(owner.address),
        };

        // Fetching the native fee for the token send operation
        const { nativeFee } = await oftAdapterA
          .quoteSend(lzParams, false)
          .catch((_) => {
            return { nativeFee: parseUnits('0.1', 18), lzTokenFee: 0 };
          });

        await composer
          .connect(endpointSigner)
          .lzCompose(
            oftAdapterA.address,
            constants.HashZero,
            composeMsgWithHeader,
            owner.address,
            '0x',
            {
              value: nativeFee,
            },
          );
        expect(await mTBILL.balanceOf(owner.address)).eq(parseUnits('100'));
      });

      it('when error is thrown, should perform the refund for deposit operation', async () => {
        const fixture = await loadFixture(layerZeroFixture);
        const {
          composer,
          owner,
          mockEndpointA,
          pTokenLzOftAdapter,
          stableCoins,
          eidA,
          eidB,
          pTokenLzOft,
        } = fixture;

        const endpointSigner = await hre.ethers.getImpersonatedSigner(
          mockEndpointA.address,
        );
        await setBalance(endpointSigner.address, parseUnits('100', 18));
        await mintToken(stableCoins.usdt, composer, 100);

        const composeMsg = ethers.utils.defaultAbiCoder.encode(
          [
            'tuple(uint32,bytes32,uint256,uint256,bytes,bytes,bytes)',
            'uint256',
            'bytes',
          ],
          [
            [
              eidA,
              addressToBytes32(owner.address),
              parseUnits('100'),
              0,
              Options.newOptions().toHex(),
              '0x',
              '0x',
            ],
            0,
            '0x',
          ],
        );

        const composeMsgHeader = ethers.utils.solidityPack(
          ['uint64', 'uint32', 'uint256', 'bytes32'],
          [1, eidB, parseUnits('100'), addressToBytes32(owner.address)],
        );

        const composeMsgWithHeader = composeMsgHeader.concat(
          composeMsg.replace('0x', ''),
        );

        await composer.setHandleComposeType(2);

        const lzParams = {
          amountLD: parseUnits('100'),
          composeMsg: '0x',
          dstEid: eidB,
          extraOptions: Options.newOptions()
            .addExecutorLzReceiveOption(600_000, 0)
            .toHex(),
          minAmountLD: 0,
          oftCmd: '0x',
          to: addressToBytes32(owner.address),
        };

        // Fetching the native fee for the token send operation
        const { nativeFee } = await pTokenLzOftAdapter
          .quoteSend(lzParams, false)
          .catch((_) => {
            console.log('error', _);
            return { nativeFee: parseUnits('0.1', 18), lzTokenFee: 0 };
          });

        await expect(
          composer
            .connect(endpointSigner)
            .lzCompose(
              pTokenLzOftAdapter.address,
              constants.HashZero,
              composeMsgWithHeader,
              owner.address,
              '0x',
              {
                value: nativeFee,
              },
            ),
        ).not.reverted;
        expect(await pTokenLzOft.balanceOf(owner.address)).eq(
          parseUnits('100', 18),
        );
      });

      it('when msg.value is sent for the same chain deposit, should deposit instead of refund', async () => {
        const fixture = await loadFixture(layerZeroFixture);
        const {
          composer,
          owner,
          mockEndpointA,
          pTokenLzOftAdapter,
          depositVault,
          dataFeed,
          stableCoins,
          mTBILL,
          eidA,
          eidB,
          pTokenLzOft,
        } = fixture;

        await addPaymentTokenTest(
          { vault: depositVault, owner },
          stableCoins.usdt,
          dataFeed.address,
          0,
          true,
        );
        await setMinAmountTest({ vault: depositVault, owner }, 0);

        const endpointSigner = await hre.ethers.getImpersonatedSigner(
          mockEndpointA.address,
        );
        await setBalance(endpointSigner.address, parseUnits('100', 18));
        await mintToken(stableCoins.usdt, composer, 100);

        const composeMsg = ethers.utils.defaultAbiCoder.encode(
          [
            'tuple(uint32,bytes32,uint256,uint256,bytes,bytes,bytes)',
            'uint256',
            'bytes',
          ],
          [
            [
              eidA,
              addressToBytes32(owner.address),
              parseUnits('100'),
              0,
              Options.newOptions().toHex(),
              '0x',
              '0x',
            ],
            0,
            '0x',
          ],
        );

        const composeMsgHeader = ethers.utils.solidityPack(
          ['uint64', 'uint32', 'uint256', 'bytes32'],
          [1, eidB, parseUnits('100'), addressToBytes32(owner.address)],
        );

        const composeMsgWithHeader = composeMsgHeader.concat(
          composeMsg.replace('0x', ''),
        );

        // fee that would be enough to refund the tokens back to B
        const { nativeFee } = await pTokenLzOftAdapter.quoteSend(
          {
            amountLD: parseUnits('100'),
            composeMsg: '0x',
            dstEid: eidB,
            extraOptions: Options.newOptions()
              .addExecutorLzReceiveOption(600_000, 0)
              .toHex(),
            minAmountLD: 0,
            oftCmd: '0x',
            to: addressToBytes32(owner.address),
          },
          false,
        );

        const balanceBefore = await mTBILL.balanceOf(owner.address);

        const tx = composer
          .connect(endpointSigner)
          .lzCompose(
            pTokenLzOftAdapter.address,
            constants.HashZero,
            composeMsgWithHeader,
            owner.address,
            '0x',
            {
              value: nativeFee,
            },
          );

        await expect(tx).to.emit(composer, 'Sent');
        await expect(tx).not.to.emit(composer, 'Refunded');

        expect(await mTBILL.balanceOf(owner.address)).gt(balanceBefore);
        expect(await pTokenLzOft.balanceOf(owner.address)).eq(0);
      });
    });

    describe('_balanceOf', () => {
      it('balance of this when mToken address passed', async () => {
        const fixture = await loadFixture(layerZeroFixture);
        const { mTBILL, composer } = fixture;

        await mintToken(mTBILL, composer, 100);

        expect(
          await composer.balanceOfPublic(mTBILL.address, composer.address),
        ).eq(parseUnits('100'));
      });

      it('balance of this when stable address passed', async () => {
        const fixture = await loadFixture(layerZeroFixture);
        const { stableCoins, composer } = fixture;

        await mintToken(stableCoins.usdt, composer, 100);

        expect(
          await composer.balanceOfPublic(
            stableCoins.usdt.address,
            composer.address,
          ),
        ).eq(parseUnits('100'));
      });

      it('balance of another address when stable address passed', async () => {
        const fixture = await loadFixture(layerZeroFixture);
        const { stableCoins, composer, owner } = fixture;

        await mintToken(stableCoins.usdt, owner, 100);

        expect(
          await composer.balanceOfPublic(
            stableCoins.usdt.address,
            owner.address,
          ),
        ).eq(parseUnits('100'));
      });
    });

    describe('_parseDepositExtraOptions', () => {
      it('when referrer id is provided', async () => {
        const fixture = await loadFixture(layerZeroFixture);
        const { composer } = fixture;

        const referrerId = ethers.utils.solidityKeccak256(
          ['string'],
          ['TEST_REFERRER_ID'],
        );

        expect(await composer.parseExtraOptionsPublic(referrerId)).eq(
          referrerId,
        );
      });

      it('when 0x is provided', async () => {
        const fixture = await loadFixture(layerZeroFixture);
        const { composer } = fixture;

        expect(await composer.parseExtraOptionsPublic('0x')).eq(
          constants.HashZero,
        );
      });
    });

    describe('_sendOft', () => {
      it('when send to the different eid', async () => {
        const fixture = await loadFixture(layerZeroFixture);
        const {
          owner,
          composer,
          mTBILL,
          oftAdapterA,
          oftAdapterB,
          eidA,
          eidB,
        } = fixture;

        await mintToken(mTBILL, composer.address, 100);

        const lzParams = {
          amountLD: parseUnits('100'),
          composeMsg: '0x',
          dstEid: eidB,
          extraOptions: Options.newOptions()
            .addExecutorLzReceiveOption(200_000, 0)
            .toHex(),
          minAmountLD: 0,
          oftCmd: '0x',
          to: addressToBytes32(owner.address),
        };
        // Fetching the native fee for the token send operation
        const { nativeFee } = await oftAdapterA
          .quoteSend(lzParams, false)
          .catch((_) => {
            return { nativeFee: parseUnits('0.1', 18), lzTokenFee: 0 };
          });

        // Fetching the native fee for the token send operation
        await expect(
          composer.sendOftPublic(oftAdapterA.address, lzParams, owner.address, {
            value: nativeFee,
          }),
        ).emit(
          oftAdapterB,
          oftAdapterB.interface.events[
            'OFTReceived(bytes32,uint32,address,uint256)'
          ].name,
        ).not.reverted;

        const balanceAfter = await mTBILL.balanceOf(owner.address);
        expect(balanceAfter).to.equal(parseUnits('100'));
      });
    });

    describe('_redeem', () => {
      it('redeem and check that received amount is correct', async () => {
        const fixture = await loadFixture(layerZeroFixture);
        const {
          stableCoins,
          redemptionVault,
          dataFeed,
          mockedAggregatorMToken,
          owner,
          composer,
          mTBILL,
        } = fixture;

        await addPaymentTokenTest(
          { owner, vault: redemptionVault },
          stableCoins.usdt,
          dataFeed.address,
          0,
          true,
        );

        await setInstantFeeTest({ owner, vault: redemptionVault }, 0);
        await setRoundData({ mockedAggregator: mockedAggregatorMToken }, 2);
        await mintToken(mTBILL, composer, 100);
        await mintToken(stableCoins.usdt, redemptionVault, 200);

        expect(
          await composer.callStatic.redeemPublic(
            owner.address,
            parseUnits('50'),
            0,
          ),
        ).eq(parseUnits('100'));

        await expect(composer.redeemPublic(owner.address, parseUnits('50'), 0))
          .not.reverted;
      });

      it('redeem and check that received amount is correct when ptoken decimals is not 18', async () => {
        const fixture = await loadFixture(layerZeroFixture);
        const {
          stableCoins,
          redemptionVault,
          depositVault,
          oftAdapterA,
          dataFeed,
          mockEndpointA,
          mockedAggregatorMToken,
          owner,
          mTBILL,
        } = fixture;

        const pTokenLzOftAdapter = await new MidasLzOFTAdapter__factory(
          owner,
        ).deploy(
          stableCoins.usdc.address,
          8,
          mockEndpointA.address,
          owner.address,
        );

        const composer =
          await deployProxyContract<MidasLzVaultComposerSyncTester>(
            'MidasLzVaultComposerSyncTester',
            undefined,
            undefined,
            [
              depositVault.address,
              redemptionVault.address,
              pTokenLzOftAdapter.address,
              oftAdapterA.address,
            ],
          );

        await addPaymentTokenTest(
          { owner, vault: redemptionVault },
          stableCoins.usdc,
          dataFeed.address,
          0,
          true,
        );

        await setInstantFeeTest({ owner, vault: redemptionVault }, 0);
        await setRoundData({ mockedAggregator: mockedAggregatorMToken }, 2);
        await mintToken(mTBILL, composer, 100);
        await mintToken(stableCoins.usdc, redemptionVault, 200);

        expect(
          await composer.callStatic.redeemPublic(
            owner.address,
            parseUnits('50'),
            0,
          ),
        ).eq(parseUnits('100', 8));

        await expect(composer.redeemPublic(owner.address, parseUnits('50'), 0))
          .not.reverted;
      });

      it('redeem and check that passed params to underlying redeemInstant are correct', async () => {
        const fixture = await loadFixture(layerZeroFixture);
        const {
          stableCoins,
          redemptionVault,
          depositVault,
          oftAdapterA,
          dataFeed,
          mockEndpointA,
          mockedAggregatorMToken,
          owner,
          mTBILL,
        } = fixture;

        const pTokenLzOftAdapter = await new MidasLzOFTAdapter__factory(
          owner,
        ).deploy(
          stableCoins.usdc.address,
          8,
          mockEndpointA.address,
          owner.address,
        );

        const composer =
          await deployProxyContract<MidasLzVaultComposerSyncTester>(
            'MidasLzVaultComposerSyncTester',
            undefined,
            undefined,
            [
              depositVault.address,
              redemptionVault.address,
              pTokenLzOftAdapter.address,
              oftAdapterA.address,
            ],
          );

        await addPaymentTokenTest(
          { owner, vault: redemptionVault },
          stableCoins.usdc,
          dataFeed.address,
          0,
          true,
        );

        await setInstantFeeTest({ owner, vault: redemptionVault }, 0);
        await setRoundData({ mockedAggregator: mockedAggregatorMToken }, 2);
        await mintToken(mTBILL, composer, 100);
        await mintToken(stableCoins.usdc, redemptionVault, 200);

        expect(
          await composer.callStatic.redeemPublic(
            owner.address,
            parseUnits('50'),
            0,
          ),
        ).eq(parseUnits('100', 8));

        await expect(composer.redeemPublic(owner.address, parseUnits('50'), 0))
          .not.reverted;
      });
    });

    describe('_deposit', () => {
      it('deposit and check that received amount is correct', async () => {
        const fixture = await loadFixture(layerZeroFixture);
        const {
          stableCoins,
          depositVault,
          dataFeed,
          mockedAggregatorMToken,
          owner,
          composer,
          mTBILL,
        } = fixture;

        await addPaymentTokenTest(
          { owner, vault: depositVault },
          stableCoins.usdt,
          dataFeed.address,
          0,
          true,
        );

        await setInstantFeeTest({ owner, vault: depositVault }, 0);
        await setRoundData({ mockedAggregator: mockedAggregatorMToken }, 2);
        await mintToken(stableCoins.usdt, composer, 200);
        await setMinAmountTest({ vault: depositVault, owner }, 0);

        expect(
          await composer.callStatic.depositPublic(
            owner.address,
            parseUnits('100'),
            0,
            constants.HashZero,
          ),
        ).eq(parseUnits('50'));

        await expect(
          composer.depositPublic(
            owner.address,
            parseUnits('100'),
            0,
            constants.HashZero,
          ),
        ).not.reverted;
      });

      it('deposit and check that received amount is correct when ptoken decimals is not 18', async () => {
        const fixture = await loadFixture(layerZeroFixture);
        const {
          stableCoins,
          redemptionVault,
          depositVault,
          oftAdapterA,
          dataFeed,
          mockEndpointA,
          mockedAggregatorMToken,
          owner,
          mTBILL,
        } = fixture;

        const pTokenLzOftAdapter = await new MidasLzOFTAdapter__factory(
          owner,
        ).deploy(
          stableCoins.usdc.address,
          8,
          mockEndpointA.address,
          owner.address,
        );

        const composer =
          await deployProxyContract<MidasLzVaultComposerSyncTester>(
            'MidasLzVaultComposerSyncTester',
            undefined,
            undefined,
            [
              depositVault.address,
              redemptionVault.address,
              pTokenLzOftAdapter.address,
              oftAdapterA.address,
            ],
          );

        await addPaymentTokenTest(
          { owner, vault: depositVault },
          stableCoins.usdc,
          dataFeed.address,
          0,
          true,
        );

        await setInstantFeeTest({ owner, vault: depositVault }, 0);
        await setRoundData({ mockedAggregator: mockedAggregatorMToken }, 2);
        await mintToken(stableCoins.usdc, composer, 200);
        await setMinAmountTest({ vault: depositVault, owner }, 0);

        expect(
          await composer.callStatic.depositPublic(
            owner.address,
            parseUnits('100', 8),
            0,
            constants.HashZero,
          ),
        ).eq(parseUnits('50'));

        await expect(
          composer.depositPublic(
            owner.address,
            parseUnits('100', 8),
            0,
            constants.HashZero,
          ),
        ).not.reverted;
      });

      it('deposit and check that passed params to underlying depositInstant are correct', async () => {
        const fixture = await loadFixture(layerZeroFixture);
        const {
          stableCoins,
          redemptionVault,
          depositVault,
          oftAdapterA,
          dataFeed,
          mockEndpointA,
          mockedAggregatorMToken,
          owner,
          mTBILL,
        } = fixture;

        const pTokenLzOftAdapter = await new MidasLzOFTAdapter__factory(
          owner,
        ).deploy(
          stableCoins.usdc.address,
          8,
          mockEndpointA.address,
          owner.address,
        );

        const composer =
          await deployProxyContract<MidasLzVaultComposerSyncTester>(
            'MidasLzVaultComposerSyncTester',
            undefined,
            undefined,
            [
              depositVault.address,
              redemptionVault.address,
              pTokenLzOftAdapter.address,
              oftAdapterA.address,
            ],
          );

        await addPaymentTokenTest(
          { owner, vault: depositVault },
          stableCoins.usdc,
          dataFeed.address,
          0,
          true,
        );

        await setInstantFeeTest({ owner, vault: depositVault }, 0);
        await setRoundData({ mockedAggregator: mockedAggregatorMToken }, 2);
        await mintToken(stableCoins.usdc, composer, 200);
        await setMinAmountTest({ vault: depositVault, owner }, 0);

        const referrerId = ethers.utils.solidityKeccak256(
          ['string'],
          ['TEST_REFERRER_ID'],
        );
        expect(
          await composer.callStatic.depositPublic(
            owner.address,
            parseUnits('100', 8),
            0,
            referrerId,
          ),
        ).eq(parseUnits('50'));

        await expect(
          composer.depositPublic(
            owner.address,
            parseUnits('100', 8),
            0,
            referrerId,
          ),
        ).not.reverted;
      });
    });
  });
});
