import assert from 'node:assert/strict';
import { describe, test } from 'node:test';
import { type MinifyOptions, minify, WgslSyntaxError } from '../src/index.ts';

/** A shader whose fragment entry point has this body, minified to what the body became. */
const body = (code: string, options?: MinifyOptions): string => {
  const out = minify(`@fragment fn main() { ${code} }`, options);
  assert.ok(out.startsWith('@fragment fn main(){') && out.endsWith('}'));
  return out.slice('@fragment fn main(){'.length, -1);
};

describe('what stays', () => {
  test('entry points, overrides, bindings and struct members keep their names', () => {
    const out = minify(`
      struct Frame { time: f32, resolution: vec2<f32> };
      @group(0) @binding(0) var<uniform> frame: Frame;
      @id(7) override quality: f32 = 1.0;
      @fragment fn shade() -> @location(0) vec4<f32> {
        return vec4<f32>(frame.time * quality, frame.resolution, 1.0);
      }`);
    assert.equal(
      out,
      'struct e{time:f32,resolution:vec2f}@group(0)@binding(0)var<uniform>frame:e;' +
        '@id(7)override quality:f32=1.;' +
        '@fragment fn shade()->@location(0)vec4f{return vec4f(frame.time*quality,frame.resolution,1);}',
    );
  });

  test('unused overrides and bindings stay: JavaScript refers to them', () => {
    const source =
      'override size:u32=1;@group(0)@binding(0)var tex:texture_2d<f32>;@fragment fn main(){}';
    assert.equal(minify(source), source);
  });

  test('keep protects module-scope names from renaming and removal', () => {
    const source = 'fn unused(){}fn used(){}@compute@workgroup_size(1)fn main(){used();}';
    assert.equal(minify(source, { keep: ['unused', 'used'] }), source);
  });

  test('struct members too, when asked: never a swizzle or a member of a builtin result', () => {
    const source = `struct Frame { time: f32, x: f32, exp: f32, size: vec2f, }
      struct Light { time: f32, color: vec4f }
      @group(0) @binding(0) var<uniform> frame: Frame; var<private> light: Light;
      @fragment fn main() { _ = frame.time + frame.x + light.time + light.color.rgb.x + frexp(frame.exp).fract + frame.size.x; }`;
    assert.equal(
      minify(source, { members: true }),
      'struct r{e:f32,x:f32,exp:f32,r:vec2f}struct t{e:f32,t:vec4f}' +
        '@group(0)@binding(0)var<uniform>frame:r;var<private>e:t;' +
        '@fragment fn main(){_=frame.e+frame.x+e.e+e.t.rgb.x+frexp(frame.exp).fract+frame.r.x;}',
    );
    assert.match(minify(source, { members: true, keep: ['time'] }), /\{time:f32,x:.*frame\.time/);
    assert.match(
      minify(`fn part() {} ${source} fn p() { more(); }`, { members: true }),
      /time:f32/,
    );
  });

  test('keep takes a single name as one name', () => {
    const source = 'fn helper(){}@fragment fn main(){}';
    assert.equal(minify(source, { keep: 'helper' }), source);
  });

  test('directives and assertions stay, with what they need', () => {
    const source =
      'enable f16;diagnostic(off,derivative_uniformity);const N=4;const_assert N>2;@fragment fn main(){}';
    assert.equal(minify(source, { mangle: false }), source);
  });
});

describe('what goes', () => {
  test('everything no entry point can reach, through any chain', () => {
    const out = minify(
      `const PI = 3.14; struct Unused { x: f32 } alias Also = Unused; var<private> state: f32;
       fn deep() -> f32 { return PI; } fn dead() { state = deep(); dead2(); } fn dead2() { }
       const SIZE = 8; @compute @workgroup_size(SIZE) fn main() {}`,
      { mangle: false },
    );
    assert.equal(out, 'const SIZE=8;@compute@workgroup_size(SIZE)fn main(){}');
  });

  test('deadCode: false keeps it', () => {
    const source = 'fn dead(){}@fragment fn main(){}';
    assert.equal(minify(source, { deadCode: false, mangle: false }), source);
  });

  test('comments, also nested ones and ones ended by unusual line breaks', () => {
    assert.equal(body('/* a /* b */ fn c() {} */ discard; // d discard;'), 'discard;discard;');
  });

  test('trailing commas and stray semicolons', () => {
    assert.equal(
      minify('struct S { a: f32, b: f32, }; ; @fragment fn main(s: S,) { _ = max(1, 2,); }'),
      'struct e{a:f32,b:f32}@fragment fn main(r:e){_=max(1,2);}',
    );
  });
});

describe('scopes', () => {
  test('an initializer still sees the outer name', () => {
    assert.equal(
      body('let value = 1; { let value = value + 1; _ = value; }'),
      'let e=1;{let r=e+1;_=r;}',
    );
  });

  test('blocks side by side share names, nested ones never do', () => {
    assert.equal(
      body('{ let one = 1; _ = one; } { let two = 2; { let three = two; _ = three; } }'),
      '{let e=1;_=e;}{let e=2;{let r=e;_=r;}}',
    );
  });

  test('for: the header is visible in the body and gone after it', () => {
    assert.equal(
      body(
        'var i = 9; for (var i = 0; i < 4; i++) { for (var j = i; j < 4; j++) { _ = j; } _ = i; } _ = i;',
      ),
      'var t=9;for(var e=0;e<4;e++){for(var r=e;r<4;r++){_=r;}_=e;}_=t;',
    );
  });

  test('loop and continuing share the scope of the loop body', () => {
    assert.equal(
      body('var n = 0; loop { let next = n + 1; continuing { n = next; break if next > 3; } }'),
      'var e=0;loop{let r=e+1;continuing{e=r;break if r>3;}}',
    );
  });

  test('a local that hides a function, a type or a builtin', () => {
    const out = minify(
      `fn scale(x: f32) -> f32 { return x; }
       @fragment fn main() { let y = scale(1.0); { let scale = 2.0; let f32 = scale; let max = f32; _ = max; }
       var z: f32 = max(y, 1.0); _ = z; }`,
    );
    assert.match(out, /\(max\(e,1\.\)|:f32=max\(/);
    assert.doesNotMatch(out, /scale|let f32|let max/);
  });

  test('new names never hide what is used inside: builtins, kept names, members are no obstacle', () => {
    const out = minify(
      `@group(0) @binding(0) var<uniform> e: vec4f; struct b { t: f32 }
       @fragment fn r(color: vec4f) -> @location(0) vec4f { var other: b; other.t = e.x; return color * other.t; }`,
    );
    assert.equal(
      out,
      '@group(0)@binding(0)var<uniform>e:vec4f;struct i{t:f32}' +
        '@fragment fn r(a:vec4f)->@location(0)vec4f{var t:i;t.t=e.x;return a*t.t;}',
    );
  });

  test('a local is called like a global only where that global is not mentioned', () => {
    assert.equal(
      minify(
        `const K = 2; fn twice(x: i32) -> i32 { return x * K; } fn same(x: i32) -> i32 { return x; }
         @fragment fn main() { let y = K + K + K; _ = twice(y) + same(y); }`,
      ),
      'const r=2;fn t(e:i32)->i32{return e*r;}fn a(e:i32)->i32{return e;}' +
        '@fragment fn main(){let e=r+r+r;_=t(e)+a(e);}',
    );
    assert.equal(
      minify('fn f(x: i32) -> i32 { return x; } @fragment fn main() { _ = f(1); }'),
      'fn e(e:i32)->i32{return e;}@fragment fn main(){_=e(1);}',
    );
  });

  test('names shared with attribute arguments', () => {
    const out = minify(
      '@fragment fn main(@builtin(position) position: vec4f, @location(0) @interpolate(perspective, sample) sample: f32) { _ = position.x * sample; }',
    );
    assert.match(
      out,
      /@builtin\(position\)\w:vec4f,@location\(0\)@interpolate\(perspective,sample\)\w:f32/,
    );
  });

  test('constants used in attributes and array sizes are followed', () => {
    const out = minify(
      'const LOC = 1; const N = 3; struct S { @location(LOC) v: f32 } var<private> list: array<f32, N>; @fragment fn main(s: S) { _ = list[0]; }',
    );
    const [, loc, n] = /const (\w)=1;const (\w)=3;/.exec(out) ?? [];
    assert.ok(out.includes(`@location(${loc})`) && out.includes(`array<f32,${n}>`));
  });

  test('more locals than letters', () => {
    const names = Array.from({ length: 4000 }, (_, i) => `local${i}`);
    const out = body(names.map((name) => `let ${name}=1;`).join(''));
    const short = [...out.matchAll(/let (\w+)=/g)].map((match) => match[1]);
    assert.equal(new Set(short).size, names.length);
    for (const word of ['as', 'do', 'fn', 'if', 'of']) assert.ok(!short.includes(word), word);
  });

  test('names an object already has are ordinary names here', () => {
    assert.equal(
      minify(
        'fn constructor() {} fn toString() { constructor(); } @fragment fn main() { toString(); }',
      ),
      'fn e(){}fn r(){e();}@fragment fn main(){r();}',
    );
  });

  test('identifiers may be written in any script', () => {
    assert.equal(body('let żółć = 1; let Δέλτα = żółć; _ = Δέλτα;'), 'let e=1;let r=e;_=r;');
  });
});

describe('parts of a larger shader', () => {
  test('without an entry point only locals are renamed', () => {
    assert.equal(
      minify('const SCALE = 2.0; fn helper(value: f32) -> f32 { return value * SCALE; }'),
      'const SCALE=2.;fn helper(e:f32)->f32{return e*SCALE;}',
    );
  });

  test('so too when a name comes from elsewhere, and that name is never taken', () => {
    assert.equal(
      minify('fn helper() {} @fragment fn main() { let value = e(1); _ = value; }'),
      'fn helper(){}@fragment fn main(){let r=e(1);_=r;}',
    );
  });
});

describe('names that only look like WGSL’s own', () => {
  for (const use of ['r2', 'rg8', 'textureNoise(1)', 'atomicThing()', 'quadArea(1)', 'read(1)']) {
    test(`${use} comes from elsewhere, so nothing is removed`, () => {
      assert.equal(
        minify(`fn helper() {} @fragment fn main() { _ = ${use}; }`),
        `fn helper(){}@fragment fn main(){_=${use};}`,
      );
    });
  }

  test('the real ones do not make a shader a part', () => {
    const out = minify(
      `fn dead() {}
       @group(0) @binding(0) var t: texture_storage_2d<rgba16float, write>;
       @group(0) @binding(1) var<storage, read_write> n: atomic<u32>;
       @compute @workgroup_size(1) fn main() {
         let p: ptr<storage, atomic<u32>, read_write> = &n;
         textureStore(t, vec2u(), unpack4x8unorm(atomicLoad(p)));
       }`,
    );
    assert.doesNotMatch(out, /dead/);
  });
});

describe('tokens', () => {
  test('spaces stay where two tokens would become another', () => {
    assert.equal(
      body('var x = 1; let p = &x; let y = 2 / *p - -x; _ = y & (*p);'),
      'var e=1;let r=&e;let t=2/ *r- -e;_=t&*r;',
    );
    assert.equal(body('let a = true & !false;'), 'let e=true&!false;');
  });

  test('nested templates', () => {
    assert.equal(
      body('var a: array<vec4<f32>, 2> = array<vec4<f32>, 2>(); var b: array<array<vec2<u32>>>;'),
      'var e:array<vec4f,2> =array<vec4f,2>();var r:array<array<vec2u>>;',
    );
    assert.equal(body('let a = 8 >> 1u; let b = a >= 2;'), 'let e=8>>1u;let r=e>=2;');
  });

  const kept = (code: string): string =>
    minify(`fn f() { ${code} }`, { mangle: false }).slice(7, -1);

  test('parentheses go where the expression stays the same tree', () => {
    const cases = {
      'if (a < b) { return (a); }': 'if a<b{return a;}',
      'while (!(a)) {} switch (x) { default {} }': 'while!a{}switch x{default{}}',
      'x = ((a * b)) + (c / d);': 'x=a*b+c/d;',
      'x = (a + b) - c;': 'x=a+b-c;',
      'x = (a < b) && (c > d);': 'x=a<b&&c>d;',
      'x = f((a), v[(i + 1)]);': 'x=f(a,v[i+1]);',
      'x = (v).x + (f(a)).y;': 'x=v.x+f(a).y;',
      'x = a - (-b);': 'x=a- -b;',
    };
    for (const [from, to] of Object.entries(cases)) assert.equal(kept(from), to);
  });

  test('and stay where it would not, or where WGSL asks for them', () => {
    for (const code of [
      'x=(a+b)*c;',
      'x=a-(b-c);',
      'x=a/(b*c);',
      'x=-(a*b);',
      'x=(a&&b)||c;',
      'x=(a&b)==c;',
      'x=a<<(b+c);',
      'x=(a==b)==c;',
      'x=c==(true==b);',
      'x=(-a).x;',
      'x=(a*b)[0];',
      '(*p).x=1;',
      '(a)=1;',
    ]) {
      assert.equal(kept(code), code);
    }
  });

  test('two comparisons never turn into a template', () => {
    assert.equal(kept('g((a < b), (c > (d)));'), 'g((a<b),(c>(d)));');
    assert.equal(kept('g((a) < b, (c) > (d));'), 'g((a)<b,c>(d));');
  });

  test('whole components of float vectors need no point', () => {
    const cases = {
      'x = vec4<f32>(1.0, -2.0, 0.5, 3f);': 'x=vec4f(1,-2,.5,3);',
      'x = vec2f(-0.0, 0.0);': 'x=vec2f(-0.,0);',
      'x = vec2f(1.0 / 2.0, f(1.0));': 'x=vec2f(1./2.,f(1.));',
      'x = vec2(1.0, 2.0);': 'x=vec2(1.,2.);',
      'x = vec2f(16777217.0);': 'x=vec2f(16777217.);',
    };
    for (const [from, to] of Object.entries(cases)) assert.equal(kept(from), to);
    assert.match(minify('fn vec2f(x: f32) {} fn f() { vec2f(1.0); }'), /\{vec2f\(1\.\);/);
  });

  test('type aliases only where they mean the same', () => {
    assert.equal(body('var a: mat4x4<f32>; var b: mat2x2<f16>;'), 'var e:mat4x4f;var r:mat2x2h;');
    assert.match(
      minify('struct vec3f { x: f32 } @fragment fn main(a: vec3<f32>, b: vec3f) {}', {
        mangle: false,
      }),
      /a:vec3<f32>/,
    );
  });

  test('numbers keep their value and their type', () => {
    const numbers = {
      '1.0': '1.',
      '0.50': '.5',
      '0.0': '0.',
      '.0': '0.',
      '010.0': '10.',
      '1.0f': '1f',
      '0.0h': '0h',
      '2.50f': '2.5f',
      '1.0e3': '1.0e3',
      '0x1.8p3f': '0x1.8p3f',
      '0xFFu': '0xFFu',
      '100': '100',
    };
    for (const [from, to] of Object.entries(numbers)) {
      assert.equal(body(`let a = ${from};`), `let e=${to};`);
    }
  });
});

describe('what is not WGSL', () => {
  const fails = (source: string, line: number, column: number, message: RegExp): void => {
    assert.throws(
      () => minify(source),
      (error) =>
        error instanceof WgslSyntaxError &&
        error.line === line &&
        error.column === column &&
        message.test(error.message),
    );
  };
  test('is refused, with the place', () => {
    fails('fn a() {}\n  #import b', 2, 3, /unexpected character "#" \(run preprocessors/);
    // biome-ignore lint/suspicious/noTemplateCurlyInString: an unfilled template is the point
    fails('const a = ${N};', 1, 11, /unexpected character "\$"/);
    fails('fn a() {\n  if (b {\n}', 2, 6, /unclosed "\("/);
    fails('/* open', 1, 1, /unterminated block comment/);
    fails('fn a() {} fn a() {}', 1, 14, /declared twice/);
    fails('let a = 1;', 1, 1, /expected a declaration/);
    fails('const a = 1', 1, 12, /expected ";"/);
    fails('fn a', 1, 5, /expected "\("/);
    fails('struct', 1, 7, /expected/);
  });
  test('an empty module is a module', () => {
    assert.equal(minify(''), '');
    assert.equal(minify(' // nothing\n'), '');
  });
});
