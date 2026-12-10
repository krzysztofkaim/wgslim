/**
 * Sizes and breakage over the corpus (`npm run corpus`), each tool with its defaults. Sizes are summed
 * over the shaders every tool got through, each file compressed on its own.
 */
import { readFile } from 'node:fs/promises';
import { createRequire } from 'node:module';
import { brotliCompressSync, gzipSync } from 'node:zlib';
import { minify as builtin } from 'vite-plugin-glsl';
import { minify } from '../src/index.ts';
import { corpus } from '../test/support/corpus.ts';
import { compileError, openDevice } from '../test/support/gpu.ts';

interface WasmMinifier {
  initialize(): Promise<void>;
  minify(source: string): { code: string; errors?: { message: string }[] };
}
const require = createRequire(import.meta.url);
const version = async (name: string): Promise<string> => {
  const folder = name === 'wgslim' ? '..' : `../node_modules/${name}`;
  return JSON.parse(await readFile(new URL(`${folder}/package.json`, import.meta.url), 'utf8'))
    .version;
};
const wasm = async (name: string): Promise<(source: string) => string> => {
  const tool: WasmMinifier = require(name);
  await tool.initialize();
  return (source) => {
    const { code, errors } = tool.minify(source);
    if (errors?.length) throw new Error(errors[0]?.message);
    return code;
  };
};
const tools: Record<string, (source: string) => string> = {
  wgslim: (source) => minify(source),
  wgslender: await wasm('wgslender'),
  'vite-plugin-glsl': (source) => builtin(source),
};

const device = await openDevice();
const shaders: string[] = [];
for (const { source } of corpus()) {
  if (!(await compileError(device, source))) shaders.push(source);
}
if (!shaders.length) throw new Error('run `npm run corpus` first');

const outputs = new Map<string, (string | null)[]>();
const rows: Record<string, Record<string, string | number>> = {};
for (const [name, run] of Object.entries(tools)) {
  let refused = 0;
  let broken = 0;
  let time = 0;
  const results: (string | null)[] = [];
  for (const source of shaders) {
    let code: string | null = null;
    const start = performance.now();
    try {
      code = run(source);
    } catch {
      refused++;
    }
    time += performance.now() - start;
    if (code !== null && (await compileError(device, code))) {
      broken++;
      code = null;
    }
    results.push(code);
  }
  outputs.set(name, results);
  rows[name] = { version: await version(name), broken, refused, 'time (ms)': Math.round(time) };
}

const shared = shaders.map((_, i) => i).filter((i) => [...outputs.values()].every((o) => o[i]));
const measure = (codes: string[]) => ({
  bytes: codes.reduce((sum, code) => sum + Buffer.byteLength(code), 0),
  gzip: codes.reduce((sum, code) => sum + gzipSync(code, { level: 9 }).length, 0),
  brotli: codes.reduce((sum, code) => sum + brotliCompressSync(code).length, 0),
});
const pick = (codes: (string | null)[]): string[] => shared.map((i) => codes[i] as string);
for (const [name, codes] of outputs) Object.assign(rows[name] ?? {}, measure(pick(codes)));
console.log(`${shaders.length} valid shaders, sizes over the ${shared.length} all tools handle`);
console.table({ original: measure(pick(shaders)), ...rows });
process.exit(0);
