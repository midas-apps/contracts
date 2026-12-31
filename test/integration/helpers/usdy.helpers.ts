import {
  setBalance,
  setStorageAt,
  stopImpersonatingAccount,
} from '@nomicfoundation/hardhat-network-helpers';
import { expect } from 'chai';
import { BigNumber, Contract, ContractReceipt, Signer, utils } from 'ethers';
import { artifacts, ethers, network } from 'hardhat';

import { MAINNET_ADDRESSES } from './mainnet-addresses';

export const block = 26736088;
export const blockHash =
  '0x684b9a0aa61b8ca9f66d0a16355399ac8030577b001d1f298d067a7f96dd2146';
export const buyer = utils.id('USDY_TEST_BUYER');
export const seller = utils.id('USDY_TEST_SELLER');
export const usd = utils.parseEther;
export const cash = (value: string) => utils.parseUnits(value, 6);
export const unit = usd('1');

export async function assertUsdyFork() {
  if (network.name !== 'hardhat') throw new Error('Local Hardhat required');
  const meta = await network.provider.send('hardhat_metadata');
  expect(meta.chainId).to.equal(31337);
  expect(meta.forkedNetwork?.chainId, 'Pinned Ethereum fork required').to.equal(
    1,
  );
  expect(meta.forkedNetwork.forkBlockNumber).to.equal(block);
  expect(meta.forkedNetwork.forkBlockHash).to.equal(blockHash);
}

export async function ondoContracts() {
  await assertUsdyFork();
  const tokenAbi = [
    'function decimals() view returns (uint8)',
    'function totalSupply() view returns (uint256)',
    'function balanceOf(address) view returns (uint256)',
    'function allowance(address,address) view returns (uint256)',
    'function approve(address,uint256) returns (bool)',
    'function transfer(address,uint256) returns (bool)',
    'event Transfer(address indexed from,address indexed to,uint256 amount)',
    'event Approval(address indexed owner,address indexed spender,uint256 amount)',
  ];
  const usdc = new Contract(MAINNET_ADDRESSES.USDC, tokenAbi, ethers.provider);
  const usdy = new Contract(MAINNET_ADDRESSES.USDY, tokenAbi, ethers.provider);
  const manager = new Contract(
    MAINNET_ADDRESSES.USDY_MANAGER,
    [
      ...(await artifacts.readArtifact('IUSDYManager')).abi,
      'function ondoTokenRouter() view returns (address)',
      'function ondoRateLimiter() view returns (address)',
      'function minimumDepositUSD() view returns (uint256)',
      'function minimumRwaPrice() view returns (uint256)',
      'function subscribePaused() view returns (bool)',
      'function redeemPaused() view returns (bool)',
      'function acceptedSubscriptionTokens(address) view returns (bool)',
      'function acceptedRedemptionTokens(address) view returns (bool)',
      'error RwaReceiveAmountTooSmall()',
      'error ReceiveAmountTooSmall()',
      'error DepositAmountTooSmall()',
      'error UserNotRegistered()',
      'event Subscription(address indexed subscriber, bytes32 indexed subscriberId, uint256 rwaAmount, address depositToken, uint256 depositAmount, uint256 depositUSDValue, uint256 fee)',
      'event Redemption(address indexed redeemer, bytes32 indexed redeemerId, uint256 rwaAmount, address receivingToken, uint256 receiveTokenAmount, uint256 redemptionUSDValue, uint256 fee)',
    ],
    ethers.provider,
  );
  const registry = new Contract(
    await manager.ondoIDRegistry(),
    [
      'function getRegisteredID(address,address) view returns (bytes32)',
      'function rwaRole(address) view returns (bytes32)',
      'function getRoleMemberCount(bytes32) view returns (uint256)',
      'function getRoleMember(bytes32,uint256) view returns (address)',
      'function hasRole(bytes32,address) view returns (bool)',
      'function setUserID(address,address[],bytes32)',
      'function removeUserAddresses(address,address[])',
    ],
    ethers.provider,
  );
  const oracle = await ethers.getContractAt(
    'IOndoOracle',
    await manager.ondoOracle(),
  );
  const router = await manager.ondoTokenRouter();
  for (const address of [
    usdc.address,
    usdy.address,
    manager.address,
    registry.address,
    oracle.address,
    router,
    await manager.ondoRateLimiter(),
    await manager.ondoSubscriptionFees(),
    await manager.ondoRedemptionFees(),
  ])
    expect(await ethers.provider.getCode(address)).not.to.equal('0x');
  expect(await manager.rwaToken()).to.equal(usdy.address);
  expect(await usdc.decimals()).to.equal(6);
  expect(await usdy.decimals()).to.equal(18);
  expect(await manager.acceptedSubscriptionTokens(usdc.address)).to.equal(true);
  expect(await manager.acceptedRedemptionTokens(usdc.address)).to.equal(true);
  expect(await manager.subscribePaused()).to.equal(false);
  expect(await manager.redeemPaused()).to.equal(false);
  expect(await manager.minimumDepositUSD()).to.equal(unit);
  expect(await manager.minimumRedemptionUSD()).to.equal(unit);
  expect(await oracle.getAssetPrice(usdc.address)).to.equal(unit);
  expect(await oracle.getAssetPrice(usdy.address)).to.be.gte(
    await manager.minimumRwaPrice(),
  );

  const role = await registry.rwaRole(usdy.address);
  expect(await registry.getRoleMemberCount(role)).to.be.gt(0);
  const id = (account: string) =>
    registry.getRegisteredID(usdy.address, account);
  const register = async (accounts: string[], value?: string) => {
    const member = await registry.getRoleMember(role, 0);
    expect(await registry.hasRole(role, member)).to.equal(true);
    await asAccount(member, async (signer) => {
      const admin = registry.connect(signer);
      if (value) await admin.setUserID(usdy.address, accounts, value);
      else await admin.removeUserAddresses(usdy.address, accounts);
    });
    for (const a of accounts)
      expect(await id(a)).to.equal(value ?? ethers.constants.HashZero);
  };
  return { manager, registry, usdc, usdy, oracle, id, register, router };
}

export async function asAccount<T>(
  account: string,
  run: (signer: Signer) => Promise<T>,
) {
  await assertUsdyFork();
  await setBalance(account, usd('10'));
  const signer = await ethers.getImpersonatedSigner(account);
  try {
    return await run(signer);
  } finally {
    await stopImpersonatingAccount(account);
  }
}

// On this USDC implementation the low bits of slot 9 hold the ERC20 balance.
// Seed only the synthetic payer, never Ondo, the router or the vaults.
export async function fundUser(usdc: Contract, user: string) {
  await assertUsdyFork();
  expect(await usdc.balanceOf(user)).to.equal(0);
  const slot = utils.keccak256(
    utils.defaultAbiCoder.encode(['address', 'uint256'], [user, 9]),
  );
  const amount = cash('10000');
  await setStorageAt(usdc.address, slot, amount);
  expect(await usdc.balanceOf(user)).to.equal(amount);
}

export function events(
  receipt: ContractReceipt,
  contract: Contract,
  event: string,
) {
  const topic = contract.interface.getEventTopic(event);
  return receipt.logs
    .filter((l) => l.address === contract.address && l.topics[0] === topic)
    .map((l) => contract.interface.parseLog(l).args);
}

export function ceil(n: BigNumber, d: BigNumber) {
  return n.add(d).sub(1).div(d);
}

// Check every external USDC endpoint against its balance delta at settlement.
export async function checkRoute(
  receipt: ContractReceipt,
  token: Contract,
  manager: Contract,
  router: string,
  vault: Contract,
  amount: BigNumber,
  buy: boolean,
  user: string,
) {
  const transfers = events(receipt, token, 'Transfer');
  const legs = buy
    ? [vault.address, manager.address, router]
    : [router, manager.address, vault.address];
  for (let i = 0; i < 2; i++) {
    const matches = transfers.filter(
      (t) => t.from === legs[i] && t.to === legs[i + 1],
    );
    expect(matches).to.have.length(1);
    expect(matches[0].amount).to.equal(amount);
  }
  const net = new Map<string, BigNumber>();
  for (const t of transfers) {
    for (const [a, delta] of [
      [t.from, t.amount.mul(-1)],
      [t.to, t.amount],
    ] as const) {
      net.set(a, (net.get(a) ?? ethers.constants.Zero).add(delta));
    }
  }
  let counterparty = ethers.constants.Zero;
  for (const [a, delta] of net) {
    if (delta.isZero() || a === user || a === vault.address) continue;
    const before = await token.balanceOf(a, {
      blockTag: receipt.blockNumber - 1,
    });
    expect(
      (await token.balanceOf(a, { blockTag: receipt.blockNumber })).sub(before),
    ).to.equal(delta);
    counterparty = counterparty.add(delta);
  }
  expect(counterparty).to.equal(buy ? amount : amount.mul(-1));
}

// Set only the synthetic user's tariff on the disposable fork.
export async function setUserTariff(
  module: string,
  id: string,
  bps: number,
  waived = false,
) {
  await assertUsdyFork();
  const fees = new Contract(
    module,
    [
      'function FEE_MANAGER_ROLE() view returns (bytes32)',
      'function DEFAULT_ADMIN_ROLE() view returns (bytes32)',
      'function getRoleMemberCount(bytes32) view returns (uint256)',
      'function getRoleMember(bytes32,uint256) view returns (address)',
      'function hasRole(bytes32,address) view returns (bool)',
      'function grantRole(bytes32,address)',
      'function setUserFeeOverride(address,address,bytes32,((bool active,uint256 flatFee,uint256 bpsFee) feeConfig,uint8 userFeeMode,uint256 limitVolume,uint256 currentVolume,uint256 lastReset,uint256 volumeWindow))',
    ],
    ethers.provider,
  );
  const { USDY, USDC } = MAINNET_ADDRESSES;
  const config = {
    feeConfig: { active: true, flatFee: 0, bpsFee: bps },
    userFeeMode: 0,
    limitVolume: waived ? usd('10000') : 0,
    currentVolume: 0,
    lastReset: (await ethers.provider.getBlock('latest')).timestamp,
    volumeWindow: 86400,
  };
  const role = await fees.FEE_MANAGER_ROLE();
  if ((await fees.getRoleMemberCount(role)).isZero()) {
    const admin = await fees.getRoleMember(await fees.DEFAULT_ADMIN_ROLE(), 0);
    await asAccount(admin, (signer) =>
      fees.connect(signer).grantRole(role, admin),
    );
  }
  const member = await fees.getRoleMember(role, 0);
  expect(await fees.hasRole(role, member)).eq(true);
  await asAccount(member, (signer) =>
    fees.connect(signer).setUserFeeOverride(USDY, USDC, id, config),
  );
  const reader = await ethers.getContractAt('IOndoFees', module);
  const [general, personal] = await reader.getActiveFeeConfig(USDY, USDC, id);
  expect(general.active).eq(false);
  expect(personal.feeConfig.active).eq(true);
  expect(personal.feeConfig.flatFee).eq(0);
  expect(personal.feeConfig.bpsFee).eq(bps);
  expect(personal.limitVolume).eq(config.limitVolume);
}
