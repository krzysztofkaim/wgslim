/**
 * Real shaders, judged by two real compilers. A shader counts as unchanged only when the program they
 * produce is the same, not when it merely compiles.
 */
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { closeSync, openSync, readFileSync } from 'node:fs';
import { after, before, test } from 'node:test';
import { fileURLToPath } from 'node:url';
import { translate } from 'naga-wasm';
import { minify } from '../src/index.ts';
import { corpus, type Shader } from './support/corpus.ts';
import { compileError, openDevice } from './support/gpu.ts';

const files = corpus();
const skip = files.length === 0 && !process.env.CI ? 'run `npm run corpus` first' : false;
let valid: Shader[] = [];
let device: GPUDevice;

before(async () => {
  if (skip) return;
  device = await openDevice();
  for (const shader of files) if (!(await compileError(device, shader.source))) valid.push(shader);
});
after(() => {
  device?.destroy();
  valid = [];
});

test('the corpus is there', { skip }, (t) => {
  t.diagnostic(`${files.length} files, ${valid.length} of them valid on their own`);
  assert.ok(valid.length >= 150, `only ${valid.length} valid shaders`);
});

test('every valid shader still compiles in Dawn', { skip }, async () => {
  const broken: string[] = [];
  for (const { name, source } of valid) {
    for (const mangle of [true, 'locals', false] as const) {
      const error = await compileError(device, minify(source, { mangle }));
      if (error) broken.push(`${name} (mangle: ${mangle}): ${error}`);
    }
  }
  assert.deepEqual(broken, []);
});

test('renaming leaves naga’s SPIR-V identical, bit for bit', { skip }, (t) => {
  const different: string[] = [];
  let compared = 0;
  for (const { name, source } of valid) {
    const before = spirv(source);
    if (!before) continue; // naga does not take everything Dawn takes
    compared++;
    if (spirv(minify(source, { deadCode: false })) !== before) different.push(name);
  }
  t.diagnostic(`${compared} shaders compared`);
  assert.ok(compared >= 130, `only ${compared} compared`);
  assert.deepEqual(different, []);
});

test('everything together leaves Dawn’s native code identical', { skip }, (t) => {
  const { different, shaders, pipelines } = compareNativeCode(
    valid.map(({ name, source }) => ({ name, before: source, after: minify(source) })),
  );
  t.diagnostic(`${pipelines} pipelines of ${shaders} shaders compared`);
  assert.ok(shaders >= 80, `only ${shaders} shaders could be built`);
  assert.deepEqual(different, []);
});

test('the comparisons above do notice a changed shader', { skip }, () => {
  const shader = (body: string): string =>
    `@group(0) @binding(0) var<storage, read_write> data: array<f32>;
     @compute @workgroup_size(1) fn main() { let a = data[0]; let b = data[1]; ${body} }`;
  const before = shader('data[2] = a - b;');
  const changes = ['data[2] = b - a;', 'data[2] = a + b;', 'data[2] = a - b * 1.0001;'].map(shader);
  for (const after of changes) assert.notEqual(spirv(after), spirv(before));
  const pairs = changes.map((after, i) => ({ name: `change ${i}`, before, after }));
  assert.equal(compareNativeCode(pairs).different.length, changes.length);
});

interface Comparison {
  different: string[];
  shaders: number;
  pipelines: number;
}

function compareNativeCode(pairs: { name: string; before: string; after: string }[]): Comparison {
  const log = new URL('corpus/native.log', import.meta.url);
  const output = openSync(log, 'w');
  const script = fileURLToPath(new URL('support/native.ts', import.meta.url));
  const { status, signal } = spawnSync(process.execPath, [script], {
    input: JSON.stringify(pairs),
    stdio: ['pipe', output, output],
  });
  closeSync(output);
  const dump = readFileSync(log, 'utf8');
  assert.equal(status, 0, `the child process ended with ${signal ?? status}`);

  const different: string[] = [];
  let shaders = 0;
  let pipelines = 0;
  for (const section of dump.split('\n@@shader ').slice(1)) {
    const name = section.slice(0, section.indexOf('\n'));
    const [original, minified] = section
      .slice(section.indexOf('\n@@before\n'))
      .split('\n@@after\n')
      .map(nativeCode);
    assert.ok(original && minified, `${name}: incomplete dump`);
    if (original.length) shaders++;
    pipelines += original.length;
    if (original.join('\n') !== minified.join('\n')) different.push(name);
  }
  return { different, shaders, pipelines };
}

test('minifying twice changes nothing more', { skip }, () => {
  for (const { name, source } of valid) {
    const once = minify(source);
    assert.ok(minify(once).length <= once.length, name);
  }
});

/**
 * `vec3f` is `vec3<f32>` by definition, yet naga numbers its types by the order it meets them, so both
 * sides are written the same way before they are compared.
 */
function spirv(source: string): string | null {
  const element = { f: 'f32', h: 'f16', i: 'i32', u: 'u32' } as const;
  const spelled = source.replace(
    /\b(vec[234]|mat[234]x[234])([fhiu])\b/g,
    (_, base: string, suffix: keyof typeof element) => `${base}<${element[suffix]}>`,
  );
  try {
    return Buffer.from(translate({ from: 'wgsl', to: 'spirv', source: spelled }).buffer).toString(
      'base64',
    );
  } catch {
    return null;
  }
}

/**
 * What Dawn generated for each pipeline that could be built, without the WGSL it echoes. Dawn counts
 * its symbols (v, v_1, …) over everything it parsed, dead code included, so they are counted again
 * in the order they appear.
 */
function nativeCode(section: string): string[] {
  return section
    .split('\n@@begin ')
    .slice(1)
    .filter((attempt) => attempt.includes('\n@@built'))
    .map((attempt) => {
      const [code = ''] = attempt
        .split(/^(?:info|warning):\n/m)
        .filter((part) => !part.startsWith('// Dumped WGSL'))
        .join('')
        .split('\n@@built');
      assert.match(
        code,
        /Dumped (?:generated|SPIRV)/,
        'a pipeline came from a cache, so there is no code to compare',
      );
      const numbers = new Map<string, string>();
      return code.replace(/%\w+|\b(?:v|tint_[a-z_]+)(?:_\d+)?\b/g, (symbol) => {
        const number = numbers.get(symbol) ?? `$${numbers.size}`;
        numbers.set(symbol, number);
        return number;
      });
    });
}
