import type { BleedMode, JobListResponse, JobRecord, OutputMode, PreviewResponse, ScaleMode } from "./types";

const API_BASE = import.meta.env.VITE_API_BASE ?? "http://localhost:8000";
const REQUEST_TIMEOUT_MS = 45_000;
const CREATE_JOB_TIMEOUT_MS = 240_000;

async function fetchWithTimeout(url: string, init?: RequestInit, timeoutMs = REQUEST_TIMEOUT_MS): Promise<Response> {
  const controller = new AbortController();
  const timeout = window.setTimeout(() => controller.abort(), timeoutMs);
  try {
    return await fetch(url, { ...init, signal: controller.signal });
  } catch (error) {
    if (error instanceof DOMException && error.name === "AbortError") {
      throw new Error("Request timed out. Please try again.");
    }
    throw error;
  } finally {
    window.clearTimeout(timeout);
  }
}

export interface CreateJobPayload {
  file: File;
  outputMode: OutputMode;
  bleedMode: BleedMode;
  targetDpi: number;
  outputWidthIn?: number;
  outputHeightIn?: number;
  scaleMode: ScaleMode;
  addBleed: boolean;
  addCropMarks: boolean;
  upscaleImages: boolean;
}

export async function createJob(payload: CreateJobPayload): Promise<JobRecord> {
  const form = new FormData();
  form.append("file", payload.file);
  form.append("output_mode", payload.outputMode);
  form.append("bleed_mode", payload.bleedMode);
  form.append("target_dpi", String(payload.targetDpi));
  if (payload.outputWidthIn && payload.outputHeightIn) {
    form.append("output_width_in", String(payload.outputWidthIn));
    form.append("output_height_in", String(payload.outputHeightIn));
  }
  form.append("scale_mode", payload.scaleMode);
  form.append("add_bleed", String(payload.addBleed));
  form.append("add_crop_marks", String(payload.addCropMarks));
  form.append("upscale_images", String(payload.upscaleImages));

  const response = await fetchWithTimeout(`${API_BASE}/api/jobs`, {
    method: "POST",
    body: form,
  }, CREATE_JOB_TIMEOUT_MS);

  if (!response.ok) {
    throw new Error("Failed to create processing job");
  }

  return (await response.json()) as JobRecord;
}

export async function listJobs(): Promise<JobRecord[]> {
  const response = await fetchWithTimeout(`${API_BASE}/api/jobs`);
  if (!response.ok) {
    throw new Error("Failed to load jobs");
  }
  const data = (await response.json()) as JobListResponse;
  return data.jobs;
}

export function downloadUrl(jobId: string): string {
  return `${API_BASE}/api/jobs/${jobId}/download`;
}

export async function generatePreview(file: File): Promise<PreviewResponse> {
  const form = new FormData();
  form.append("file", file);
  const response = await fetchWithTimeout(`${API_BASE}/api/preview`, {
    method: "POST",
    body: form,
  });
  if (!response.ok) {
    throw new Error("Preview generation failed");
  }
  return (await response.json()) as PreviewResponse;
}

export async function getJobFlipbook(jobId: string): Promise<PreviewResponse> {
  const response = await fetchWithTimeout(`${API_BASE}/api/jobs/${jobId}/flipbook`);
  if (!response.ok) {
    throw new Error("Unable to load flipbook preview");
  }
  return (await response.json()) as PreviewResponse;
}
