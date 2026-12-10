import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { test } from 'node:test';
import { minify } from '../src/index.ts';
import { openDevice } from './support/gpu.ts';

const SIZE = 256;

async function render(device: GPUDevice, code: string): Promise<Uint8Array> {
  const module = device.createShaderModule({ code });
  const pipeline = await device.createRenderPipelineAsync({
    layout: 'auto',
    vertex: { module, entryPoint: 'cover' },
    fragment: {
      module,
      entryPoint: 'shade',
      targets: [{ format: 'rgba8unorm' }],
      constants: { 3: 1.3 },
    },
  });
  const uniforms = device.createBuffer({
    size: 16,
    usage: GPUBufferUsage.UNIFORM | GPUBufferUsage.COPY_DST,
  });
  const frame = new DataView(new ArrayBuffer(16));
  [SIZE, SIZE, 0.7].forEach((value, i) => void frame.setFloat32(i * 4, value, true));
  frame.setUint32(12, 96, true);
  device.queue.writeBuffer(uniforms, 0, frame.buffer);
  const target = device.createTexture({
    size: [SIZE, SIZE],
    format: 'rgba8unorm',
    usage: GPUTextureUsage.RENDER_ATTACHMENT | GPUTextureUsage.COPY_SRC,
  });
  const pixels = device.createBuffer({
    size: SIZE * SIZE * 4,
    usage: GPUBufferUsage.COPY_DST | GPUBufferUsage.MAP_READ,
  });
  const encoder = device.createCommandEncoder();
  const pass = encoder.beginRenderPass({
    colorAttachments: [{ view: target.createView(), loadOp: 'clear', storeOp: 'store' }],
  });
  pass.setPipeline(pipeline);
  pass.setBindGroup(
    0,
    device.createBindGroup({
      layout: pipeline.getBindGroupLayout(0),
      entries: [{ binding: 0, resource: { buffer: uniforms } }],
    }),
  );
  pass.draw(3);
  pass.end();
  encoder.copyTextureToBuffer({ texture: target }, { buffer: pixels, bytesPerRow: SIZE * 4 }, [
    SIZE,
    SIZE,
  ]);
  device.queue.submit([encoder.finish()]);
  await pixels.mapAsync(GPUMapMode.READ);
  return new Uint8Array(pixels.getMappedRange().slice(0));
}

test('the minified scene renders the same pixels', async () => {
  const device = await openDevice();
  const source = await readFile(new URL('fixtures/scene.wgsl', import.meta.url), 'utf8');
  const before = await render(device, source);
  assert.ok(new Set(before).size > 100, 'the scene shows something');
  for (const mangle of [true, 'locals', false] as const) {
    assert.deepEqual(await render(device, minify(source, { mangle })), before);
  }
  device.destroy();
});
