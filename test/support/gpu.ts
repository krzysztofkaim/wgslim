import { create, globals } from 'webgpu';

Object.assign(globalThis, globals);
/** Dawn's binding crashes if its instance is collected while a device is still in use. */
const instances: GPU[] = [];

/** A device from Dawn, the WebGPU implementation Chrome ships, with every shader feature it has. */
export async function openDevice(flags: string[] = []): Promise<GPUDevice> {
  const gpu = create(flags);
  instances.push(gpu);
  const adapter = await gpu.requestAdapter();
  if (!adapter) throw new Error('no WebGPU adapter (on Linux: install mesa-vulkan-drivers)');
  const requiredFeatures = [...adapter.features].filter((name) =>
    /^(?:shader-f16|subgroups|clip-distances|dual-source-blending)$/.test(name),
  ) as GPUFeatureName[];
  return adapter.requestDevice({ requiredFeatures });
}

/** The first error the compiler reports, or null. */
export async function compileError(device: GPUDevice, code: string): Promise<string | null> {
  device.pushErrorScope('validation');
  const module = device.createShaderModule({ code });
  const { messages } = await module.getCompilationInfo();
  const scope = await device.popErrorScope();
  return messages.find(({ type }) => type === 'error')?.message ?? scope?.message ?? null;
}
