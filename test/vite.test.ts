/** The setup the README shows, through a real build. */
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';
import { build } from 'vite';
import glsl from 'vite-plugin-glsl';
import { minify } from '../src/index.ts';

test('vite-plugin-glsl hands its shaders over in onComplete', async () => {
  const result = await build({
    root: fileURLToPath(new URL('fixtures/', import.meta.url)),
    configFile: false,
    logLevel: 'silent',
    plugins: [
      glsl({
        onComplete: (shader: string, path: string) =>
          path.endsWith('.wgsl') ? minify(shader) : shader,
      }),
    ],
    build: {
      write: false,
      lib: { entry: 'entry.js', formats: ['es'] },
    },
  });
  const [output] = [result].flat();
  assert.ok(output && 'output' in output);
  const { code } = output.output[0];
  assert.match(code, /@fragment fn shade\(/);
  assert.doesNotMatch(code, /unusedHelper|ray marched|travelled/);
});
