/**
 * Run as a child process: builds every pipeline it can from the shaders on stdin with Dawn told to
 * print the native code it generates. Dawn renames every symbol on the way and drops what an entry
 * point does not use, so two shaders that mean the same print the same.
 */
import { openDevice } from './gpu.ts';

const chunks: Buffer[] = [];
for await (const chunk of process.stdin) chunks.push(chunk);
const pairs: { name: string; before: string; after: string }[] = JSON.parse(
  Buffer.concat(chunks).toString(),
);
const device = await openDevice([
  'enable-dawn-features=dump_shaders',
  'disable-dawn-features=blob_cache',
]);
const mark = (text: string): void => {
  process.stdout.write(`\n@@${text}\n`);
};

const entry = (source: string, stage: string): string | undefined =>
  new RegExp(`@${stage}\\b[^{;]*?\\bfn\\s+(\\w+)`).exec(source.replace(/\/\/.*/g, ''))?.[1];

async function build(source: string): Promise<string[]> {
  const module = device.createShaderModule({ code: source });
  const built: string[] = [];
  const attempt = async (name: string, make: () => Promise<unknown>): Promise<boolean> => {
    mark(`begin ${name}`);
    const ok = await make().then(
      () => true,
      () => false,
    );
    mark(ok ? 'built' : 'failed');
    if (ok) built.push(name);
    return ok;
  };
  const [compute, vertex, fragment] = ['compute', 'vertex', 'fragment'].map((s) =>
    entry(source, s),
  );
  if (compute) {
    await attempt('compute', () =>
      device.createComputePipelineAsync({
        layout: 'auto',
        compute: { module, entryPoint: compute },
      }),
    );
  }
  if (!vertex) return built;
  // Attributes a shader does not read are allowed, so all of one type fits any shader using that type.
  for (const format of ['float32x4', 'uint32x4', 'sint32x4'] as const) {
    const attributes = Array.from({ length: 16 }, (_, i) => ({
      format,
      offset: i * 16,
      shaderLocation: i,
    }));
    const state = { module, entryPoint: vertex, buffers: [{ arrayStride: 256, attributes }] };
    const depthStencil = {
      format: 'depth32float',
      depthWriteEnabled: true,
      depthCompare: 'less',
    } as const;
    const alone = await attempt('vertex', () =>
      device.createRenderPipelineAsync({ layout: 'auto', vertex: state, depthStencil }),
    );
    if (!alone) continue;
    for (let targets = 1; fragment && targets <= 4; targets++) {
      const both = await attempt('vertex+fragment', () =>
        device.createRenderPipelineAsync({
          layout: 'auto',
          vertex: state,
          depthStencil,
          fragment: {
            module,
            entryPoint: fragment,
            targets: Array.from({ length: targets }, () => ({ format: 'rgba8unorm' as const })),
          },
        }),
      );
      if (both) break;
    }
    break;
  }
  return built;
}

device.addEventListener('uncapturederror', (event) => event.preventDefault());
for (const { name, before, after } of pairs) {
  mark(`shader ${name}`);
  mark('before');
  await build(before);
  mark('after');
  await build(after);
}
mark('end');
process.exit(0);
