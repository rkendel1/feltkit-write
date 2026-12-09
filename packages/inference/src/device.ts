import type { DeviceAssessment, ModelDescriptor } from "./types.ts";

/** The subset of the WebGPU API the assessment reads; typed locally so non-WebGPU hosts compile. */
interface GPUAdapterLike {
  features: { has(name: string): boolean };
  limits: { maxBufferSize: number; maxStorageBufferBindingSize: number };
  info?: { vendor?: string; architecture?: string; description?: string; isFallbackAdapter?: boolean };
  isFallbackAdapter?: boolean;
}
export interface NavigatorLike {
  gpu?: { requestAdapter(options?: { powerPreference?: string }): Promise<GPUAdapterLike | null> };
  deviceMemory?: number;
  storage?: { estimate(): Promise<{ quota?: number; usage?: number }> };
}

const MB = 1024 * 1024;

/**
 * Assesses what this device can run. Never assumes WebGPU: a browser without it, a blocked adapter, or a
 * software (CPU) adapter are each reported with the reason.
 */
export async function assessDevice(nav: NavigatorLike | undefined = (globalThis as { navigator?: NavigatorLike }).navigator): Promise<DeviceAssessment> {
  const reasons: string[] = [];
  const base: Pick<DeviceAssessment, "deviceMemoryGB" | "storage"> = {};
  if (nav?.deviceMemory) base.deviceMemoryGB = nav.deviceMemory;
  try {
    const est = await nav?.storage?.estimate();
    if (est?.quota !== undefined) base.storage = { quotaMB: Math.round(est.quota / MB), usageMB: Math.round((est.usage ?? 0) / MB) };
  } catch {
    // storage estimate is optional
  }
  if (!nav?.gpu) {
    reasons.push("This browser does not expose WebGPU (navigator.gpu is missing). Local AI is unavailable; all rule-based checks still work.");
    return { webgpu: false, tier: "none", reasons, ...base };
  }
  let adapter: GPUAdapterLike | null = null;
  try {
    adapter = await nav.gpu.requestAdapter({ powerPreference: "high-performance" });
  } catch (error) {
    reasons.push(`WebGPU adapter request failed: ${(error as Error).message}`);
  }
  if (!adapter) {
    reasons.push("WebGPU is present but no GPU adapter is available (blocked, disabled, or unsupported hardware).");
    return { webgpu: false, tier: "none", reasons, ...base };
  }
  const info = adapter.info ?? {};
  const architecture = info.architecture ?? "";
  const isFallback = Boolean(info.isFallbackAdapter ?? adapter.isFallbackAdapter) || /swiftshader/i.test(architecture) || /swiftshader|llvmpipe|lavapipe/i.test(info.description ?? "");
  const a = {
    vendor: info.vendor ?? "",
    architecture,
    description: info.description ?? "",
    isFallback,
    shaderF16: adapter.features.has("shader-f16"),
    maxBufferSizeMB: Math.round(adapter.limits.maxBufferSize / MB),
    maxStorageBufferBindingSizeMB: Math.round(adapter.limits.maxStorageBufferBindingSize / MB),
  };
  let tier: DeviceAssessment["tier"];
  if (isFallback) {
    tier = "software";
    reasons.push("The WebGPU adapter is a software (CPU) implementation. Models can load, but rewriting will be very slow.");
  } else if (a.maxStorageBufferBindingSizeMB < 256 || (base.deviceMemoryGB !== undefined && base.deviceMemoryGB < 4)) {
    tier = "low";
    reasons.push("Limited GPU buffer size or device memory: only the smallest models are recommended.");
  } else if ((base.deviceMemoryGB ?? 8) >= 8 && a.maxBufferSizeMB >= 2048) {
    tier = "high";
    reasons.push("A capable GPU: mid-size models should run interactively.");
  } else {
    tier = "standard";
    reasons.push("A WebGPU-capable GPU: small models should run interactively.");
  }
  if (!a.shaderF16) reasons.push("The GPU lacks shader-f16: only f32 model variants can run (they need more memory).");
  return { webgpu: true, adapter: a, tier, reasons, ...base };
}

/** Whether a model can run on this device, and why not. */
export function compatibility(model: ModelDescriptor, device: DeviceAssessment): { ok: boolean; reasons: string[] } {
  const reasons: string[] = [];
  if (!device.webgpu) reasons.push("WebGPU is unavailable.");
  if (model.requiresShaderF16 && !device.adapter?.shaderF16) reasons.push("Needs shader-f16, which this GPU lacks.");
  if (model.downloadMB && device.storage && device.storage.quotaMB - device.storage.usageMB < model.downloadMB * 1.1) reasons.push("Not enough browser storage for the download.");
  if (model.vramRequiredMB && device.tier === "low" && model.vramRequiredMB > 1000) reasons.push("Likely too large for this device's memory.");
  return { ok: reasons.length === 0, reasons };
}

export type ModelPreference = "smallest" | "balanced" | "quality";

/**
 * Picks a model deterministically from what the device can run. Prefers f16 variants when supported (less
 * memory), never selects a model that fails {@link compatibility}, and returns null when nothing fits.
 */
export function selectModel(models: readonly ModelDescriptor[], device: DeviceAssessment, preference: ModelPreference = "balanced"): ModelDescriptor | null {
  const runnable = models.filter((m) => compatibility(m, device).ok);
  if (!runnable.length) return null;
  const byF16 = runnable.filter((m) => m.requiresShaderF16 === Boolean(device.adapter?.shaderF16));
  const pool = (byF16.length ? byF16 : runnable).slice().sort((a, b) => (a.vramRequiredMB ?? 0) - (b.vramRequiredMB ?? 0));
  if (preference === "smallest" || device.tier === "software" || device.tier === "low") return pool[0]!;
  if (preference === "quality" && device.tier === "high") return pool[pool.length - 1]!;
  // Balanced: the largest model under ~2 GB of VRAM on high-tier devices, ~1 GB otherwise.
  const budget = device.tier === "high" ? 2000 : 1000;
  const fitting = pool.filter((m) => (m.vramRequiredMB ?? 0) <= budget);
  return (fitting.length ? fitting[fitting.length - 1] : pool[0])!;
}
