import { translate } from 'naga-wasm';

/**
 * `vec3f` is `vec3<f32>` by definition, yet naga numbers its types by the order it meets them, so both
 * sides are written the same way before they are compared.
 * Null when naga does not take the shader.
 */
export function spirv(source: string): string | null {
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
