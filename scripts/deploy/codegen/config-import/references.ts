import { utils } from 'ethers';

import { MTokenName, PaymentTokenName } from '../../../../config';
import { V2VaultType, v2VaultTypes } from '../../../../config/constants/vaults';
import { isMTokenName, isPaymentTokenName } from '../../../../helpers/utils';

/**
 * Registry references of the imported configs. A config written before its
 * contracts are deployed may name an address by
 * its path in the network object of `addresses.ts`, e.g.
 * `mTBILL.depositVaultV2` or `paymentTokens.usdc.token`. Anything in an
 * address slot that is not `0x` plus 40 hex digits is a reference (40 hex
 * digits without the `0x` are rejected: an address missing its prefix)
 */

export const ADDRESS_RE = /^0x[0-9a-fA-F]{40}$/;
/** A dotted path of identifiers; 40 hex digits alone are an address missing its `0x`, not a path */
export const REFERENCE_RE =
  /^(?![0-9a-fA-F]{40}$)[A-Za-z_$][\w$]*(\.[A-Za-z_$][\w$]*)*$/;

export const isReference = (value: unknown): value is string =>
  typeof value === 'string' &&
  !ADDRESS_RE.test(value) &&
  REFERENCE_RE.test(value);

// ─── Address slots ───────────────────────────────────────────────────────────

/**
 * Where the addresses of a config are: `one` a single address, `many` an
 * array, `{ $keys }` a record keyed by address, `{ $each }` a record of other
 * keys, any other object fixed fields
 */
export type SlotSpec =
  | 'one'
  | 'many'
  | { $keys: true; $values?: SlotSpec }
  | { $each: SlotSpec }
  | { [field: string]: SlotSpec };

const roleEntry: SlotSpec = { holders: 'many' };
const granular: SlotSpec = {
  $each: { $keys: true, $values: { $each: roleEntry } },
};
const rolesLayerSlots = {
  masterRoles: { $each: roleEntry },
  granularOperatorRoles: granular,
  granularPermissionRoles: granular,
};
/** the base roles and their `v2` layer */
const rolesSlots: SlotSpec = { ...rolesLayerSlots, v2: rolesLayerSlots };
/** the base data feed and its `v2` layer */
const dataFeedSlots: SlotSpec = {
  aggregator: 'one',
  v2: { aggregator: 'one', sequencerUptimeAggregator: 'one' },
};

// prettier-ignore
const VAULT_ONE = ['tokensReceiver', 'sanctionsList', 'feeRecipient', 'requestRedeemer', 'liquidityProvider', 'loanLp', 'loanRepaymentAddress', 'loanSwapperVault', 'mTokenDepositVault', 'redemptionVault', 'depositVault', 'usycTeller'];

const vaultSlots: SlotSpec = {
  ...Object.fromEntries(VAULT_ONE.map((f) => [f, 'one' as const])),
  dataFeed: dataFeedSlots,
  paymentTokens: 'many',
  aavePools: { $keys: true, $values: 'one' },
  morphoVaults: { $keys: true, $values: 'one' },
};

/** Slots of a token config; vault sections are recognized by `isVaultKey` */
export const tokenConfigSlots = (
  cfg: Record<string, unknown>,
  isVaultKey: (key: string) => boolean,
): SlotSpec => ({
  dataFeed: dataFeedSlots,
  mToken: {
    v2: { clawbackReceiver: 'one', walletBuckets: { $keys: true } },
  },
  expectedRoles: rolesSlots,
  ...Object.fromEntries(
    Object.keys(cfg)
      .filter(isVaultKey)
      .map((key) => [key, vaultSlots]),
  ),
});

export const networkConfigSlots: SlotSpec = {
  expectedRoles: rolesSlots,
  timelockManagerConfig: { securityCouncil: 'many' },
};

type Path = string[];

const isRecord = (v: unknown): v is Record<string, unknown> =>
  !!v && typeof v === 'object' && !Array.isArray(v);

/** Copy of `value` with every address of `spec` replaced by `visit` */
const mapSlots = (
  value: unknown,
  spec: SlotSpec,
  visit: (value: string, path: Path) => string,
  path: Path = [],
): unknown => {
  if (spec === 'one')
    return typeof value === 'string' ? visit(value, path) : value;
  if (spec === 'many') {
    if (!Array.isArray(value)) return value;
    return value.map((v, i) =>
      typeof v === 'string' ? visit(v, [...path, String(i)]) : v,
    );
  }
  if (!isRecord(value)) return value;
  if ('$keys' in spec) {
    const values = (spec as { $values?: SlotSpec }).$values;
    return Object.fromEntries(
      Object.entries(value).map(([k, v]) => [
        visit(k, [...path, k]),
        values ? mapSlots(v, values, visit, [...path, k]) : v,
      ]),
    );
  }
  if ('$each' in spec) {
    const each = (spec as { $each: SlotSpec }).$each;
    return Object.fromEntries(
      Object.entries(value).map(([k, v]) => [
        k,
        mapSlots(v, each, visit, [...path, k]),
      ]),
    );
  }
  const out: Record<string, unknown> = { ...value };
  for (const [field, sub] of Object.entries(spec as Record<string, SlotSpec>))
    if (field in value)
      out[field] = mapSlots(value[field], sub, visit, [...path, field]);
  return out;
};

/** Address at the reference path of a network object of `addresses.ts` */
export const lookupReference = (
  network: unknown,
  reference: string,
): string | undefined => {
  let node: unknown = network;
  for (const part of reference.split('.')) {
    if (!isRecord(node) || !Object.prototype.hasOwnProperty.call(node, part))
      return undefined;
    node = node[part];
  }
  if (isRecord(node) && typeof node.address === 'string') node = node.address;
  return typeof node === 'string' && ADDRESS_RE.test(node)
    ? // lower case first: an address written with another checksum (e.g. a
      // chain specific one) is still that address
      utils.getAddress(node.toLowerCase())
    : undefined;
};

/**
 * Replaces the references of `value` that resolve in the network object of
 * `addresses.ts`. The others are kept as they are, for the import to write
 * their symbolic form (see `vaultReference`, `paymentTokenReference`) or to
 * report them, and listed with their paths
 */
export const resolveReferences = <T>(
  value: T,
  spec: SlotSpec,
  network: unknown,
) => {
  const unresolved: { path: string; reference: string }[] = [];
  const resolved = mapSlots(value, spec, (v, path) => {
    if (!isReference(v)) return v;
    const address = lookupReference(network, v);
    if (!address) unresolved.push({ path: path.join('.'), reference: v });
    return address ?? v;
  }) as T;
  return { value: resolved, unresolved };
};

// ─── Symbolic forms ──────────────────────────────────────────────────────────

/**
 * The v2 vault a reference names, e.g. `mTBILL.redemptionVaultV2` →
 * `{ mToken: 'mTBILL', type: 'redemptionVault' }`
 */
export const vaultReference = (
  reference: string,
): { mToken: MTokenName; type: V2VaultType } | undefined => {
  const match = /^(\w+)\.(\w+)V2$/.exec(reference);
  if (!match || !isMTokenName(match[1])) return undefined;
  const type = match[2] as V2VaultType;
  if (!v2VaultTypes.includes(type)) return undefined;
  return { mToken: match[1] as MTokenName, type };
};

/** The payment token a reference names: `paymentTokens.usdc.token` → `usdc` */
export const paymentTokenReference = (
  reference: string,
): PaymentTokenName | undefined => {
  const name = /^paymentTokens\.(\w+)\.token$/.exec(reference)?.[1];
  return name && isPaymentTokenName(name) ? name : undefined;
};
