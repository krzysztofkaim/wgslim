#!/usr/bin/env node
import { mkdir, readFile, writeFile } from 'node:fs/promises';
import { basename, dirname, join } from 'node:path';
import { text } from 'node:stream/consumers';
import { parseArgs } from 'node:util';
import { gzipSync } from 'node:zlib';
import { type MinifyOptions, minify } from './index.ts';

const HELP = `wgslim: a WGSL minifier that does not change your shader

Usage
  wgslim shader.wgsl                    print the result
  wgslim shader.wgsl -o shader.min.wgsl write it to a file
  wgslim src/*.wgsl --outdir dist       write each file under its own name
  cat shader.wgsl | wgslim              read standard input

Options
  -o, --output <file>    where to write a single result
      --outdir <dir>     where to write one result per input
      --mangle <what>    all (default), locals or none
      --mangle-members   shorten struct member names too
      --keep <names>     module-scope names to leave alone, separated by commas
      --no-dead-code     keep declarations no entry point can reach
      --stats            report sizes on standard error
  -h, --help
  -v, --version
`;

class UsageError extends Error {}

const MANGLE = { all: true, locals: 'locals', none: false } as const;

function readOptions() {
  const { values, positionals } = parseArgs({
    allowPositionals: true,
    options: {
      output: { type: 'string', short: 'o' },
      outdir: { type: 'string' },
      mangle: { type: 'string', default: 'all' },
      'mangle-members': { type: 'boolean', default: false },
      keep: { type: 'string', multiple: true, default: [] },
      'no-dead-code': { type: 'boolean', default: false },
      stats: { type: 'boolean', default: false },
      help: { type: 'boolean', short: 'h', default: false },
      version: { type: 'boolean', short: 'v', default: false },
    },
  });
  return { ...values, files: positionals };
}

async function main(): Promise<void> {
  let args: ReturnType<typeof readOptions>;
  try {
    args = readOptions();
  } catch (error) {
    throw new UsageError((error as Error).message);
  }
  const { files, output, outdir, mangle } = args;
  if (args.help) return void process.stdout.write(HELP);
  if (args.version) {
    const manifest = await readFile(new URL('../package.json', import.meta.url), 'utf8');
    return void process.stdout.write(`${JSON.parse(manifest).version}\n`);
  }
  if (!Object.hasOwn(MANGLE, mangle)) throw new UsageError('--mangle takes all, locals or none');
  if (output && outdir) throw new UsageError('--output and --outdir exclude each other');
  if (files.length > 1 && !outdir) throw new UsageError('several inputs need --outdir');
  if (!files.length && outdir) throw new UsageError('--outdir needs input files');
  if (!files.length && process.stdin.isTTY) throw new UsageError('no input');
  if (new Set(files.map((file) => basename(file))).size < files.length) {
    throw new UsageError('two inputs would be written to the same file in --outdir');
  }

  const options: MinifyOptions = {
    mangle: MANGLE[mangle as keyof typeof MANGLE],
    members: args['mangle-members'],
    deadCode: !args['no-dead-code'],
    keep: args.keep.flatMap((names) => names.split(',')).map((name) => name.trim()),
  };
  // Everything is minified before anything is written: an error leaves no half-finished output.
  const results: { target: string | undefined; code: string }[] = [];
  for (const file of files.length ? files : ['-']) {
    const source = file === '-' ? await text(process.stdin) : await readFile(file, 'utf8');
    const name = file === '-' ? '<stdin>' : file;
    let code: string;
    try {
      code = minify(source, options);
    } catch (error) {
      throw new Error(`${name}:${(error as Error).message}`);
    }
    results.push({ target: outdir ? join(outdir, basename(file)) : output, code });
    if (args.stats) process.stderr.write(`${name}  ${report(source, code)}\n`);
  }
  for (const { target, code } of results) {
    if (!target) process.stdout.write(`${code}\n`);
    else {
      await mkdir(dirname(target), { recursive: true });
      await writeFile(target, code);
    }
  }
}

function report(before: string, after: string): string {
  const size = (measure: (code: string) => number): string => {
    const [from, to] = [measure(before), measure(after)];
    const saved = from ? Math.round((1 - to / from) * 100) : 0;
    return `${from} → ${to} B (−${saved}%)`;
  };
  const gzip = size((code) => gzipSync(code, { level: 9 }).length);
  return `${size((code) => Buffer.byteLength(code))}, gzip ${gzip}`;
}

main().catch((error: Error) => {
  const usage = error instanceof UsageError;
  process.stderr.write(`wgslim: ${error.message}\n${usage ? 'Try wgslim --help\n' : ''}`);
  process.exitCode = usage ? 2 : 1;
});
