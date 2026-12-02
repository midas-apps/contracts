import { BigNumber, constants, utils } from 'ethers';
import {
  ArrayLiteralExpression,
  Node,
  ObjectLiteralExpression,
  SourceFile,
  SyntaxKind,
} from 'ts-morph';
import { z } from 'zod';

import { execFileSync, ExecFileSyncOptions } from 'child_process';
import path from 'path';
import readline from 'readline';

// ─── Report ──────────────────────────────────────────────────────────────────

/** Prints the message and exits without writing anything */
export const abort = (message: string): never => {
  console.error(`\n✖ ${message}\nNothing was written.`);
  process.exit(1);
};

/**
 * Collects the import results. Errors abort the import before anything is
 * written; unsupported items and warnings are printed after the update
 */
export class Report {
  errors: string[] = [];
  unsupported: string[] = [];
  warnings: string[] = [];
  changes: string[] = [];

  error(path: string, message: string) {
    this.errors.push(`${path}: ${message}`);
  }

  notSupported(path: string, message: string) {
    this.unsupported.push(`${path}: ${message}`);
  }

  warn(message: string) {
    this.warnings.push(message);
  }

  printErrorsAndAbort(): never {
    console.error(
      `\n✖ The config has ${this.errors.length} error(s), nothing was written:`,
    );
    for (const e of this.errors) console.error(`  - ${e}`);
    process.exit(1);
  }

  printSummary(file: string) {
    const section = (title: string, items: string[]) => {
      if (!items.length) return;
      console.log(`\n${title} (${items.length}):`);
      for (const item of items) console.log(`  - ${item}`);
    };

    if (this.changes.length) {
      section(`Updated ${file}`, this.changes);
    } else {
      console.log(`\n${file} already matches the config, nothing changed`);
    }
    section('Warnings', this.warnings);
    section(
      'Not supported by the repo configs (not imported)',
      this.unsupported,
    );
  }
}

/** Adds the zod issues to the report as errors */
export const reportZodIssues = (
  report: Report,
  error: z.ZodError,
  prefix = '',
) => {
  for (const issue of error.issues) {
    const issuePath = [prefix, ...issue.path.map(String)]
      .filter(Boolean)
      .join('.');
    report.error(issuePath || '(root)', issue.message);
  }
};

// ─── Input ───────────────────────────────────────────────────────────────────

/**
 * Brace depth of the text outside JSON strings, used to detect the end of
 * the pasted JSON
 */
const createDepthCounter = () => {
  let depth = 0;
  let inString = false;
  let escaped = false;
  let started = false;

  return {
    push(chunk: string) {
      for (const c of chunk) {
        if (inString) {
          if (escaped) escaped = false;
          else if (c === '\\') escaped = true;
          else if (c === '"') inString = false;
          continue;
        }
        if (c === '"') inString = true;
        else if (c === '{' || c === '[') {
          depth++;
          started = true;
        } else if (c === '}' || c === ']') depth--;
      }
    },
    get complete() {
      return started && depth <= 0;
    },
  };
};

/**
 * Reads the JSON pasted to stdin. Input ends once the top-level JSON value
 * is closed (or on Ctrl-D)
 */
export const readPastedJson = async (what: string) => {
  console.log(
    `Paste the ${what} config JSON (the input ends when the JSON is closed, or press Ctrl-D):`,
  );

  const rl = readline.createInterface({
    input: process.stdin,
    terminal: false,
  });

  const counter = createDepthCounter();
  const lines: string[] = [];

  await new Promise<void>((resolve) => {
    rl.on('line', (line) => {
      lines.push(line);
      counter.push(line + '\n');
      if (counter.complete) rl.close();
    });
    rl.on('close', resolve);
  });

  const text = lines.join('\n').trim();

  if (!text) abort('No config was pasted');

  let data: unknown;
  try {
    data = JSON.parse(text);
  } catch (e) {
    abort(`The pasted config is not valid JSON: ${String(e)}`);
  }

  return { text, data };
};

/**
 * Paths of keys repeated within one object of a valid JSON text:
 * `JSON.parse` silently keeps the last one
 */
export const duplicateJsonKeys = (text: string): string[] => {
  const duplicates: string[] = [];
  const stack: Array<{ keys?: Set<string>; path: string }> = [];
  let lastKeyPath = '';
  for (let i = 0; i < text.length; i++) {
    const c = text[i];
    if (c === '"') {
      let end = i + 1;
      while (text[end] !== '"') end += text[end] === '\\' ? 2 : 1;
      let next = end + 1;
      while (/\s/.test(text[next] ?? '')) next++;
      const top = stack[stack.length - 1];
      if (top?.keys && text[next] === ':') {
        const key = JSON.parse(text.slice(i, end + 1)) as string;
        lastKeyPath = top.path ? `${top.path}.${key}` : key;
        if (top.keys.has(key)) duplicates.push(lastKeyPath);
        else top.keys.add(key);
      }
      i = end;
    } else if (c === '{' || c === '[') {
      const top = stack[stack.length - 1];
      const keyPath = top && !top.keys ? top.path : lastKeyPath;
      stack.push({ keys: c === '{' ? new Set() : undefined, path: keyPath });
    } else if (c === '}' || c === ']') {
      stack.pop();
    }
  }
  return duplicates;
};

/** Aborts when the file has uncommitted (or untracked) changes */
export const ensureGitClean = (root: string, file: string) => {
  const relative = path.relative(root, file);
  const status = execFileSync(
    'git',
    ['status', '--porcelain', '--', relative],
    { cwd: root, encoding: 'utf8' },
  ).trim();

  if (status) {
    abort(
      `${relative} has uncommitted changes, commit or stash them first:\n${status}`,
    );
  }
};

export const lintAndFormatTs = (file: string) => {
  const options: ExecFileSyncOptions = {
    stdio: ['ignore', 'ignore', 'inherit'],
  };
  execFileSync('yarn', ['prettier', file, '--write'], options);
  execFileSync('yarn', ['exec', 'eslint', file, '--fix'], options);
};

// ─── Values ──────────────────────────────────────────────────────────────────

/**
 * Normalizes a config value for comparison: numbers, BigNumbers and numeric
 * strings to decimal strings, addresses to lower case
 */
export const normalize = (value: unknown): unknown => {
  if (value === undefined || value === null) return undefined;
  if (BigNumber.isBigNumber(value)) return value.toString();
  if (typeof value === 'number' || typeof value === 'bigint')
    return String(value);
  if (typeof value === 'string')
    return /^0x[0-9a-fA-F]{40}$/.test(value) ? value.toLowerCase() : value;
  if (Array.isArray(value)) return value.map(normalize);
  if (typeof value === 'object') {
    return Object.fromEntries(
      Object.entries(value as Record<string, unknown>)
        .filter(([, v]) => v !== undefined)
        .sort(([a], [b]) => a.localeCompare(b))
        .map(([k, v]) => [k, normalize(v)]),
    );
  }
  return value;
};

const stableKey = (value: unknown) => JSON.stringify(normalize(value));

export const isSameValue = (a: unknown, b: unknown, unordered = false) => {
  if (unordered && Array.isArray(a) && Array.isArray(b)) {
    return (
      JSON.stringify(a.map(stableKey).sort()) ===
      JSON.stringify(b.map(stableKey).sort())
    );
  }
  return stableKey(a) === stableKey(b);
};

export const isZeroAddress = (value: string) =>
  value.toLowerCase() === constants.AddressZero;

export const sameAddress = (a?: string, b?: string) =>
  !!a && !!b && a.toLowerCase() === b.toLowerCase();

// ─── Code ────────────────────────────────────────────────────────────────────

/** Code snippets of config values */
export const code = {
  str: (value: string) => `'${value}'`,
  address: (value: string) => `'${utils.getAddress(value)}'`,
  bool: (value: boolean) => String(value),
  num: (value: string | number) => String(value),
  /**
   * An unsigned integer of any size: `constants.MaxUint256` for max uint, a
   * plain number while it is exact as one, a string otherwise (a number
   * literal would lose precision)
   */
  uint: (value: string) => {
    const bn = BigNumber.from(value);
    if (bn.eq(constants.MaxUint256)) return 'constants.MaxUint256';
    // as a string: BigNumber rejects the number itself as unsafe
    return bn.lte(String(Number.MAX_SAFE_INTEGER))
      ? bn.toString()
      : `'${bn.toString()}'`;
  },
  /** `parseUnits('<value>', decimals)`, `constants.MaxUint256` for max uint */
  units: (value: string, decimals: number) => {
    const bn = BigNumber.from(value);
    if (bn.eq(constants.MaxUint256)) return 'constants.MaxUint256';
    const formatted = utils.formatUnits(bn, decimals).replace(/\.0$/, '');
    return `parseUnits('${formatted}', ${decimals})`;
  },
  object: (props: Record<string, string | undefined>) =>
    `{ ${Object.entries(props)
      .filter(([, v]) => v !== undefined)
      .map(([k, v]) => `${k}: ${v}`)
      .join(', ')} }`,
  array: (items: string[]) => `[${items.join(', ')}]`,
};

// ─── Edit plan ───────────────────────────────────────────────────────────────

/**
 * A value to set. `value` is compared with the current config value (see
 * `isSameValue`); `code` is written when they differ. A function `code`
 * receives the current initializer, e.g. to keep the source of unchanged
 * array elements
 */
export type PlanValue = {
  kind: 'value';
  value: unknown;
  code: string | ((current?: Node) => string);
  unordered?: boolean;
};

/** Object merged property by property into the current object literal */
export type PlanObject = {
  kind: 'object';
  props: Record<string, PlanNode>;
  /** code of the object when it does not exist yet, default `{}` */
  createCode?: string;
  /**
   * the current object, if any, is not updated but written anew from the
   * plan: none of its settings is kept
   */
  replace?: boolean;
};

export type PlanRemove = { kind: 'remove' };

export type PlanNode = PlanValue | PlanObject | PlanRemove;

export const planValue = (
  value: unknown,
  valueCode: PlanValue['code'],
  unordered?: boolean,
): PlanValue => ({ kind: 'value', value, code: valueCode, unordered });

export const planObject = (
  props: Record<string, PlanNode> = {},
): PlanObject => ({ kind: 'object', props });

export const planRemove: PlanRemove = { kind: 'remove' };

/** Gets (creates) the nested plan object at `keys` */
export const planPath = (root: PlanObject, ...keys: string[]): PlanObject => {
  let node = root;
  for (const key of keys) {
    const child = node.props[key];
    if (!child) {
      node.props[key] = planObject();
    } else if (child.kind !== 'object') {
      throw new Error(`plan conflict at ${keys.join('.')}`);
    }
    node = node.props[key] as PlanObject;
  }
  return node;
};

const propName = (key: string) =>
  /^[A-Za-z_$][\w$]*$/.test(key) || key.startsWith('[') ? key : `'${key}'`;

/** Property assignment of an object literal by name (quotes ignored) */
export const getPropertyAssignment = (
  obj: ObjectLiteralExpression,
  key: string,
  label: string,
) => {
  const prop = obj
    .getProperties()
    .find(
      (p) =>
        (Node.isPropertyAssignment(p) ||
          Node.isShorthandPropertyAssignment(p)) &&
        p.getName().replace(/^['"]|['"]$/g, '') === key,
    );

  if (!prop) return undefined;

  if (!Node.isPropertyAssignment(prop)) {
    throw new Error(`${label}: shorthand property, edit it manually`);
  }

  return prop;
};

export const getObjectLiteral = (node: Node | undefined, label: string) => {
  const obj = node?.asKind(SyntaxKind.ObjectLiteralExpression);
  if (!obj) {
    throw new Error(
      `${label} is not an inline object literal (${node
        ?.getText()
        .slice(0, 40)}...), edit it manually`,
    );
  }
  if (obj.getProperties().some((p) => Node.isSpreadAssignment(p))) {
    throw new Error(`${label} uses a spread, edit it manually`);
  }
  return obj;
};

export const getArrayLiteral = (
  node: Node | undefined,
  label: string,
  expectedLength: number,
): ArrayLiteralExpression => {
  const arr = node?.asKind(SyntaxKind.ArrayLiteralExpression);
  if (!arr || arr.getElements().length !== expectedLength) {
    throw new Error(
      `${label} is not an inline array literal matching the config, edit it manually`,
    );
  }
  return arr;
};

const shortText = (text: string) => {
  const oneLine = text.replace(/\s+/g, ' ');
  return oneLine.length > 120 ? `${oneLine.slice(0, 117)}...` : oneLine;
};

/**
 * Applies the plan to the object literal. `current` is the evaluated config
 * value of the object. Changes are logged to the report
 */
export const applyPlan = (
  obj: ObjectLiteralExpression,
  plan: PlanObject,
  current: Record<string, unknown> | undefined,
  label: string,
  report: Report,
) => {
  for (const [key, node] of Object.entries(plan.props)) {
    const keyLabel = label ? `${label}.${key}` : key;
    const prop = getPropertyAssignment(obj, key, keyLabel);
    const currentValue = current?.[key];

    if (node.kind === 'remove') {
      if (prop) {
        report.changes.push(
          `${keyLabel}: removed (was ${shortText(
            prop.getInitializer()?.getText() ?? '',
          )})`,
        );
        prop.remove();
      }
      continue;
    }

    if (node.kind === 'object') {
      if (!Object.keys(node.props).length) continue;

      let child: ObjectLiteralExpression;
      const replaced = !!prop && !!node.replace;
      if (replaced) {
        report.changes.push(
          `${keyLabel}: replaced (was ${shortText(
            prop.getInitializer()?.getText() ?? '',
          )})`,
        );
        prop.setInitializer(node.createCode ?? '{}');
        child = getObjectLiteral(prop.getInitializer(), keyLabel);
      } else if (prop) {
        child = getObjectLiteral(prop.getInitializer(), keyLabel);
      } else {
        child = getObjectLiteral(
          obj
            .addPropertyAssignment({
              name: propName(key),
              initializer: node.createCode ?? '{}',
            })
            .getInitializer(),
          keyLabel,
        );
        report.changes.push(`${keyLabel}: added`);
      }

      applyPlan(
        child,
        node,
        replaced
          ? undefined
          : (currentValue as Record<string, unknown> | undefined),
        keyLabel,
        report,
      );

      // drop objects emptied by removals
      const hasRemovals = Object.values(node.props).some(
        (p) => p.kind === 'remove',
      );
      if (prop && hasRemovals && !child.getProperties().length) {
        prop.remove();
        report.changes.push(`${keyLabel}: removed (empty)`);
      }
      continue;
    }

    if (
      currentValue !== undefined &&
      isSameValue(currentValue, node.value, node.unordered)
    ) {
      continue;
    }

    const initializer = prop?.getInitializer();
    const newCode =
      typeof node.code === 'function' ? node.code(initializer) : node.code;

    if (prop) {
      report.changes.push(
        `${keyLabel}: ${shortText(initializer?.getText() ?? '')} -> ${shortText(
          newCode,
        )}`,
      );
      prop.setInitializer(newCode);
    } else {
      report.changes.push(`${keyLabel}: (none) -> ${shortText(newCode)}`);
      obj.addPropertyAssignment({ name: propName(key), initializer: newCode });
    }
  }
};

/** Adds the named imports the generated code uses */
export const ensureImports = (file: SourceFile) => {
  const text = file.getFullText();
  const required = [
    { name: 'parseUnits', module: 'ethers/lib/utils', used: /parseUnits\(/ },
    { name: 'constants', module: 'ethers', used: /constants\.MaxUint256/ },
  ];

  for (const { name, module, used } of required) {
    if (!used.test(text)) continue;

    const imported = file
      .getImportDeclarations()
      .some((d) => d.getNamedImports().some((n) => n.getName() === name));
    if (imported) continue;

    const declaration = file
      .getImportDeclarations()
      .find((d) => d.getModuleSpecifierValue() === module);
    if (declaration) declaration.addNamedImport(name);
    else
      file.insertImportDeclaration(0, {
        namedImports: [name],
        moduleSpecifier: module,
      });
  }
};
