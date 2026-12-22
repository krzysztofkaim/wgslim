# wgslim

A WGSL minifier that does not change your shader.

[![npm version](https://img.shields.io/npm/v/wgslim?logo=npm&label=npm&color=cb3837)](https://www.npmjs.com/package/wgslim)
[![CI](https://img.shields.io/github/actions/workflow/status/krzysztofkaim/wgslim/ci.yml?branch=main&logo=github&label=CI)](https://github.com/krzysztofkaim/wgslim/actions/workflows/ci.yml)
[![No dependencies](https://img.shields.io/badge/dependencies-0-2ea44f)](https://github.com/krzysztofkaim/wgslim/blob/main/package.json)
[![MIT license](https://img.shields.io/badge/license-MIT-blue)](https://github.com/krzysztofkaim/wgslim/blob/main/LICENSE)

[![WebGPU](https://img.shields.io/badge/WebGPU-24292f?logo=webgpu&logoColor=4c9be8)](https://www.w3.org/TR/WGSL/)
[![TypeScript](https://img.shields.io/badge/TypeScript-24292f?logo=typescript&logoColor=3178c6)](#options)
[![Node.js ≥ 22](https://img.shields.io/badge/Node.js_%E2%89%A5_22-24292f?logo=nodedotjs&logoColor=5fa04e)](https://nodejs.org)
[![Bun](https://img.shields.io/badge/Bun-24292f?logo=bun&logoColor=fbf0df)](https://bun.sh)
[![Deno](https://img.shields.io/badge/Deno-24292f?logo=deno&logoColor=70ffaf)](https://deno.com)
[![Vite](https://img.shields.io/badge/Vite-24292f?logo=vite&logoColor=9135ff)](#vite)

```wgsl
// before
fn luminance(color: vec3<f32>) -> f32 {
  return dot(color, vec3<f32>(0.2126, 0.7152, 0.0722));
}

@fragment
fn main(@location(0) color: vec3<f32>) -> @location(0) vec4<f32> {
  let grey = luminance(color);
  return vec4<f32>(vec3<f32>(grey), 1.0);
}
```

```wgsl
// after
fn t(e:vec3f)->f32{return dot(e,vec3f(.2126,.7152,.0722));}@fragment fn main(@location(0)e:vec3f)->@location(0)vec4f{let r=t(e);return vec4f(vec3f(r),1);}
```

- **Checked against real compilers.** On a corpus of public shaders, the program that comes out of the
  compiler is the same before and after. [How that is tested](#how-it-is-tested).
- **Small.** No dependencies, no WebAssembly, nothing to initialize. Runs in Node, Bun and Deno.
- **Careful.** What it cannot read it refuses, with a line and a column.

## Install

```sh
npm install --save-dev wgslim
```

## Use

```js
import { minify } from 'wgslim';

const code = minify(source);
```

### Vite

With [vite-plugin-glsl](https://github.com/UstymUkhman/vite-plugin-glsl) 1.6 or newer, which imports
`.wgsl` files and resolves their `#include`s:

```js
// vite.config.js
import { defineConfig } from 'vite';
import glsl from 'vite-plugin-glsl';
import { minify } from 'wgslim';

export default defineConfig(({ command }) => ({
  plugins: [
    glsl({
      onComplete: (shader, path) =>
        command === 'build' && path.endsWith('.wgsl') ? minify(shader) : shader,
    }),
  ],
}));
```

### Command line

```sh
npx wgslim shader.wgsl -o shader.min.wgsl --stats
npx wgslim src/shaders/*.wgsl --outdir dist/shaders
cat shader.wgsl | npx wgslim > shader.min.wgsl
```

`npx wgslim --help` lists every option.

## Options

```ts
minify(source: string, options?: MinifyOptions): string
```

| Option     | Default |                                                                                                                                      |
| ---------- | ------- | ------------------------------------------------------------------------------------------------------------------------------------ |
| `mangle`   | `true`  | `true` renames everything that cannot be seen from outside the shader, `'locals'` only what lives inside functions, `false` nothing. |
| `members`  | `false` | Also shortens the names of struct members. See below.                                                                                |
| `deadCode` | `true`  | Removes module-scope declarations no entry point can reach.                                                                          |
| `keep`     | `[]`    | Module-scope names to leave alone: neither renamed nor removed. Members of these names stay too.                                     |

Source that is not WGSL throws a `WgslSyntaxError` with `line` and `column`.

## What it does

- Removes comments, blankspace, trailing commas and stray semicolons.
- Renames functions, types, constants, variables, parameters and locals by the language's scoping rules.
- Removes functions, types, constants and variables that no entry point reaches.
- Writes `vec3<f32>` as `vec3f`, `1.0` as `1.`, `0.5` as `.5` and `vec2f(1., 0.)` as `vec2f(1, 0)`: the same
  types, the same values.
- Drops parentheses where the expression is read the same without them.

## What it leaves alone

Names your JavaScript may refer to: **entry points**, **`override` constants**, **resource bindings** and
**struct members**. Bindings and overrides stay even if unused.

Struct members are the largest thing left: with `members: true` (`--mangle-members`) the corpus gets another
5% smaller after gzip. Use it if you write your buffers by offset. Leave it off if a library reads the
member names from the shader, as webgpu-utils and other reflection tools do.

It does not fold constants, inline functions or reorder anything. The GPU compiler does that better.

### Shaders put together at run time

A file without an entry point, or one that uses names it does not declare, is treated as part of a larger
shader: only its locals are renamed and nothing is removed.

One case cannot be seen from the inside: a file that is complete on its own, whose helpers _another_ file
uses. Name those helpers in `keep`, or minify with `{ mangle: 'locals', deadCode: false }`.

### Preprocessors and templates

`#import`, `#ifdef` and `${…}` are not WGSL. Resolve them first, then minify.

## How it compares

`npm run bench`, on 196 valid public shaders, each tool with its defaults. Sizes are sums over the 192
shaders all of them handle, every file compressed on its own.

|                          | Bytes   | gzip        | Brotli     | Output no longer compiles | Refused |
| ------------------------ | ------- | ----------- | ---------- | ------------------------- | ------- |
| Original                 | 492,100 | 171,494     | 152,083    |                           |         |
| **wgslim 0.2.0**         | 228,514 | **101,476** | **90,396** | **0**                     | **0**   |
| wgslender 1.6.0          | 233,967 | 107,851     | 95,046     | 2                         | 2       |
| vite-plugin-glsl 1.6.4 ¹ | 318,171 | 122,171     | 109,854    | 0                         | 0       |

¹ its built-in `minify`, which removes blankspace and comments only.

[wgslender](https://github.com/HugoDaniel/wgslender) does much more than minify: it also validates,
lints, formats and reflects. If you need those, use it.

## How it is tested

A minified shader that compiles can still be wrong. So the tests compare what compilers make of it, on
294 openly licensed files [pinned by commit](test/corpus/manifest.json), 196 of which are valid on their own:

1. **[Dawn](https://dawn.googlesource.com/dawn)**, the WebGPU implementation in Chrome, must accept all of them.
2. **[naga](https://github.com/gfx-rs/wgpu/tree/trunk/naga)**, the shader compiler in Firefox, must produce
   the same SPIR-V with renaming on, struct members included, bit for bit (173 shaders; naga does not accept the rest).
3. **Dawn's native code** must be the same with everything on, dead code removal included, apart from the
   numbers it gives its own symbols (199 pipelines of 151 shaders), as Metal on macOS and as SPIR-V for Vulkan on Linux.
4. Random shaders, full of parentheses and names that hide each other, must give the same SPIR-V too.
5. A test scene must render the same pixels.

A control test makes sure that these comparisons do fail when a shader really changes.

This is evidence, not proof. If wgslim ever changes what your shader does, please
[open an issue](https://github.com/krzysztofkaim/wgslim/issues): nothing has priority over that.

## License

[MIT](LICENSE)
