import { loadFixture } from '@nomicfoundation/hardhat-network-helpers';
import { increase } from '@nomicfoundation/hardhat-network-helpers/dist/src/helpers/time';
import { days } from '@nomicfoundation/hardhat-network-helpers/dist/src/helpers/time/duration';
import { expect } from 'chai';
import { constants } from 'ethers';
import { parseUnits } from 'ethers/lib/utils';
import hre, { ethers } from 'hardhat';

import { chainIds, MTokenName } from '../../config';
import { sanctionListContracts } from '../../config/constants/addresses';
import {
  fullRedemptionVaultTokens,
  getAllRoles,
  getRolesForToken,
  getRolesNamesForToken,
} from '../../helpers/roles';
import {
  applyFrvSettings,
  applyFrvTokenAllowances,
  DeployFrvConfig,
  frvBoundedSettings,
  getFrvConstructorArgs,
  getFrvDeployProblems,
  getFrvInitParams,
  getFrvSanctionsList,
} from '../../scripts/deploy/common/frv';
import { collectTxs, PlannedTx } from '../../scripts/deploy/common/utils';
import { FullRedemptionVault } from '../../typechain-types';
import { deployProxyContract } from '../common/deploy.helpers';
import { fullRedemptionVaultFixture } from '../common/full-redemption-vault.helpers';
import {
  executeTimelockOperationTester,
  scheduleTimelockOperationTester,
} from '../common/timelock-manager.helpers';

const DAY = 24 * 3600;
const OTHER_ADDRESS = ethers.utils.getAddress(
  '0x00000000000000000000000000000000000000aa',
) as `0x${string}`;

// All numbers are for the tests only. Product has not given the real values
const testConfig = (serviceFeeReceiver: string): DeployFrvConfig => ({
  redemptionVault: 'redemptionVault',
  enableSanctionsList: true,
  greenlistEnabled: false,
  serviceFeeReceiver: serviceFeeReceiver as `0x${string}`,
  depositPercentageBps: 200,
  depositPercentageBpsBounds: { min: 0, max: 500 },
  serviceFeeAmount: parseUnits('4000'),
  serviceFeeAmountBounds: { min: 0, max: parseUnits('10000') },
  minRequestAmount: parseUnits('100'),
  minRequestAmountBounds: { min: 0, max: parseUnits('100000') },
  claimPeriod: 30 * DAY,
  claimPeriodBounds: { min: DAY, max: 90 * DAY },
  rateToleranceBps: 500,
  rateToleranceBpsBounds: { min: 0, max: 1000 },
  maxRateAdjustmentBps: 100,
  maxRateAdjustmentBpsBounds: { min: 0, max: 300 },
  enforceRequestUnicity: true,
  serviceFeeWaived: [],
  freeFromMinAmount: [],
  tokenAllowances: [],
});

/**
 * Runs `fn` with `token` in the list of the products that have a full
 * redemption vault. No product is in the list of the repository for a test
 */
const withFrvProduct = <T>(token: MTokenName, fn: () => T): T => {
  fullRedemptionVaultTokens.push(token);
  try {
    return fn();
  } finally {
    fullRedemptionVaultTokens.pop();
  }
};

/**
 * The fixture of the vault tests, plus a vault that is deployed as the
 * deploy script deploys it. It is the real contract behind a proxy, with
 * the roles of the product and the init params of a config
 */
const deployFromConfig = async () => {
  const fixture = await fullRedemptionVaultFixture();
  const {
    accessControl,
    mockedSanctionsList,
    redemptionVault,
    serviceFeeReceiver,
  } = fixture;

  const [adminRole, greenlistedRole] = withFrvProduct('mTBILL', () =>
    getFrvConstructorArgs('mTBILL'),
  );
  const config = testConfig(serviceFeeReceiver.address);

  const vault = await deployProxyContract<FullRedemptionVault>(
    'FullRedemptionVault',
    [
      getFrvInitParams(config, {
        accessControl: accessControl.address,
        sanctionsList: mockedSanctionsList.address,
        redemptionVault: redemptionVault.address,
      }),
    ],
    'initialize',
    [adminRole, greenlistedRole],
  );

  const checkContext = {
    accessControl,
    redemptionVault,
    mToken: fixture.mTBILL.address,
    adminRole,
    greenlistedRole,
  };

  return {
    ...fixture,
    vault,
    config,
    adminRole,
    greenlistedRole,
    checkContext,
  };
};

const load = () => loadFixture(deployFromConfig);

/** The calls that a step plans, as text `name(args)`, with a mark for a timelocked call */
const plan = async (
  vault: FullRedemptionVault,
  step: () => Promise<unknown>,
) => {
  const { txs, skipped } = await collectTxs(step);

  const calls = txs.map(({ tx, alwaysTimelocked }) => {
    expect(tx.to).eq(vault.address);
    const { name, args } = vault.interface.parseTransaction({
      data: tx.data!,
    });
    return `${name}(${args.join(',')})${alwaysTimelocked ? ' [timelock]' : ''}`;
  });

  return { txs, calls, skipped };
};

const plannedCalls = (
  vault: FullRedemptionVault,
  config: DeployFrvConfig,
  sanctionsList: string,
) =>
  plan(vault, () =>
    applyFrvSettings(hre, 'mTBILL', vault, config, sanctionsList),
  );

/**
 * Sends the planned calls as the admin. A timelocked call goes the real way,
 * it is scheduled in the timelock manager and executed after 2 days
 */
const execute = async (
  txs: PlannedTx[],
  params: Parameters<typeof scheduleTimelockOperationTester>[0],
) => {
  for (const { tx, alwaysTimelocked } of txs) {
    if (!alwaysTimelocked) {
      await params.owner.sendTransaction({ to: tx.to, data: tx.data });
      continue;
    }

    await scheduleTimelockOperationTester(params, tx.to!, tx.data!);
    await increase(days(2));
    await executeTimelockOperationTester(
      params,
      tx.to!,
      tx.data!,
      params.owner.address,
    );
  }
};

describe('FullRedemptionVault: deploy scripts', function () {
  // a step logs one line for each setting that needs no call
  const log = console.log;
  before(() => {
    console.log = () => undefined;
  });
  after(() => {
    console.log = log;
  });

  describe('admin role of a product', () => {
    const ROLE = 'fullRedemptionVaultAdmin';

    it('a product that is not in the list has no admin role of a full redemption vault', () => {
      expect(getRolesNamesForToken('mTBILL')).not.have.property(ROLE);
      expect(getRolesForToken('mTBILL')).not.have.property(ROLE);
      expect(getAllRoles().tokenRoles.mTBILL).not.have.property(ROLE);
    });

    it('a product in the list has the role, named with its prefix as its other vault admin roles', () => {
      withFrvProduct('mGLO', () => {
        const names = getRolesNamesForToken('mGLO');

        expect(names.redemptionVaultAdmin).eq(
          'M_GLO_REDEMPTION_VAULT_ADMIN_ROLE',
        );
        expect(names.fullRedemptionVaultAdmin).eq(
          'M_GLO_FULL_REDEMPTION_VAULT_ADMIN_ROLE',
        );
        expect(getAllRoles().tokenRoles.mGLO.fullRedemptionVaultAdmin).eq(
          ethers.utils.id('M_GLO_FULL_REDEMPTION_VAULT_ADMIN_ROLE'),
        );
        // the list gives the role to this product only
        expect(getRolesNamesForToken('mTBILL')).not.have.property(ROLE);
      });
    });

    it('the role of a product in the list is not one of its other roles', () => {
      withFrvProduct('mGLO', () => {
        const { fullRedemptionVaultAdmin, ...others } =
          getRolesForToken('mGLO');

        expect(fullRedemptionVaultAdmin).a('string');
        expect(Object.values(others)).not.include(fullRedemptionVaultAdmin);
      });
    });

    it('the constructor args of a product in the list are its admin role and its greenlist role', () => {
      withFrvProduct('mGLO', () => {
        const roles = getRolesForToken('mGLO');

        expect(getFrvConstructorArgs('mGLO')).deep.eq([
          roles.fullRedemptionVaultAdmin,
          roles.greenlisted,
        ]);
      });
    });

    it('should fail: the constructor args of a product that is not in the list', () => {
      expect(() => getFrvConstructorArgs('mGLO')).throw(
        'mGLO is not in fullRedemptionVaultTokens',
      );
    });
  });

  describe('init params of a config', () => {
    it('a vault deployed from a config has every value of the config', async () => {
      const {
        vault,
        config,
        adminRole,
        accessControl,
        mockedSanctionsList,
        redemptionVault,
        mTBILL,
      } = await load();

      expect(await vault.accessControl()).eq(accessControl.address);
      expect(await vault.sanctionsList()).eq(mockedSanctionsList.address);
      expect(await vault.redemptionVault()).eq(redemptionVault.address);
      expect(await vault.mToken()).eq(mTBILL.address);
      expect(await vault.contractAdminRole()).eq(adminRole);
      expect(await vault.serviceFeeReceiver()).eq(config.serviceFeeReceiver);
      expect(await vault.enforceRequestUnicity()).eq(
        config.enforceRequestUnicity,
      );

      for (const name of frvBoundedSettings) {
        expect(await vault[name](), name).eq(config[name]);

        const bounds = await vault[`${name}Bounds`]();
        expect(bounds.min, `${name}Bounds.min`).eq(config[`${name}Bounds`].min);
        expect(bounds.max, `${name}Bounds.max`).eq(config[`${name}Bounds`].max);
      }
    });

    it('the upgrades plugin deploys the contract the way the deploy script calls it', async () => {
      const {
        config,
        adminRole,
        greenlistedRole,
        accessControl,
        mockedSanctionsList,
        redemptionVault,
      } = await load();

      // the same call as `deployProxy` of the deploy scripts. The plugin
      // checks first that the implementation is safe for an upgradeable proxy
      const vault = await hre.upgrades.deployProxy(
        await ethers.getContractFactory('FullRedemptionVault'),
        [
          getFrvInitParams(config, {
            accessControl: accessControl.address,
            sanctionsList: mockedSanctionsList.address,
            redemptionVault: redemptionVault.address,
          }),
        ],
        { constructorArgs: [adminRole, greenlistedRole] },
      );

      expect(await vault.contractAdminRole()).eq(adminRole);
      expect(await vault.redemptionVault()).eq(redemptionVault.address);
      expect(await vault.claimPeriod()).eq(config.claimPeriod);
    });
  });

  describe('sanctions list of a config', () => {
    it('is the list of the network when the config turns it on', () => {
      expect(
        getFrvSanctionsList({ enableSanctionsList: true }, chainIds.main),
      ).eq(sanctionListContracts[chainIds.main]);
    });

    it('is the zero address when the config turns it off', () => {
      expect(
        getFrvSanctionsList({ enableSanctionsList: false }, chainIds.main),
      ).eq(constants.AddressZero);
    });

    it('should fail: the config turns it on and the network has no list', () => {
      expect(() =>
        getFrvSanctionsList({ enableSanctionsList: true }, chainIds.hardhat),
      ).throw('Sanctions list address is not found');
    });
  });

  describe('checks before deployment', () => {
    it('a correct config has no problem', async () => {
      const { config, checkContext } = await load();

      expect(await getFrvDeployProblems(config, checkContext)).deep.eq([]);
    });

    frvBoundedSettings.forEach((name) => {
      it(`${name} above its maximum`, async () => {
        const { config, checkContext } = await load();
        const { max } = config[`${name}Bounds`];

        const problems = await getFrvDeployProblems(
          { ...config, [name]: ethers.BigNumber.from(max).add(1) },
          checkContext,
        );

        expect(problems).length(1);
        expect(problems[0]).contain(`${name} `).contain('outside its bounds');
      });
    });

    it('claimPeriod below its minimum', async () => {
      const { config, checkContext } = await load();

      const problems = await getFrvDeployProblems(
        { ...config, claimPeriod: DAY - 1 },
        checkContext,
      );

      expect(problems).length(1);
      expect(problems[0]).contain('claimPeriod ').contain('outside its bounds');
    });

    it('a value that is equal to a bound is inside the bounds', async () => {
      const { config, checkContext } = await load();

      expect(
        await getFrvDeployProblems(
          {
            ...config,
            claimPeriod: config.claimPeriodBounds.min,
            depositPercentageBps: config.depositPercentageBpsBounds.max,
          },
          checkContext,
        ),
      ).deep.eq([]);
    });

    it('bounds with a minimum above the maximum', async () => {
      const { config, checkContext } = await load();

      const problems = await getFrvDeployProblems(
        {
          ...config,
          serviceFeeAmount: 5,
          serviceFeeAmountBounds: { min: 6, max: 5 },
        },
        checkContext,
      );

      expect(problems.join('\n'))
        .contain('serviceFeeAmountBounds')
        .contain('min is above max');
    });

    it('a percent setting with a maximum above 100%', async () => {
      const { config, checkContext } = await load();

      const problems = await getFrvDeployProblems(
        { ...config, rateToleranceBpsBounds: { min: 0, max: 10_001 } },
        checkContext,
      );

      expect(problems).length(1);
      expect(problems[0])
        .contain('rateToleranceBpsBounds')
        .contain('above 100%');
    });

    it('an amount setting can have a maximum above 10000', async () => {
      const { config, checkContext } = await load();

      expect(
        await getFrvDeployProblems(
          { ...config, claimPeriodBounds: { min: 0, max: 365 * DAY } },
          checkContext,
        ),
      ).deep.eq([]);
    });

    it('the service fee receiver is the zero address', async () => {
      const { config, checkContext } = await load();

      const problems = await getFrvDeployProblems(
        {
          ...config,
          serviceFeeReceiver: constants.AddressZero as `0x${string}`,
        },
        checkContext,
      );

      expect(problems).length(1);
      expect(problems[0]).contain('serviceFeeReceiver');
    });

    it('the redemption vault has another mToken', async () => {
      const { config, checkContext, mTBILL } = await load();

      const problems = await getFrvDeployProblems(config, {
        ...checkContext,
        mToken: OTHER_ADDRESS,
      });

      expect(problems).length(1);
      expect(problems[0])
        .contain('mToken')
        .contain(mTBILL.address)
        .contain(OTHER_ADDRESS);
    });

    it('the redemption vault has another access control', async () => {
      const { config, checkContext, accessControl } = await load();
      const other = await deployProxyContract('MidasAccessControlTest', [
        0,
        [],
      ]);

      const problems = await getFrvDeployProblems(config, {
        ...checkContext,
        accessControl: accessControl.attach(other.address),
      });

      expect(problems).length(1);
      expect(problems[0])
        .contain('access control')
        .contain(accessControl.address)
        .contain(other.address);
    });

    it('the admin role is the greenlist role', async () => {
      const { config, checkContext } = await load();

      const problems = await getFrvDeployProblems(config, {
        ...checkContext,
        greenlistedRole: checkContext.adminRole,
      });

      expect(problems).length(1);
      expect(problems[0]).contain('admin role').contain('greenlist role');
    });

    it('the admin role is marked as user facing in the access control', async () => {
      const { config, checkContext, accessControl } = await load();

      await accessControl.setUserFacingRoleMult([
        { role: checkContext.adminRole, enabled: true },
      ]);

      const problems = await getFrvDeployProblems(config, checkContext);

      expect(problems).length(1);
      expect(problems[0]).contain('admin role').contain('user facing');
    });

    it('reports every problem, not only the first', async () => {
      const { config, checkContext } = await load();

      const problems = await getFrvDeployProblems(
        {
          ...config,
          claimPeriod: 0,
          minRequestAmount: constants.MaxUint256,
        },
        { ...checkContext, mToken: OTHER_ADDRESS },
      );

      expect(problems).length(3);
    });

    it('a field that is missing, also one side of the bounds', async () => {
      const { config, checkContext } = await load();

      const problems = await getFrvDeployProblems(
        {
          ...config,
          enableSanctionsList: undefined,
          claimPeriodBounds: { min: DAY },
        } as unknown as DeployFrvConfig,
        checkContext,
      );

      expect(problems).deep.eq([
        'enableSanctionsList is missing',
        'claimPeriodBounds.max is missing',
      ]);
    });
  });

  describe('sync of the settings', () => {
    it('plans nothing for a vault that was deployed from the same config', async () => {
      const { vault, config, mockedSanctionsList } = await load();

      const { calls } = await plannedCalls(
        vault,
        config,
        mockedSanctionsList.address,
      );

      expect(calls).deep.eq([]);
    });

    it('should fail: a config with a missing field, and nothing is planned', async () => {
      const { vault, config, mockedSanctionsList } = await load();

      // without the check a missing yes/no field would count as "off"
      const { txs } = await collectTxs(async () => {
        await expect(
          applyFrvSettings(
            hre,
            'mTBILL',
            vault,
            {
              ...config,
              greenlistEnabled: undefined,
            } as unknown as DeployFrvConfig,
            mockedSanctionsList.address,
          ),
        ).rejectedWith('frv config has no value for: greenlistEnabled');
      });

      expect(txs).deep.eq([]);
    });

    it('should fail: a value outside the bounds of the config, and nothing is planned', async () => {
      const { vault, config, mockedSanctionsList } = await load();

      // the value of the config stays 200 and its new bounds start at 300
      const { txs } = await collectTxs(async () => {
        await expect(
          applyFrvSettings(
            hre,
            'mTBILL',
            vault,
            {
              ...config,
              depositPercentageBpsBounds: { min: 300, max: 500 },
            },
            mockedSanctionsList.address,
          ),
        ).rejectedWith(
          'depositPercentageBps 200 is outside its bounds [300, 500]',
        );
      });

      expect(txs).deep.eq([]);
    });

    it('does not send a value that is outside the bounds on the chain, and sends it after the new bounds are executed', async () => {
      const {
        vault,
        config,
        mockedSanctionsList,
        owner,
        timelock,
        timelockManager,
        accessControl,
      } = await load();

      // the bounds on the chain are 0 to 500
      const changed: DeployFrvConfig = {
        ...config,
        depositPercentageBps: 600,
        depositPercentageBpsBounds: { min: 0, max: 1000 },
      };

      const { txs, calls, skipped } = await plannedCalls(
        vault,
        changed,
        mockedSanctionsList.address,
      );

      expect(calls).deep.eq([
        'setDepositPercentageBpsBounds(0,1000) [timelock]',
      ]);
      expect(skipped).length(1);
      expect(skipped[0]).contain(
        'depositPercentageBps: 600 is outside the bounds on the chain [0, 500]',
      );

      await execute(txs, {
        owner,
        timelock,
        timelockManager,
        accessControl,
      });

      // the value on the chain stayed inside its bounds during the 2 days
      expect(await vault.depositPercentageBps()).eq(200);

      const after = await plannedCalls(
        vault,
        changed,
        mockedSanctionsList.address,
      );

      expect(after.calls).deep.eq(['setDepositPercentageBps(600)']);
      expect(after.skipped).deep.eq([]);
    });

    it('plans one call for each value that differs, and nothing after the calls are executed', async () => {
      const { vault, config, owner, timelock, timelockManager, accessControl } =
        await load();

      const changed: DeployFrvConfig = {
        ...config,
        depositPercentageBps: 300,
        serviceFeeAmount: parseUnits('5000'),
        minRequestAmount: parseUnits('200'),
        claimPeriod: 45 * DAY,
        rateToleranceBps: 600,
        maxRateAdjustmentBps: 150,
        enforceRequestUnicity: false,
        greenlistEnabled: true,
      };

      const { txs, calls } = await plannedCalls(
        vault,
        changed,
        constants.AddressZero,
      );

      expect(calls).deep.eq([
        `setSanctionsList(${constants.AddressZero})`,
        'setGreenlistEnable(true)',
        'setDepositPercentageBps(300)',
        `setServiceFeeAmount(${parseUnits('5000')})`,
        `setMinRequestAmount(${parseUnits('200')})`,
        `setClaimPeriod(${45 * DAY})`,
        'setRateToleranceBps(600)',
        'setMaxRateAdjustmentBps(150)',
        'setEnforceRequestUnicity(false)',
      ]);

      await execute(txs, {
        owner,
        timelock,
        timelockManager,
        accessControl,
      });

      expect(await vault.claimPeriod()).eq(45 * DAY);
      expect(await vault.greenlistEnabled()).eq(true);
      expect(await vault.sanctionsList()).eq(constants.AddressZero);
      expect(
        (await plannedCalls(vault, changed, constants.AddressZero)).calls,
      ).deep.eq([]);
    });

    it('plans the bounds and the service fee receiver as timelocked calls', async () => {
      const {
        vault,
        config,
        mockedSanctionsList,
        owner,
        timelock,
        timelockManager,
        accessControl,
      } = await load();

      const changed: DeployFrvConfig = {
        ...config,
        serviceFeeReceiver: OTHER_ADDRESS,
        depositPercentageBpsBounds: { min: 100, max: 400 },
        serviceFeeAmountBounds: { min: 1, max: parseUnits('20000') },
        minRequestAmountBounds: { min: 2, max: parseUnits('200000') },
        claimPeriodBounds: { min: 2 * DAY, max: 60 * DAY },
        rateToleranceBpsBounds: { min: 10, max: 900 },
        maxRateAdjustmentBpsBounds: { min: 20, max: 200 },
      };

      const { txs, calls } = await plannedCalls(
        vault,
        changed,
        mockedSanctionsList.address,
      );

      expect(calls).deep.eq([
        `setServiceFeeReceiver(${OTHER_ADDRESS}) [timelock]`,
        'setDepositPercentageBpsBounds(100,400) [timelock]',
        `setServiceFeeAmountBounds(1,${parseUnits('20000')}) [timelock]`,
        `setMinRequestAmountBounds(2,${parseUnits('200000')}) [timelock]`,
        `setClaimPeriodBounds(${2 * DAY},${60 * DAY}) [timelock]`,
        'setRateToleranceBpsBounds(10,900) [timelock]',
        'setMaxRateAdjustmentBpsBounds(20,200) [timelock]',
      ]);

      await execute(txs, {
        owner,
        timelock,
        timelockManager,
        accessControl,
      });

      expect(await vault.serviceFeeReceiver()).eq(OTHER_ADDRESS);
      expect((await vault.claimPeriodBounds()).min).eq(2 * DAY);
      expect(
        (await plannedCalls(vault, changed, mockedSanctionsList.address)).calls,
      ).deep.eq([]);
    });

    it('a change of only one bound plans the setter of that setting with both bounds', async () => {
      const { vault, config, mockedSanctionsList } = await load();

      const { calls } = await plannedCalls(
        vault,
        {
          ...config,
          claimPeriodBounds: { ...config.claimPeriodBounds, max: 120 * DAY },
        },
        mockedSanctionsList.address,
      );

      expect(calls).deep.eq([
        `setClaimPeriodBounds(${DAY},${120 * DAY}) [timelock]`,
      ]);
    });

    it('gives the two waivers to the listed wallets, and plans nothing for a wallet that has them', async () => {
      const {
        vault,
        config,
        mockedSanctionsList,
        owner,
        timelock,
        timelockManager,
        accessControl,
        user,
      } = await load();

      const changed: DeployFrvConfig = {
        ...config,
        serviceFeeWaived: [user.address as `0x${string}`, OTHER_ADDRESS],
        freeFromMinAmount: [user.address as `0x${string}`],
      };

      await vault.connect(owner).setServiceFeeWaived(OTHER_ADDRESS, true);

      const { txs, calls } = await plannedCalls(
        vault,
        changed,
        mockedSanctionsList.address,
      );

      expect(calls).deep.eq([
        `setServiceFeeWaived(${user.address},true)`,
        `freeFromMinAmount(${user.address},true)`,
      ]);

      await execute(txs, {
        owner,
        timelock,
        timelockManager,
        accessControl,
      });

      expect(await vault.serviceFeeWaived(user.address)).eq(true);
      expect(await vault.isFreeFromMinAmount(user.address)).eq(true);
      expect(
        (await plannedCalls(vault, changed, mockedSanctionsList.address)).calls,
      ).deep.eq([]);
    });

    it('does not take a waiver back from a wallet that is not in the config', async () => {
      const { vault, config, mockedSanctionsList, owner } = await load();

      await vault.connect(owner).setServiceFeeWaived(OTHER_ADDRESS, true);
      await vault.connect(owner).freeFromMinAmount(OTHER_ADDRESS, true);

      const { calls } = await plannedCalls(
        vault,
        config,
        mockedSanctionsList.address,
      );

      expect(calls).deep.eq([]);
    });

    it('plans nothing for an allowance: only its own command sets it', async () => {
      const { vault, config, mockedSanctionsList } = await load();

      const { calls } = await plannedCalls(
        vault,
        {
          ...config,
          tokenAllowances: [
            { token: 'usdc', allowance: parseUnits('5000000') },
          ],
        },
        mockedSanctionsList.address,
      );

      expect(calls).deep.eq([]);
    });
  });

  describe('allowances of the payment tokens', () => {
    it('sets the allowance of each listed token, and plans nothing when they are set', async () => {
      const {
        vault,
        redemptionVault,
        stableCoins,
        owner,
        timelock,
        timelockManager,
        accessControl,
      } = await load();

      const allowances = [
        {
          token: 'usdc' as const,
          address: stableCoins.usdc.address,
          allowance: parseUnits('5000000'),
        },
        {
          token: 'dai' as const,
          address: stableCoins.dai.address,
          allowance: constants.MaxUint256,
        },
      ];
      const step = () =>
        applyFrvTokenAllowances(
          hre,
          'mTBILL',
          vault,
          redemptionVault,
          allowances,
        );

      const { txs, calls } = await plan(vault, step);

      expect(calls).deep.eq([
        `changeTokenAllowance(${stableCoins.usdc.address},${parseUnits(
          '5000000',
        )})`,
        `changeTokenAllowance(${stableCoins.dai.address},${constants.MaxUint256})`,
      ]);

      await execute(txs, {
        owner,
        timelock,
        timelockManager,
        accessControl,
      });

      expect(await vault.tokenAllowance(stableCoins.usdc.address)).eq(
        parseUnits('5000000'),
      );
      expect(await vault.tokenAllowance(stableCoins.dai.address)).eq(
        constants.MaxUint256,
      );
      expect((await plan(vault, step)).calls).deep.eq([]);
    });

    it('sets a lower allowance than the current one', async () => {
      const { vault, redemptionVault, stableCoins, owner } = await load();
      const usdc = stableCoins.usdc.address;

      await vault.connect(owner).changeTokenAllowance(usdc, 1000);

      const { calls } = await plan(vault, () =>
        applyFrvTokenAllowances(hre, 'mTBILL', vault, redemptionVault, [
          { token: 'usdc', address: usdc, allowance: 0 },
        ]),
      );

      expect(calls).deep.eq([`changeTokenAllowance(${usdc},0)`]);
    });

    it('should fail: a token that is not a payment token of the redemption vault, and nothing is planned', async () => {
      const { vault, redemptionVault, stableCoins } = await load();

      // the failure is caught inside, so that the calls planned before it are returned
      const { txs } = await collectTxs(async () => {
        await expect(
          applyFrvTokenAllowances(hre, 'mTBILL', vault, redemptionVault, [
            { token: 'usdc', address: stableCoins.usdc.address, allowance: 1 },
            { token: 'usdt', address: OTHER_ADDRESS, allowance: 1 },
          ]),
        ).rejectedWith('usdt is not a payment token of the redemption vault');
      });

      expect(txs).deep.eq([]);
    });

    it('should fail: a payment token of the redemption vault that is not stable', async () => {
      const { vault, redemptionVault, otherCoins } = await load();

      await expect(
        plan(vault, () =>
          applyFrvTokenAllowances(hre, 'mTBILL', vault, redemptionVault, [
            { token: 'wbtc', address: otherCoins.wbtc.address, allowance: 1 },
          ]),
        ),
      ).rejectedWith('wbtc is not a stable payment token');
    });
  });
});
