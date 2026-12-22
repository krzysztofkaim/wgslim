/**
 * Random shaders, the same ones every time: expressions in more parentheses than they need, and names
 * that hide each other in nested scopes. Both compilers have to see the same program before and after.
 */
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { minify } from '../src/index.ts';
import { compileError, openDevice } from './support/gpu.ts';
import { spirv } from './support/spirv.ts';

type Type = 'i32' | 'u32' | 'f32' | 'bool';
const NUMERIC = ['i32', 'u32', 'f32'] as const;

/** Mulberry32: small, seeded, good enough. */
function generator(seed: number) {
  let state = seed;
  const random = (): number => {
    state = (state + 0x6d2b79f5) | 0;
    let t = Math.imul(state ^ (state >>> 15), 1 | state);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 2 ** 32;
  };
  const pick = <T>(list: readonly T[]): T => list[Math.floor(random() * list.length)] as T;
  return { random, pick };
}

function shader(seed: number): string {
  const { random, pick } = generator(seed);
  const wrap = (code: string): string => (random() < 0.3 ? `(${code})` : code);

  const expression = (type: Type, depth: number, scope: ReadonlyMap<string, Type>): string => {
    const inner = (of: Type): string => expression(of, depth - 1, scope);
    /** An operand: always in parentheses, unless it is a single thing. */
    const operand = (of: Type): string => {
      const code = inner(of);
      return /^\w+$/.test(code) ? wrap(code) : wrap(`(${code})`);
    };
    const names = [...scope].filter(([, of]) => of === type).map(([name]) => name);
    if (depth <= 0 || random() < 0.15) {
      if (names.length && random() < 0.8) return wrap(pick(names));
      return wrap({ i32: '3i', u32: '5u', f32: '1.0', bool: 'true' }[type]);
    }
    if (type === 'bool') {
      const of = pick(NUMERIC);
      return pick([
        () => `${operand(of)} ${pick(['<', '>', '<=', '>=', '==', '!='])} ${operand(of)}`,
        () => `${operand(of)} ${pick(['<', '>'])} ${operand(of)}`,
        () => `${operand('bool')} ${pick(['&&', '||', '&', '|', '=='])} ${operand('bool')}`,
        () => `!${operand('bool')}`,
        () => `both((${operand(of)} < ${operand(of)}), (${operand(of)} > (${inner(of)})))`,
      ])();
    }
    const plain = (): string =>
      `${operand(type)} ${pick(type === 'f32' ? ['+', '-', '*', '/'] : ['+', '-', '*'])} ${operand(type)}`;
    const choices = [
      plain,
      plain,
      () => `select(${wrap(inner(type))}, ${wrap(inner(type))}, (${inner('bool')}))`,
      () => `(vec3<${type}>(${wrap(inner(type))}, ${operand(type)}, ${operand(type)})).y`,
    ];
    if (type !== 'u32') choices.push(() => `-${operand(type)}`);
    if (type === 'f32')
      choices.push(() => `vec3<f32>(${operand(type)}, 0.0, -0.0).${pick(['x', 'z'])}`);
    else {
      choices.push(() => `${operand(type)} ${pick(['&', '|', '^'])} ${operand(type)}`);
      choices.push(() => `${operand(type)} ${pick(['<<', '>>'])} (${operand('u32')} & 7u)`);
    }
    return pick(choices)();
  };

  const block = (depth: number, outer: ReadonlyMap<string, Type>): string => {
    const scope = new Map(outer);
    const own = new Set<string>();
    let code = '';
    for (let n = 0; n < 4; n++) {
      const type = pick(['i32', 'u32', 'f32', 'bool'] as const);
      const name = pick(['one', 'two', 'e', 'r', 't', 'scale', 'both2', 'LIMIT']);
      const value = expression(type, 3, scope);
      if (!own.has(name)) {
        code += `${pick(['let', 'var'])} ${name} = ${value};\n`;
        own.add(name);
        scope.set(name, type);
      }
      if (depth > 0 && random() < 0.5) {
        const condition = expression('bool', 2, scope);
        code += pick([
          () =>
            `if (${condition}) {\n${block(depth - 1, scope)}} else {\n${block(depth - 1, scope)}}\n`,
          () => `while (${condition}) {\n${block(depth - 1, scope)}break;\n}\n`,
          () =>
            `for (var i = 0i; (i < 3i); i++) {\n${block(depth - 1, new Map([...scope, ['i', 'i32']]))}}\n`,
        ])();
      }
      code += `out.${type === 'bool' ? 'u32' : type} += ${
        type === 'bool'
          ? `select(0u, 1u, (${expression(type, 3, scope)}))`
          : expression(type, 3, scope)
      };\n`;
    }
    return code;
  };

  const globals = new Map<string, Type>([
    ['LIMIT', 'i32'],
    ['scale', 'f32'],
  ]);
  return `struct Out { i32: i32, u32: u32, f32: f32 }
@group(0) @binding(0) var<storage, read_write> out: Out;
const LIMIT = 7i;
var<private> scale: f32 = 2.5;
fn both(a: bool, b: bool) -> bool { return (a && b); }
fn part(one: i32, two: f32) -> f32 {
{
${block(1, new Map([...globals, ['one', 'i32'], ['two', 'f32']]))}}
return ((one_or(one) + two)); }
fn one_or(e: i32) -> f32 { return f32((e | LIMIT)); }
@compute @workgroup_size(1) fn main() {
var one = out.i32; var two = out.u32; var three = out.f32; var four = (one < 3i);
{
${block(2, new Map([...globals, ['one', 'i32'], ['two', 'u32'], ['three', 'f32'], ['four', 'bool']]))}}
out.f32 += part(one, three); }`;
}

test('random shaders mean the same after minifying', async (t) => {
  const device = await openDevice();
  let compiled = 0;
  let compared = 0;
  for (let seed = 1; seed <= 150; seed++) {
    const source = shader(seed);
    if (await compileError(device, source)) continue; // a constant that overflows, for example
    compiled++;
    const code = minify(source, { deadCode: false });
    assert.equal(await compileError(device, code), null, `seed ${seed}:\n${source}\n${code}`);
    const before = spirv(source);
    if (!before) continue;
    compared++;
    assert.ok(spirv(code) === before, `seed ${seed} differs:\n${source}\n${code}`);
  }
  device.destroy();
  t.diagnostic(`${compiled} random shaders compiled, ${compared} compared`);
  assert.ok(compared >= 100, `only ${compared} compared`);
});
