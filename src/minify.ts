import { dropParentheses, shortenComponents } from './expressions.ts';
import { needsSpace, type Token } from './lexer.ts';
import { isPredeclared, shortNames } from './names.ts';
import {
  type Declaration,
  type ModuleItem,
  type ResolvedModule,
  resolve,
  type Scope,
} from './resolver.ts';

export interface MinifyOptions {
  /**
   * Shorten names. `true` (default) renames everything that cannot be seen from outside the shader;
   * `'locals'` only what lives inside functions; `false` nothing.
   */
  readonly mangle?: boolean | 'locals';
  /**
   * Shorten the names of struct members too. Only for shaders whose buffers are laid out by hand: a
   * library that reads member names from the shader will not find them. Default `false`.
   */
  readonly members?: boolean;
  /** Remove module-scope declarations that no entry point can reach. Default `true`. */
  readonly deadCode?: boolean;
  /** Module-scope names to leave in place, neither renamed nor removed. Members of these names stay too. */
  readonly keep?: Iterable<string>;
}

/**
 * Minifies a WGSL module.
 *
 * Entry points, `override` constants, resource bindings and, unless `members` is set, struct members
 * keep their names. A module
 * without entry points, or one that uses names it does not declare, is taken as part of a larger
 * shader: only its function-local names are shortened and nothing is removed.
 *
 * @throws {WgslSyntaxError} when the source is not WGSL, for example because it still has to be
 * preprocessed.
 */
export function minify(source: string, options: MinifyOptions = {}): string {
  const { mangle = true, members = false, deadCode = true } = options;
  // A string is iterable too: as its letters, which nobody means.
  const keep = new Set(typeof options.keep === 'string' ? [options.keep] : options.keep);
  const { tokens, items, foreign, free, members: memberTokens } = resolve(source);
  const complete = foreign.size === 0 && items.some((item) => item.entryPoint);

  const kept = complete && deadCode ? reachable(items, keep) : items;
  const names = new Map<Declaration, string>();
  if (mangle) {
    const global = (item: ModuleItem): boolean =>
      complete && mangle === true && !item.root && !keep.has(item.declaration?.name ?? '');
    rename(kept, global, free, names);
  }

  const renamed = new Map<number, string>();
  for (const [declaration, name] of names) for (const i of declaration.tokens) renamed.set(i, name);
  if (members && complete && mangle === true) renameMembers(tokens, memberTokens, keep, renamed);
  const declared = declaredNames(items);

  const out: Token[] = [];
  for (const { start, end } of kept) {
    for (let i = start; i < end; i++) {
      const token = tokens[i] as Token;
      const name = renamed.get(i);
      if (name) {
        out.push({ ...token, text: name });
        continue;
      }
      if (token.text === ',' && i + 1 < end && /^[)}]$/.test(tokens[i + 1]?.text ?? '')) continue;
      const alias = shortType(tokens, i, declared);
      if (alias) {
        out.push({ ...token, text: alias });
        i += 2;
        // The list may close with the first half of `>>`; the other half closes the next one.
        const close = tokens[i + 1] as Token;
        if (close.text === '>>') out.push({ ...close, text: '>', start: close.start + 1 });
        i++;
        continue;
      }
      out.push(token.kind === 'number' ? { ...token, text: shortNumber(token.text) } : token);
    }
  }
  const short = dropParentheses(out);
  shortenComponents(short, declared);
  return print(short);
}

function print(tokens: readonly Token[]): string {
  let code = '';
  let previous: Token | undefined;
  for (const token of tokens) {
    if (previous && needsSpace(previous, token)) code += ' ';
    code += token.text;
    previous = token;
  }
  return code;
}

function reachable(items: readonly ModuleItem[], keep: ReadonlySet<string>): ModuleItem[] {
  const owner = new Map(items.map((item) => [item.declaration, item]));
  const live = new Set<ModuleItem>();
  const queue = items.filter((item) => item.root || keep.has(item.declaration?.name ?? ''));
  for (let item = queue.pop(); item; item = queue.pop()) {
    if (live.has(item)) continue;
    live.add(item);
    for (const used of item.uses) queue.push(owner.get(used) as ModuleItem);
  }
  return items.filter((item) => live.has(item));
}

/** Declarations that get one name, and the items in which that name is seen. */
interface Group {
  uses: number;
  readonly members: Declaration[];
  readonly items: Set<ModuleItem>;
}

/**
 * Chooses the new names. A local may be called like a global its function does not mention, but a name
 * is never reused where the old one was visible, and never equals a name that stays, whether the
 * module declares it or WGSL does, so nothing can be shadowed by accident.
 */
function rename(
  items: readonly ModuleItem[],
  isRenamed: (item: ModuleItem) => boolean,
  free: ReadonlySet<string>,
  names: Map<Declaration, string>,
): void {
  const taken = new Set(free);
  const globals = new Map<Declaration, Group>();
  for (const item of items) {
    const { declaration } = item;
    if (!declaration) continue;
    if (!isRenamed(item)) taken.add(declaration.name);
    else {
      const uses = declaration.tokens.length;
      globals.set(declaration, { uses, members: [declaration], items: new Set() });
    }
  }
  // Locals get slots: a nested scope counts on from its parent, scopes side by side share.
  const slots: Group[] = [];
  const assign = (item: ModuleItem, scope: Scope, first: number): void => {
    let next = first;
    for (const declaration of scope.declarations) {
      const slot = slots[next] ?? { uses: 0, members: [], items: new Set() };
      slots[next++] = slot;
      slot.uses += declaration.tokens.length;
      slot.members.push(declaration);
      slot.items.add(item);
    }
    for (const child of scope.children) assign(item, child, next);
  };
  for (const item of items) {
    if (item.scope) assign(item, item.scope, 0);
    for (const used of item.uses) globals.get(used)?.items.add(item);
  }

  const pool = shortNames();
  const seen = new Map(items.map((item) => [item, new Set<string>()]));
  // Names drawn from the pool that no local, or no global, has been given yet.
  const unusedBy = { local: new Set<string>(), global: new Set<string>() };
  const choose = (unused: Set<string>, within: ReadonlySet<ModuleItem>): string => {
    const fits = (name: string): boolean => {
      for (const item of within) if (seen.get(item)?.has(name)) return false;
      return true;
    };
    for (const name of unused) if (fits(name)) return name;
    for (;;) {
      const name = pool.next().value;
      if (taken.has(name)) continue;
      unusedBy.local.add(name);
      unusedBy.global.add(name);
      if (fits(name)) return name;
    }
  };
  const groups = [
    ...slots.map((group) => ({ group, unused: unusedBy.local })),
    ...[...globals.values()].map((group) => ({ group, unused: unusedBy.global })),
  ].sort((a, b) => b.group.uses - a.group.uses);
  for (const { group, unused } of groups) {
    const name = choose(unused, group.items);
    unused.delete(name);
    for (const item of group.items) seen.get(item)?.add(name);
    for (const declaration of group.members) names.set(declaration, name);
  }
}

/** Swizzles, and the members of what `modf`, `frexp` and `atomicCompareExchangeWeak` return. */
const BUILTIN_MEMBER = /^(?:[xyzw]{1,4}|[rgba]{1,4}|fract|whole|exp|old_value|exchanged)$/;

/**
 * Gives members of one name one new name, whatever struct they are in: which struct an expression has
 * is then no question. A name that WGSL gives members of its own stays.
 */
function renameMembers(
  tokens: readonly Token[],
  { declared, accessed }: ResolvedModule['members'],
  keep: ReadonlySet<string>,
  renamed: Map<number, string>,
): void {
  const members = new Map<string, number[]>();
  const taken = new Set<string>();
  for (const i of declared) {
    const name = tokens[i]?.text ?? '';
    if (BUILTIN_MEMBER.test(name) || keep.has(name)) taken.add(name);
    else if (!members.get(name)?.push(i)) members.set(name, [i]);
  }
  for (const i of accessed) members.get(tokens[i]?.text ?? '')?.push(i);
  const pool = shortNames();
  for (const found of [...members.values()].sort((a, b) => b.length - a.length)) {
    let name = pool.next().value;
    while (taken.has(name)) name = pool.next().value;
    for (const i of found) renamed.set(i, name);
  }
}

const ELEMENT: Readonly<Record<string, string>> = { f32: 'f', f16: 'h', i32: 'i', u32: 'u' };

/** `vec3<f32>` is predeclared as `vec3f`: the same type, unless the module gave a name a new meaning. */
function shortType(
  tokens: readonly Token[],
  i: number,
  declared: ReadonlySet<string>,
): string | null {
  const base = tokens[i]?.text ?? '';
  if (!/^(?:vec[234]|mat[234]x[234])$/.test(base) || tokens[i + 1]?.text !== '<') return null;
  const element = tokens[i + 2]?.text ?? '';
  const suffix = Object.hasOwn(ELEMENT, element) ? ELEMENT[element] : undefined;
  if (!suffix || !/^>>?$/.test(tokens[i + 3]?.text ?? '')) return null;
  const alias = base + suffix;
  if (!isPredeclared(alias)) return null; // there is no mat2x2i
  return [base, element, alias].some((name) => declared.has(name)) ? null : alias;
}

/** Every name the module declares, at any depth. */
function declaredNames(items: readonly ModuleItem[]): Set<string> {
  const names = new Set<string>();
  const visit = (scope: Scope): void => {
    for (const { name } of scope.declarations) names.add(name);
    scope.children.forEach(visit);
  };
  for (const { declaration, scope } of items) {
    if (declaration) names.add(declaration.name);
    if (scope) visit(scope);
  }
  return names;
}

/** A shorter spelling of the same decimal literal. Its value and its type do not change. */
function shortNumber(text: string): string {
  const parts = /^(\d*)\.(\d*)([fh]?)$/.exec(text);
  if (!parts) return text;
  const [, whole = '', fraction = '', suffix = ''] = parts;
  const digits = whole.replace(/^0+/, '');
  const decimals = fraction.replace(/0+$/, '');
  if (decimals) return `${digits}.${decimals}${suffix}`;
  return `${digits || '0'}${suffix || '.'}`;
}
