import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdtemp, readFile, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';

const cli = fileURLToPath(new URL('../src/cli.ts', import.meta.url));
const run = (args: string[], input = '') =>
  spawnSync(process.execPath, [cli, ...args], { input, encoding: 'utf8' });

const SOURCE = 'fn dead() {} fn used() {}\n@fragment fn main() { used(); }\n';
const directory = await mkdtemp(join(tmpdir(), 'wgslim-'));
const file = async (name: string, content = SOURCE): Promise<string> => {
  await writeFile(join(directory, name), content);
  return join(directory, name);
};

test('standard input to standard output', () => {
  const { status, stdout, stderr } = run([], SOURCE);
  assert.deepEqual([status, stdout, stderr], [0, 'fn e(){}@fragment fn main(){e();}\n', '']);
});

test('options reach the minifier', () => {
  const { stdout } = run(['--mangle', 'none', '--no-dead-code'], SOURCE);
  assert.equal(stdout, 'fn dead(){}fn used(){}@fragment fn main(){used();}\n');
  const members = '@fragment fn main() { _ = S(1).long; } struct S { long: i32 }';
  assert.match(run(['--mangle-members'], members).stdout, /_=e\(1\)\.e;\}struct e\{e:i32\}/);
  assert.match(run(['--keep', 'dead,used'], SOURCE).stdout, /fn dead\(\)\{\}fn used/);
});

test('--output, --outdir and --stats', async () => {
  const input = await file('one.wgsl');
  const target = join(directory, 'new', 'one.min.wgsl');
  const { status, stdout, stderr } = run([input, '-o', target, '--stats']);
  assert.deepEqual([status, stdout], [0, '']);
  assert.match(stderr, /one\.wgsl {2}\d+ → \d+ B \(−\d+%\), gzip \d+ → \d+ B/);
  assert.equal(await readFile(target, 'utf8'), 'fn e(){}@fragment fn main(){e();}');

  const out = join(directory, 'out');
  assert.equal(run([input, await file('two.wgsl'), '--outdir', out]).status, 0);
  assert.equal(await readFile(join(out, 'two.wgsl'), 'utf8'), await readFile(target, 'utf8'));
});

test('a broken shader names its place and writes nothing', async () => {
  const bad = await file('bad.wgsl', 'fn a() {\n  #if\n}');
  const out = join(directory, 'nothing');
  const { status, stderr } = run([await file('good.wgsl'), bad, '--outdir', out]);
  assert.equal(status, 1);
  assert.match(stderr, /bad\.wgsl:2:3: unexpected character "#"/);
  await assert.rejects(readFile(join(out, 'good.wgsl')));
});

test('wrong usage ends with 2', () => {
  for (const args of [
    ['--nope'],
    ['--mangle', 'some'],
    ['a', 'b'],
    ['a', '-o', 'x', '--outdir', 'y'],
  ]) {
    const { status, stderr } = run(args);
    assert.equal(status, 2, args.join(' '));
    assert.match(stderr, /^wgslim: .+\nTry wgslim --help\n$/s);
  }
});

test('--help and --version', () => {
  assert.match(run(['--help']).stdout, /^wgslim: /);
  assert.match(run(['--version']).stdout, /^\d+\.\d+\.\d+\n$/);
});
