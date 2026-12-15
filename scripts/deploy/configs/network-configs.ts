import { hours } from '@nomicfoundation/hardhat-network-helpers/dist/src/helpers/time/duration';

import { chainIds } from '../../../config';
import { DAY } from '../../../helpers/utils';
import { NetworkDeploymentConfig } from '../common/types';

export const networkDeploymentConfigs: NetworkDeploymentConfig = {
  [chainIds.arc]: {
    grantDefaultAdminRole: {
      acAdminAddress: '0xd4195CF4df289a4748C1A7B6dDBE770e27bA1227',
    },
    timelock: {
      minDelay: 2 * DAY,
      proposer: '0xB60842E9DaBCd1C52e354ac30E82a97661cB7E89',
    },
    accessControl: {
      defaultDelay: DAY,
      roleDelays: { DEFAULT_ADMIN_ROLE: DAY },
    },
    pauseManager: {
      unpauseDelay: hours(3),
    },
    timelockManager: {
      maxPendingOperationsPerProposer: 100,
      securityCouncil: [
        '0xC58C9f3061Ef2705a8b5355A623E1c7b9D1c570A',
        '0x19C1eB6DD1ED16706A35f36B2Cc80ecE744a721d',
        '0x1d824a6654E643b6cD4a87b9b06AE765C23005d6',
        '0xf651032419e3a19A3f8B1A350427b94356C86Bf4',
        '0x64559a12dCd3754d1e04B1F78bBCC0365f6a3066',
        '0x1C13a564376E06bbB2B8ED8748F2E843a4D74bDC',
        '0x2F28daf8e8d4B0192ff7AFD9f6a31a77e186F6A2',
      ],
    },
    safes: {
      rootSafe: '0xB60842E9DaBCd1C52e354ac30E82a97661cB7E89',
      nestedSafe: '0x82B30194bEae06D991Bc71850F949ec8cB7E0CB7',
      configs: [
        {
          safe: '0xB60842E9DaBCd1C52e354ac30E82a97661cB7E89',
          swapOwners: [
            {
              old: '0xC50BD8430545C80a681C7cb33E6560fB0Bd86880',
              new: '0x6799A3173B65B5ACCAf28c24606185B25af6a17B',
            },
          ],
          threshold: 2,
          revokeDefaultAdmin: ['0xd4195CF4df289a4748C1A7B6dDBE770e27bA1227'],
        },
      ],
    },
  },
  [chainIds.sepolia]: {
    grantDefaultAdminRole: {},
    timelock: {
      minDelay: 100,
      proposer: '0x8bcc2DA99a25aE3582E50Aa0680C96D1610b8D73',
    },
    // values of the deployed sepolia contracts
    accessControl: {
      defaultDelay: 0,
    },
    pauseManager: {
      unpauseDelay: 2,
    },
    timelockManager: {
      maxPendingOperationsPerProposer: 100,
      securityCouncil: [
        '0xDEdfb3538375420D13c1BD6CB6709eDCfb817d77',
        '0xdF5A3EaD7920BdAeCe696Beed9E3244CE581aD46',
        '0x496CF2c4638DE12dd418e44Dd83E59657b72Db84',
        '0x87803db04a7e3A2Ba443136F59FB63B1C21f35b2',
        '0xDa7aA5Ba1E5881adf9484b5Cb0DF562986Aa97ef',
      ],
    },
  },
  [chainIds.arbitrumSepolia]: {
    grantDefaultAdminRole: {
      acAdminAddress: '0xd4195CF4df289a4748C1A7B6dDBE770e27bA1227',
    },
    timelock: {
      minDelay: 100,
      proposer: '0xe01cEd89A75df52C75F43Ba23199C843fC9E9eae',
    },
  },
  [chainIds.katana]: {
    timelock: {
      minDelay: 2 * DAY,
      proposer: '0xB60842E9DaBCd1C52e354ac30E82a97661cB7E89',
    },
  },
  [chainIds.base]: {
    timelock: {
      minDelay: 2 * DAY,
      proposer: '0xB60842E9DaBCd1C52e354ac30E82a97661cB7E89',
    },
  },
  [chainIds.avalanche]: {
    grantDefaultAdminRole: {
      acAdminAddress: '0xd4195CF4df289a4748C1A7B6dDBE770e27bA1227',
    },
    timelock: {
      minDelay: 2 * DAY,
      proposer: '0xB60842E9DaBCd1C52e354ac30E82a97661cB7E89',
    },
  },
  [chainIds.hyperevm]: {
    grantDefaultAdminRole: {},
    timelock: {
      minDelay: 2 * DAY,
      proposer: '0xF9e3295DBf89CF0Bf1344a3010CE96d026579BBb',
    },
  },
  [chainIds.main]: {
    timelock: {
      minDelay: 2 * DAY,
      proposer: '0xB60842E9DaBCd1C52e354ac30E82a97661cB7E89',
    },
  },
  [chainIds.rootstock]: {
    timelock: {
      minDelay: 2 * DAY,
      proposer: '0x77F186c27277B80660A942839bd38e0A05B5702D',
    },
  },
  [chainIds.oasis]: {
    timelock: {
      minDelay: 2 * DAY,
      proposer: '0x316017e4532A40ec8E67640F3B52115efB6B89A3',
    },
  },
  [chainIds.etherlink]: {
    grantDefaultAdminRole: {},
    timelock: {
      minDelay: 2 * DAY,
      proposer: '0xdC208d4a8583663575fa548Bf6de224bb5FfC26d',
    },
  },
  [chainIds.plume]: {
    grantDefaultAdminRole: {},
    timelock: {
      minDelay: 2 * DAY,
      proposer: '0xb28078046efa2F0F6637F67bA5D7f36B30dc8b2b',
    },
  },
  [chainIds.tac]: {
    grantDefaultAdminRole: {},
    timelock: {
      minDelay: 2 * DAY,
      proposer: '0x88B577E8eB8a0BEFF49eb4fAB2a21210Af35264B',
    },
  },
  [chainIds.xrplevm]: {
    grantDefaultAdminRole: {
      acAdminAddress: '0xd4195CF4df289a4748C1A7B6dDBE770e27bA1227',
    },
    timelock: {
      minDelay: 2 * DAY,
      proposer: '0x5aacC1A5aE6085d222ec356FBae032B5081dAde7',
    },
  },
  [chainIds.zerog]: {
    grantDefaultAdminRole: {
      acAdminAddress: '0xd4195CF4df289a4748C1A7B6dDBE770e27bA1227',
    },
    timelock: {
      minDelay: 2 * DAY,
      proposer: '0xB60842E9DaBCd1C52e354ac30E82a97661cB7E89',
    },
  },
  [chainIds.plasma]: {
    grantDefaultAdminRole: {
      acAdminAddress: '0xd4195CF4df289a4748C1A7B6dDBE770e27bA1227',
    },
    timelock: {
      minDelay: 2 * DAY,
      proposer: '0xB60842E9DaBCd1C52e354ac30E82a97661cB7E89',
    },
  },
  [chainIds.bsc]: {
    grantDefaultAdminRole: {
      acAdminAddress: '0xd4195CF4df289a4748C1A7B6dDBE770e27bA1227',
    },
    timelock: {
      minDelay: 2 * DAY,
      proposer: '0xB60842E9DaBCd1C52e354ac30E82a97661cB7E89',
    },
    accessControl: {
      defaultDelay: DAY,
      roleDelays: { DEFAULT_ADMIN_ROLE: DAY },
    },
    pauseManager: {
      unpauseDelay: hours(3),
    },
    timelockManager: {
      maxPendingOperationsPerProposer: 100,
      securityCouncil: [
        '0xC58C9f3061Ef2705a8b5355A623E1c7b9D1c570A',
        '0x19C1eB6DD1ED16706A35f36B2Cc80ecE744a721d',
        '0x1d824a6654E643b6cD4a87b9b06AE765C23005d6',
        '0xf651032419e3a19A3f8B1A350427b94356C86Bf4',
        '0x64559a12dCd3754d1e04B1F78bBCC0365f6a3066',
        '0x1C13a564376E06bbB2B8ED8748F2E843a4D74bDC',
        '0x2F28daf8e8d4B0192ff7AFD9f6a31a77e186F6A2',
      ],
    },
    safes: {
      rootSafe: '0xB60842E9DaBCd1C52e354ac30E82a97661cB7E89',
      nestedSafe: '0x82B30194bEae06D991Bc71850F949ec8cB7E0CB7',
      configs: [
        {
          safe: '0xB60842E9DaBCd1C52e354ac30E82a97661cB7E89',
          swapOwners: [
            {
              old: '0xC50BD8430545C80a681C7cb33E6560fB0Bd86880',
              new: '0x6799A3173B65B5ACCAf28c24606185B25af6a17B',
            },
          ],
          threshold: 2,
          revokeDefaultAdmin: ['0xd4195CF4df289a4748C1A7B6dDBE770e27bA1227'],
        },
      ],
    },
  },
  [chainIds.scroll]: {
    grantDefaultAdminRole: {
      acAdminAddress: '0xd4195CF4df289a4748C1A7B6dDBE770e27bA1227',
    },
    timelock: {
      minDelay: 2 * DAY,
      proposer: '0xB60842E9DaBCd1C52e354ac30E82a97661cB7E89',
    },
  },
  [chainIds.monad]: {
    grantDefaultAdminRole: {
      acAdminAddress: '0xd4195CF4df289a4748C1A7B6dDBE770e27bA1227',
    },
    timelock: {
      minDelay: 2 * DAY,
      proposer: '0xB60842E9DaBCd1C52e354ac30E82a97661cB7E89',
    },
  },
  [chainIds.injective]: {
    grantDefaultAdminRole: {
      acAdminAddress: '0xd4195CF4df289a4748C1A7B6dDBE770e27bA1227',
    },
    timelock: {
      minDelay: 2 * DAY,
      proposer: '0xAD8bea0c137012021EEAF6486C42074701c5038E',
    },
  },
  [chainIds.optimism]: {
    grantDefaultAdminRole: {
      acAdminAddress: '0xd4195CF4df289a4748C1A7B6dDBE770e27bA1227',
    },
    timelock: {
      minDelay: 2 * DAY,
      proposer: '0xB60842E9DaBCd1C52e354ac30E82a97661cB7E89',
    },
  },
  [chainIds.robinhood]: {
    grantDefaultAdminRole: {
      acAdminAddress: '0xd4195CF4df289a4748C1A7B6dDBE770e27bA1227',
    },
    timelock: {
      minDelay: 2 * DAY,
      proposer: '0x563e0fc290D535fC5549873aEcE97A16b001B9eD',
    },
  },
};
