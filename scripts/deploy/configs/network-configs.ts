import { hours } from '@nomicfoundation/hardhat-network-helpers/dist/src/helpers/time/duration';

import { chainIds } from '../../../config';
import { DAY } from '../../../helpers/utils';
import { NetworkDeploymentConfig } from '../common/types';

type SafesConfig = NonNullable<NetworkDeploymentConfig[number]['safes']>;

const acAdminAddress = '0xd4195CF4df289a4748C1A7B6dDBE770e27bA1227';

/**
 * Safes of a network with the default root Safe update: owner swap and
 * 2-of-3 threshold, the same for all the networks. `revokeDefaultAdmin` also
 * revokes DEFAULT_ADMIN_ROLE from the access control admin wallet.
 * `guardianSafe` is the Upgrade Guardian Council Safe
 */
const defaultSafeConfig = (
  rootSafe: `0x${string}`,
  nestedSafe: `0x${string}`,
  guardianSafe: `0x${string}`,
  { revokeDefaultAdmin = false }: { revokeDefaultAdmin?: boolean } = {},
): SafesConfig => ({
  rootSafe,
  nestedSafe,
  guardianSafe,
  configs: [
    {
      safe: rootSafe,
      swapOwners: [
        {
          old: '0xC50BD8430545C80a681C7cb33E6560fB0Bd86880',
          new: '0x6799A3173B65B5ACCAf28c24606185B25af6a17B',
        },
      ],
      threshold: 2,
      ...(revokeDefaultAdmin ? { revokeDefaultAdmin: [acAdminAddress] } : {}),
    },
  ],
});

export const networkDeploymentConfigs: NetworkDeploymentConfig = {
  [chainIds.arc]: {
    grantDefaultAdminRole: {
      acAdminAddress: '0xd4195CF4df289a4748C1A7B6dDBE770e27bA1227',
    },
    timelock: {
      minDelay: 7 * DAY,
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
    safes: defaultSafeConfig(
      '0xB60842E9DaBCd1C52e354ac30E82a97661cB7E89',
      '0x82B30194bEae06D991Bc71850F949ec8cB7E0CB7',
      '0x63198DC0B2E0E115f5A38F218389FC9C0Bcbc62D',
      { revokeDefaultAdmin: true },
    ),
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
      minDelay: 7 * DAY,
      proposer: '0xB60842E9DaBCd1C52e354ac30E82a97661cB7E89',
    },
    safes: defaultSafeConfig(
      '0xB60842E9DaBCd1C52e354ac30E82a97661cB7E89',
      '0x82B30194bEae06D991Bc71850F949ec8cB7E0CB7',
      '0x63198DC0B2E0E115f5A38F218389FC9C0Bcbc62D',
    ),
  },
  [chainIds.base]: {
    timelock: {
      minDelay: 7 * DAY,
      proposer: '0xB60842E9DaBCd1C52e354ac30E82a97661cB7E89',
    },
    safes: defaultSafeConfig(
      '0xB60842E9DaBCd1C52e354ac30E82a97661cB7E89',
      '0x82B30194bEae06D991Bc71850F949ec8cB7E0CB7',
      '0x63198DC0B2E0E115f5A38F218389FC9C0Bcbc62D',
    ),
  },
  [chainIds.avalanche]: {
    grantDefaultAdminRole: {
      acAdminAddress: '0xd4195CF4df289a4748C1A7B6dDBE770e27bA1227',
    },
    timelock: {
      minDelay: 7 * DAY,
      proposer: '0xB60842E9DaBCd1C52e354ac30E82a97661cB7E89',
    },
    safes: defaultSafeConfig(
      '0xB60842E9DaBCd1C52e354ac30E82a97661cB7E89',
      '0x82B30194bEae06D991Bc71850F949ec8cB7E0CB7',
      '0x63198DC0B2E0E115f5A38F218389FC9C0Bcbc62D',
    ),
  },
  [chainIds.hyperevm]: {
    grantDefaultAdminRole: {},
    timelock: {
      minDelay: 7 * DAY,
      proposer: '0xF9e3295DBf89CF0Bf1344a3010CE96d026579BBb',
    },
    safes: defaultSafeConfig(
      '0xF9e3295DBf89CF0Bf1344a3010CE96d026579BBb',
      '0x112a6377Cb6d4152f38278B0Af430615396E9dd7',
      '0x63198DC0B2E0E115f5A38F218389FC9C0Bcbc62D',
    ),
  },
  [chainIds.main]: {
    timelock: {
      minDelay: 7 * DAY,
      proposer: '0xB60842E9DaBCd1C52e354ac30E82a97661cB7E89',
    },
    safes: defaultSafeConfig(
      '0xB60842E9DaBCd1C52e354ac30E82a97661cB7E89',
      '0x82B30194bEae06D991Bc71850F949ec8cB7E0CB7',
      '0x63198DC0B2E0E115f5A38F218389FC9C0Bcbc62D',
    ),
  },
  [chainIds.rootstock]: {
    timelock: {
      minDelay: 7 * DAY,
      proposer: '0x77F186c27277B80660A942839bd38e0A05B5702D',
    },
    safes: defaultSafeConfig(
      '0x77F186c27277B80660A942839bd38e0A05B5702D',
      '0x1D6999D2a6d82736C11C4B90e828b5973d4f4167',
      '0xd365F7b2F8ddd44224f253579136cc2dbAAa5729',
    ),
  },
  [chainIds.oasis]: {
    timelock: {
      minDelay: 7 * DAY,
      proposer: '0x316017e4532A40ec8E67640F3B52115efB6B89A3',
    },
  },
  [chainIds.etherlink]: {
    grantDefaultAdminRole: {},
    timelock: {
      minDelay: 7 * DAY,
      proposer: '0xdC208d4a8583663575fa548Bf6de224bb5FfC26d',
    },
    safes: defaultSafeConfig(
      '0xdC208d4a8583663575fa548Bf6de224bb5FfC26d',
      '0x7fBb8F2A5752ca8dE6b2a469F823b9E606935114',
      '0x28F9896932416e266Fc49bE2a11896577bA911DA',
    ),
  },
  [chainIds.plume]: {
    grantDefaultAdminRole: {},
    timelock: {
      minDelay: 7 * DAY,
      proposer: '0xb28078046efa2F0F6637F67bA5D7f36B30dc8b2b',
    },
    safes: defaultSafeConfig(
      '0xb28078046efa2F0F6637F67bA5D7f36B30dc8b2b',
      '0x3540CafF89769c2f3451e2a7602eEf49B59039Ac',
      '0x1F3B9C9ccD78Bbf343fabEACcd00609A2F505351',
    ),
  },
  [chainIds.tac]: {
    grantDefaultAdminRole: {},
    timelock: {
      minDelay: 7 * DAY,
      proposer: '0x88B577E8eB8a0BEFF49eb4fAB2a21210Af35264B',
    },
    safes: defaultSafeConfig(
      '0x88B577E8eB8a0BEFF49eb4fAB2a21210Af35264B',
      '0xBaCB357fB1e9a8De88f9a65cDA8B00753483c354',
      '0x80b7A8782725208C7b15c4A5dF791b9fFC66D37E',
    ),
  },
  [chainIds.xrplevm]: {
    grantDefaultAdminRole: {
      acAdminAddress: '0xd4195CF4df289a4748C1A7B6dDBE770e27bA1227',
    },
    timelock: {
      minDelay: 7 * DAY,
      proposer: '0x5aacC1A5aE6085d222ec356FBae032B5081dAde7',
    },
    safes: defaultSafeConfig(
      '0x5aacC1A5aE6085d222ec356FBae032B5081dAde7',
      '0x3dF7179FC7b8640e3ccBB5F08ce3B81D315f00d9',
      '0xB7abc8ff6f1450a79E9967164ce20Ef4DA3F57DC',
    ),
  },
  [chainIds.zerog]: {
    grantDefaultAdminRole: {
      acAdminAddress: '0xd4195CF4df289a4748C1A7B6dDBE770e27bA1227',
    },
    timelock: {
      minDelay: 7 * DAY,
      proposer: '0xB60842E9DaBCd1C52e354ac30E82a97661cB7E89',
    },
    safes: defaultSafeConfig(
      '0xB60842E9DaBCd1C52e354ac30E82a97661cB7E89',
      '0x82B30194bEae06D991Bc71850F949ec8cB7E0CB7',
      '0x63198DC0B2E0E115f5A38F218389FC9C0Bcbc62D',
    ),
  },
  [chainIds.plasma]: {
    grantDefaultAdminRole: {
      acAdminAddress: '0xd4195CF4df289a4748C1A7B6dDBE770e27bA1227',
    },
    timelock: {
      minDelay: 7 * DAY,
      proposer: '0xB60842E9DaBCd1C52e354ac30E82a97661cB7E89',
    },
    safes: defaultSafeConfig(
      '0xB60842E9DaBCd1C52e354ac30E82a97661cB7E89',
      '0x82B30194bEae06D991Bc71850F949ec8cB7E0CB7',
      '0x63198DC0B2E0E115f5A38F218389FC9C0Bcbc62D',
    ),
  },
  [chainIds.bsc]: {
    grantDefaultAdminRole: {
      acAdminAddress: '0xd4195CF4df289a4748C1A7B6dDBE770e27bA1227',
    },
    timelock: {
      minDelay: 7 * DAY,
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
    safes: defaultSafeConfig(
      '0xB60842E9DaBCd1C52e354ac30E82a97661cB7E89',
      '0x82B30194bEae06D991Bc71850F949ec8cB7E0CB7',
      '0x63198DC0B2E0E115f5A38F218389FC9C0Bcbc62D',
      { revokeDefaultAdmin: true },
    ),
  },
  [chainIds.scroll]: {
    grantDefaultAdminRole: {
      acAdminAddress: '0xd4195CF4df289a4748C1A7B6dDBE770e27bA1227',
    },
    timelock: {
      minDelay: 7 * DAY,
      proposer: '0xB60842E9DaBCd1C52e354ac30E82a97661cB7E89',
    },
    safes: defaultSafeConfig(
      '0xB60842E9DaBCd1C52e354ac30E82a97661cB7E89',
      '0x82B30194bEae06D991Bc71850F949ec8cB7E0CB7',
      '0x63198DC0B2E0E115f5A38F218389FC9C0Bcbc62D',
    ),
  },
  [chainIds.monad]: {
    grantDefaultAdminRole: {
      acAdminAddress: '0xd4195CF4df289a4748C1A7B6dDBE770e27bA1227',
    },
    timelock: {
      minDelay: 7 * DAY,
      proposer: '0xB60842E9DaBCd1C52e354ac30E82a97661cB7E89',
    },
    safes: defaultSafeConfig(
      '0xB60842E9DaBCd1C52e354ac30E82a97661cB7E89',
      '0x82B30194bEae06D991Bc71850F949ec8cB7E0CB7',
      '0x63198DC0B2E0E115f5A38F218389FC9C0Bcbc62D',
    ),
  },
  [chainIds.injective]: {
    grantDefaultAdminRole: {
      acAdminAddress: '0xd4195CF4df289a4748C1A7B6dDBE770e27bA1227',
    },
    timelock: {
      minDelay: 7 * DAY,
      proposer: '0xAD8bea0c137012021EEAF6486C42074701c5038E',
    },
    safes: defaultSafeConfig(
      '0xAD8bea0c137012021EEAF6486C42074701c5038E',
      '0xD658c148C6f74Ca3217e614Cf474a44950226142',
      '0x3246f439505E9D1e62994a5715aFdCfb345c9bf7',
    ),
  },
  [chainIds.optimism]: {
    grantDefaultAdminRole: {
      acAdminAddress: '0xd4195CF4df289a4748C1A7B6dDBE770e27bA1227',
    },
    timelock: {
      minDelay: 7 * DAY,
      proposer: '0xB60842E9DaBCd1C52e354ac30E82a97661cB7E89',
    },
    safes: defaultSafeConfig(
      '0xB60842E9DaBCd1C52e354ac30E82a97661cB7E89',
      '0x82B30194bEae06D991Bc71850F949ec8cB7E0CB7',
      '0x63198DC0B2E0E115f5A38F218389FC9C0Bcbc62D',
    ),
  },
  [chainIds.ink]: {
    grantDefaultAdminRole: {
      acAdminAddress: '0xd4195CF4df289a4748C1A7B6dDBE770e27bA1227',
    },
    timelock: {
      minDelay: 7 * DAY,
      proposer: '0xB60842E9DaBCd1C52e354ac30E82a97661cB7E89',
    },
    safes: defaultSafeConfig(
      '0xB60842E9DaBCd1C52e354ac30E82a97661cB7E89',
      '0x82B30194bEae06D991Bc71850F949ec8cB7E0CB7',
      '0x63198DC0B2E0E115f5A38F218389FC9C0Bcbc62D',
    ),
  },
  [chainIds.xlayer]: {
    grantDefaultAdminRole: {
      acAdminAddress: '0xd4195CF4df289a4748C1A7B6dDBE770e27bA1227',
    },
    timelock: {
      minDelay: 7 * DAY,
      proposer: '0xB60842E9DaBCd1C52e354ac30E82a97661cB7E89',
    },
    safes: defaultSafeConfig(
      '0xB60842E9DaBCd1C52e354ac30E82a97661cB7E89',
      '0x82B30194bEae06D991Bc71850F949ec8cB7E0CB7',
      '0x63198DC0B2E0E115f5A38F218389FC9C0Bcbc62D',
    ),
  },
  [chainIds.robinhood]: {
    grantDefaultAdminRole: {
      acAdminAddress: '0xd4195CF4df289a4748C1A7B6dDBE770e27bA1227',
    },
    timelock: {
      minDelay: 7 * DAY,
      proposer: '0x563e0fc290D535fC5549873aEcE97A16b001B9eD',
    },
    safes: defaultSafeConfig(
      '0x563e0fc290D535fC5549873aEcE97A16b001B9eD',
      '0x1EAFC8Db09345084e8F567a85eb8B701B5070306',
      '0x63198DC0B2E0E115f5A38F218389FC9C0Bcbc62D',
    ),
  },
  [chainIds.arbitrum]: {
    safes: defaultSafeConfig(
      '0xB60842E9DaBCd1C52e354ac30E82a97661cB7E89',
      '0x82B30194bEae06D991Bc71850F949ec8cB7E0CB7',
      '0x63198DC0B2E0E115f5A38F218389FC9C0Bcbc62D',
    ),
  },
};
