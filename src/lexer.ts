/** The kinds of token the minifier tells apart. Comments and blankspace never become tokens. */
export type TokenKind = 'word' | 'number' | 'punctuation';

export interface Token {
  readonly kind: TokenKind;
  readonly text: string;
  /** Offset of the token's first character in the source. */
  readonly start: number;
}

/** Thrown when the input is not something wgslim can read as WGSL. Nothing is ever guessed. */
export class WgslSyntaxError extends SyntaxError {
  override readonly name = 'WgslSyntaxError';
  /** 1-based line of the offending character. */
  readonly line: number;
  /** 1-based column of the offending character, in UTF-16 code units. */
  readonly column: number;

  constructor(message: string, source: string, offset: number) {
    const before = source.slice(0, offset).split(LINE_BREAK);
    const line = before.length;
    const column = (before.at(-1)?.length ?? 0) + 1;
    super(`${line}:${column}: ${message}`);
    this.line = line;
    this.column = column;
  }
}

const LINE_BREAK = /\r\n|[\n\v\f\r\u0085\u2028\u2029]/;
const BLANKSPACE = /[\t\n\v\f\r \u0085\u200e\u200f\u2028\u2029]+/y;
const LINE_COMMENT = /\/\/[^\n\v\f\r\u0085\u2028\u2029]*/y;
const COMMENT_EDGE = /\/\*|\*\//g;
const WORD = /[_\p{XID_Start}]\p{XID_Continue}*/uy;
const NUMBER =
  /0[xX](?:[\da-fA-F]+(?:\.[\da-fA-F]*)?|\.[\da-fA-F]+)(?:[pP][+-]?\d+[fh]?|[iu])?|(?:\d+\.\d*|\.\d+|\d+)(?:[eE][+-]?\d+)?[iufh]?/y;
const PUNCTUATION =
  /<<=|>>=|->|\+\+|--|&&|\|\||==|!=|<=|>=|<<|>>|[-+*/%&|^]=|[-+*/%&|^~!=<>()[\]{}.,:;@]/y;

/** Splits WGSL into tokens, following sections 3.2 to 3.7 of the specification. */
export function tokenize(source: string): Token[] {
  const tokens: Token[] = [];
  let at = 0;
  const take = (pattern: RegExp): string | undefined => {
    pattern.lastIndex = at;
    return pattern.exec(source)?.[0];
  };
  while (at < source.length) {
    const skipped = take(BLANKSPACE) ?? take(LINE_COMMENT);
    if (skipped) {
      at += skipped.length;
      continue;
    }
    if (source.startsWith('/*', at)) {
      at = endOfBlockComment(source, at);
      continue;
    }
    let kind: TokenKind = 'word';
    let text = take(WORD);
    if (!text) {
      kind = 'number';
      text = take(NUMBER);
    }
    if (!text) {
      kind = 'punctuation';
      text = take(PUNCTUATION);
    }
    if (!text) {
      const found = String.fromCodePoint(source.codePointAt(at) ?? 0);
      const hint = '#$`"\''.includes(found) ? ' (run preprocessors and templates first)' : '';
      throw new WgslSyntaxError(`unexpected character ${JSON.stringify(found)}${hint}`, source, at);
    }
    tokens.push({ kind, text, start: at });
    at += text.length;
  }
  return tokens;
}

/** Block comments nest in WGSL. */
function endOfBlockComment(source: string, start: number): number {
  let depth = 0;
  COMMENT_EDGE.lastIndex = start;
  for (let edge = COMMENT_EDGE.exec(source); edge; edge = COMMENT_EDGE.exec(source)) {
    depth += edge[0] === '/*' ? 1 : -1;
    if (depth === 0) return COMMENT_EDGE.lastIndex;
  }
  throw new WgslSyntaxError('unterminated block comment', source, start);
}

/** Whether two neighbouring tokens would read differently with nothing between them. */
export function needsSpace(left: Token, right: Token): boolean {
  if (left.kind !== 'punctuation') {
    if (right.kind === 'punctuation') return false;
    return left.kind === 'number' || !right.text.startsWith('.');
  }
  if (right.kind === 'number') return left.text === '.';
  if (right.kind === 'word') return false;
  if (left.start + left.text.length === right.start) return false; // as it was written
  const joined = left.text + right.text;
  if (joined.startsWith('//') || joined.startsWith('/*')) return true;
  PUNCTUATION.lastIndex = 0;
  return PUNCTUATION.exec(joined)?.[0] !== left.text;
}
