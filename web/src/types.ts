export type OutputMode = "RGB" | "CMYK";
export type JobStatus = "queued" | "processing" | "done" | "failed";
export type BleedMode = "standard" | "ai";
export type ScaleMode = "fit" | "fill";

export interface JobRecord {
  id: string;
  filename: string;
  status: JobStatus;
  output_mode: OutputMode;
  bleed_mode: BleedMode;
  target_dpi: number;
  output_width_in?: number | null;
  output_height_in?: number | null;
  scale_mode?: ScaleMode;
  add_bleed: boolean;
  add_crop_marks: boolean;
  upscale_images: boolean;
  message: string;
  created_at: string;
  updated_at: string;
  output_file?: string | null;
}

export interface JobListResponse {
  jobs: JobRecord[];
}

export interface PreviewThumb {
  page: number;
  src: string;
}

export interface PreviewInfo {
  page_count: number;
  page_size_label: string;
  resolution_label: string;
  color_space_label: string;
  width_px?: number | null;
  height_px?: number | null;
  source_dpi?: number | null;
  source_width_in?: number | null;
  source_height_in?: number | null;
}

export interface PreviewResponse {
  thumbnails: PreviewThumb[];
  info: PreviewInfo;
}
