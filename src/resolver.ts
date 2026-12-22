import { type Token, tokenize, WgslSyntaxError } from './lexer.ts';
import { ENUMERANTS, isPredeclared, KEYWORDS } from './names.ts';

export type DeclarationKind =
  | 'function'
  | 'struct'
  | 'alias'
  | 'const'
  | 'override'
  | 'resource'
  | 'variable'
  | 'local';

export interface Declaration {
  readonly name: string;
  readonly kind: DeclarationKind;
  /** Indices of every token that names this declaration, its own included. */
  readonly tokens: number[];
}

/** A function body, a block or a `for` statement: where names are visible. */
export interface Scope {
  readonly parent: Scope | null;
  readonly children: Scope[];
  readonly declarations: Declaration[];
}

/** One module-scope declaration, directive or assertion, as a range of tokens. */
export interface ModuleItem {
  readonly start: number;
  /** Index of the token after the last one. */
  readonly end: number;
  readonly declaration: Declaration | null;
  /** The shader's outside world can tell whether this item is there, so it always stays. */
  readonly root: boolean;
  readonly entryPoint: boolean;
  readonly scope: Scope | null;
  /** Module-scope declarations this item mentions. */
  readonly uses: Set<Declaration>;
}

export interface ResolvedModule {
  readonly tokens: Token[];
  readonly items: ModuleItem[];
  /** Names that are neither declared in the module nor part of WGSL. */
  readonly foreign: Set<string>;
  /** Every name that does not resolve to a declaration of the module, WGSL's own included. */
  readonly free: Set<string>;
  /** Indices of the tokens that name a struct member, where it is declared and after a dot. */
  readonly members: { readonly declared: number[]; readonly accessed: number[] };
}

/** Attributes whose arguments are names of their own, never references to declarations. */
const CONTEXTUAL_ATTRIBUTES = new Set(['builtin', 'diagnostic', 'interpolate']);
const DIRECTIVES = new Set(['enable', 'requires', 'diagnostic']);
const STAGES = new Set(['vertex', 'fragment', 'compute']);
const OPENING = new Map([
  ['(', ')'],
  ['[', ']'],
  ['{', '}'],
]);
const CLOSING = new Set(OPENING.values());

/** Finds what every name in a module refers to, by the specification's scoping rules. */
export function resolve(source: string): ResolvedModule {
  const tokens = tokenize(source);
  const text = (i: number): string => tokens[i]?.text ?? '';
  const fail = (message: string, i: number): never => {
    throw new WgslSyntaxError(message, source, tokens[i]?.start ?? source.length);
  };
  const closers = matchBrackets(tokens, fail);
  const closerOf = (i: number): number => closers.get(i) ?? fail(`expected a bracket`, i);

  const items: ModuleItem[] = [];
  const globals = new Map<string, Declaration>();
  const foreign = new Set<string>();
  const free = new Set<string>();
  const members = { declared: [] as number[], accessed: [] as number[] };

  const nameAt = (i: number): string => {
    if (tokens[i]?.kind !== 'word' || KEYWORDS.has(text(i)) || text(i) === '_') {
      fail(`expected a name${found(text(i))}`, i);
    }
    return text(i);
  };
  const semicolonAfter = (i: number): number => {
    for (let at = i; at < tokens.length; at++) {
      if (text(at) === ';') return at;
      at = closers.get(at) ?? at;
    }
    return fail('expected ";"', tokens.length);
  };
  /** The token after `var<…>`, given the token after `var`. */
  const afterTemplate = (i: number): number => {
    if (text(i) !== '<') return i;
    let at = i + 1;
    while (at < tokens.length && text(at) !== '>') at++;
    return at + 1;
  };

  // First the outline: module-scope names are visible everywhere, whatever the order.
  interface Outline {
    readonly item: ModuleItem;
    readonly names: ReadonlySet<number>;
  }
  const outlines: Outline[] = [];
  for (let i = 0; i < tokens.length; ) {
    if (text(i) === ';') {
      i++;
      continue;
    }
    const start = i;
    const attributes = new Set<string>();
    while (text(i) === '@') {
      attributes.add(text(i + 1));
      i = text(i + 2) === '(' ? closerOf(i + 2) + 1 : i + 2;
    }
    const keyword = text(i);
    let kind: DeclarationKind | null = null;
    let name = -1;
    let end: number;
    if (keyword === 'fn') {
      kind = 'function';
      name = i + 1;
      if (text(i + 2) !== '(') fail('expected "("', i + 2);
      let body = closerOf(i + 2) + 1;
      while (body < tokens.length && text(body) !== '{') body = (closers.get(body) ?? body) + 1;
      end = closerOf(body) + 1;
    } else if (keyword === 'struct') {
      kind = 'struct';
      name = i + 1;
      if (text(i + 2) !== '{') fail('expected "{"', i + 2);
      end = closerOf(i + 2) + 1;
    } else if (keyword === 'var') {
      kind = attributes.has('group') || attributes.has('binding') ? 'resource' : 'variable';
      // `var<immediate>` is filled in from outside, as a binding is.
      if (text(i + 1) === '<' && /^(?:immediate|push_constant)$/.test(text(i + 2)))
        kind = 'resource';
      name = afterTemplate(i + 1);
      end = semicolonAfter(i) + 1;
    } else if (keyword === 'const' || keyword === 'override' || keyword === 'alias') {
      kind = keyword;
      name = i + 1;
      end = semicolonAfter(i) + 1;
    } else if (keyword === 'const_assert' || DIRECTIVES.has(keyword)) {
      end = semicolonAfter(i) + 1;
    } else {
      return fail(`expected a declaration${found(keyword)}`, i);
    }
    let declaration: Declaration | null = null;
    if (kind) {
      declaration = { name: nameAt(name), kind, tokens: [name] };
      if (globals.has(declaration.name)) fail(`"${declaration.name}" is declared twice`, name);
      globals.set(declaration.name, declaration);
    }
    const entryPoint = kind === 'function' && [...attributes].some((a) => STAGES.has(a));
    const scope: Scope | null =
      kind === 'function' ? { parent: null, children: [], declarations: [] } : null;
    const root = !kind || entryPoint || kind === 'override' || kind === 'resource';
    const item = { start, end, declaration, root, entryPoint, scope, uses: new Set<Declaration>() };
    items.push(item);
    const names = new Set([name]);
    if (kind === 'struct') {
      for (let at = name + 2; at < end - 1; at++) {
        if (text(at) === '@') at = text(at + 2) === '(' ? closerOf(at + 2) : at + 1;
        else if (text(at + 1) === ':') {
          names.add(at);
          members.declared.push(at);
        }
      }
    }
    outlines.push({ item, names });
    i = end;
  }

  const locals = new Map<Scope, Map<string, Declaration>>();
  const lookup = (name: string, from: Scope | null): Declaration | undefined => {
    for (let scope = from; scope; scope = scope.parent) {
      const found = locals.get(scope)?.get(name);
      if (found) return found;
    }
    return globals.get(name);
  };
  const refer = (i: number, item: ModuleItem, scope: Scope | null): void => {
    const name = text(i);
    if (tokens[i]?.kind !== 'word' || KEYWORDS.has(name) || name === '_') return;
    if (text(i - 1) === '.') {
      members.accessed.push(i); // or a swizzle
      return;
    }
    const declaration = lookup(name, scope);
    if (!declaration) {
      free.add(name);
      const enumerant =
        ENUMERANTS.has(name) && /^[<,]$/.test(text(i - 1)) && /^[>,]/.test(text(i + 1));
      if (!enumerant && !isPredeclared(name)) foreign.add(name);
      return;
    }
    declaration.tokens.push(i);
    if (declaration.kind !== 'local') item.uses.add(declaration);
  };
  /** Handles the attribute at `i`; returns the index of its last token. */
  const attribute = (i: number, item: ModuleItem, scope: Scope | null): number => {
    if (text(i + 2) !== '(') return i + 1;
    const end = closerOf(i + 2);
    if (!CONTEXTUAL_ATTRIBUTES.has(text(i + 1))) {
      for (let at = i + 3; at < end; at++) refer(at, item, scope);
    }
    return end;
  };
  const declareLocal = (i: number, scope: Scope): void => {
    const name = nameAt(i);
    let names = locals.get(scope);
    if (!names) {
      names = new Map();
      locals.set(scope, names);
    }
    if (names.has(name)) fail(`"${name}" is declared twice`, i);
    const declaration: Declaration = { name, kind: 'local', tokens: [i] };
    names.set(name, declaration);
    scope.declarations.push(declaration);
  };

  const resolveFunction = (item: ModuleItem, root: Scope, nameIndex: number): void => {
    const parameters = nameIndex + 1;
    const afterParameters = closerOf(parameters);
    const pending: number[] = [];
    for (let i = item.start; i < nameIndex; i++) if (text(i) === '@') i = attribute(i, item, null);
    for (let i = parameters + 1; i < afterParameters; i++) {
      if (text(i) === '@') i = attribute(i, item, null);
      else if (text(i + 1) === ':') pending.push(i);
      else refer(i, item, null);
    }
    let body = afterParameters + 1;
    for (; text(body) !== '{'; body++) {
      if (text(body) === '@') body = attribute(body, item, null);
      else refer(body, item, null);
    }
    for (const i of pending) declareLocal(i, root); // parameters and the body share one scope

    let scope = root;
    const enter = (): void => {
      const inner: Scope = { parent: scope, children: [], declarations: [] };
      scope.children.push(inner);
      scope = inner;
    };
    const leave = (): void => {
      scope = scope.parent ?? scope;
    };
    const loops = new Set<Scope>();
    let declared = -1;
    for (let i = body + 1; i < item.end - 1; i++) {
      const word = text(i);
      if (word === '@') i = attribute(i, item, scope);
      else if (word === '{') enter();
      else if (word === '}') {
        leave();
        if (loops.has(scope)) leave();
      } else if (word === 'for') {
        enter(); // what the header declares is visible in the header and the body
        loops.add(scope);
      } else if (word === 'let' || word === 'const' || word === 'var') {
        const name = word === 'var' ? afterTemplate(i + 1) : i + 1;
        for (let at = i + 2; at < name - 1; at++) refer(at, item, scope);
        nameAt(name);
        declared = name;
        i = name;
      } else if (word === ';' && declared >= 0) {
        declareLocal(declared, scope); // visible from the next statement on
        declared = -1;
      } else refer(i, item, scope);
    }
  };

  for (const { item, names } of outlines) {
    if (item.scope && item.declaration) {
      resolveFunction(item, item.scope, item.declaration.tokens[0] as number);
      continue;
    }
    if (!item.declaration && DIRECTIVES.has(text(item.start))) continue;
    for (let i = item.start; i < item.end; i++) {
      if (text(i) === '@') i = attribute(i, item, null);
      else if (!names.has(i)) refer(i, item, null);
    }
  }
  return { tokens, items, foreign, free, members };
}

/** What stands where something else should: nothing to quote at the end of the source. */
const found = (text: string): string => text && `, found ${JSON.stringify(text)}`;

function matchBrackets(
  tokens: readonly Token[],
  fail: (message: string, i: number) => never,
): Map<number, number> {
  const closers = new Map<number, number>();
  const open: number[] = [];
  tokens.forEach(({ text }, i) => {
    if (OPENING.has(text)) open.push(i);
    else if (CLOSING.has(text)) {
      const start = open.pop();
      if (start === undefined || OPENING.get(tokens[start]?.text ?? '') !== text) {
        fail(`unexpected ${JSON.stringify(text)}`, i);
      } else closers.set(start, i);
    }
  });
  const unclosed = open.pop();
  if (unclosed !== undefined) fail(`unclosed ${JSON.stringify(tokens[unclosed]?.text)}`, unclosed);
  return closers;
}
