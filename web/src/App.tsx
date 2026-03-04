import { DragEvent, FormEvent, useEffect, useMemo, useRef, useState } from "react";
import { PDFDocument } from "pdf-lib";
import { createJob, downloadUrl, generatePreview, getJobFlipbook, listJobs } from "./api";
import type { BleedMode, JobRecord, OutputMode, PreviewInfo, PreviewThumb, ScaleMode } from "./types";

type Step = "upload" | "configure" | "processing" | "done";
type UploadState = "idle" | "uploading" | "success" | "error";
type ThemeMode = "light" | "dark";
type ConfigureStep = "preview" | "outputSize" | "marks" | "color";
type JobSummary = {
  pageCount: number;
  pageSize: string;
  resolution: string;
  inputColor: string;
  outputColor: OutputMode;
  addBleed: boolean;
  addCropMarks: boolean;
  upscaleImages: boolean;
  estimatedUpscaledResolution: string;
  bleedMode: BleedMode;
  targetDpi: number;
  outputSizeLabel: string;
  scaleMode: ScaleMode;
  printQualityLabel: string;
  printQualityStatus: "optimal" | "below";
};

type OutputSizeOption = {
  id: string;
  label: string;
  detail: string;
  widthIn: number;
  heightIn: number;
  recommended?: boolean;
  baseDpi: number;
  upscaleDpi: number;
  qualityLabel: string;
  qualityStatus: "optimal" | "below";
  warning?: string;
};

const ETA_FACTOR_STORAGE_KEY = "print_rescue_eta_factor_v1";
const THEME_MODE_STORAGE_KEY = "print_rescue_theme_mode_v1";

const STEP_ITEMS: Array<{ key: Step; label: string }> = [
  { key: "upload", label: "Upload" },
  { key: "configure", label: "Configure" },
  { key: "processing", label: "Process" },
  { key: "done", label: "Download" },
];

function App() {
  const [nowMs, setNowMs] = useState(() => Date.now());
  const [etaFactor, setEtaFactor] = useState(() => {
    try {
      const raw = window.localStorage.getItem(ETA_FACTOR_STORAGE_KEY);
      const parsed = raw ? Number(raw) : NaN;
      if (Number.isFinite(parsed) && parsed >= 0.9 && parsed <= 4) {
        return parsed;
      }
    } catch {
      // Ignore storage errors in browser privacy modes.
    }
    return 1.8;
  });
  const [pendingFile, setPendingFile] = useState<File | null>(null);
  const [themeMode, setThemeMode] = useState<ThemeMode>(() => {
    try {
      const raw = window.localStorage.getItem(THEME_MODE_STORAGE_KEY);
      if (raw === "light" || raw === "dark") {
        return raw;
      }
    } catch {
      // Ignore storage errors in privacy mode.
    }
    return window.matchMedia("(prefers-color-scheme: dark)").matches ? "dark" : "light";
  });
  const [file, setFile] = useState<File | null>(null);
  const [uploadState, setUploadState] = useState<UploadState>("idle");
  const [uploadProgress, setUploadProgress] = useState(0);
  const [uploadMessage, setUploadMessage] = useState("");
  const [dragActive, setDragActive] = useState(false);

  const [outputMode, setOutputMode] = useState<OutputMode>("CMYK");
  const [colorGuideOpen, setColorGuideOpen] = useState(false);
  const [bleedMode] = useState<BleedMode>("ai");
  const [scaleMode] = useState<ScaleMode>("fill");
  const [targetDpi, setTargetDpi] = useState(300);
  const [addBleed, setAddBleed] = useState(true);
  const [addCropMarks, setAddCropMarks] = useState(true);
  const [upscaleImages, setUpscaleImages] = useState(false);

  const [jobs, setJobs] = useState<JobRecord[]>([]);
  const [activeJobId, setActiveJobId] = useState<string | null>(null);
  const [jobSummaries, setJobSummaries] = useState<Record<string, JobSummary>>({});
  const [downloadedJobs, setDownloadedJobs] = useState<Record<string, boolean>>({});
  const [error, setError] = useState<string>("");
  const [submitting, setSubmitting] = useState(false);

  const [previewLoading, setPreviewLoading] = useState(false);
  const [previewProgress, setPreviewProgress] = useState(0);
  const [previewExpanded, setPreviewExpanded] = useState(true);
  const [thumbnails, setThumbnails] = useState<PreviewThumb[]>([]);
  const [previewInfo, setPreviewInfo] = useState<PreviewInfo | null>(null);
  const [removedPages, setRemovedPages] = useState<number[]>([]);
  const [isPdfFile, setIsPdfFile] = useState(false);
  const [thumbnailsGenerated, setThumbnailsGenerated] = useState(false);

  const [flipbookOpen, setFlipbookOpen] = useState(false);
  const [flipbookLoading, setFlipbookLoading] = useState(false);
  const [flipbookPages, setFlipbookPages] = useState<PreviewThumb[]>([]);
  const [flipbookIndex, setFlipbookIndex] = useState(0);
  const [recentJobsExpanded, setRecentJobsExpanded] = useState(false);
  const [selectedOutputSizeId, setSelectedOutputSizeId] = useState("source");
  const [configureStep, setConfigureStep] = useState<ConfigureStep>("preview");
  const [hiddenPageNotice, setHiddenPageNotice] = useState<{ page: number } | null>(null);
  const [pendingRemovePage, setPendingRemovePage] = useState<number | null>(null);

  const previewRunId = useRef(0);
  const fileInputRef = useRef<HTMLInputElement | null>(null);
  const calibratedJobIdsRef = useRef<Record<string, boolean>>({});

  const activeJob = useMemo(
    () => jobs.find((job) => job.id === activeJobId) ?? null,
    [jobs, activeJobId]
  );

  const visibleThumbs = useMemo(
    () => thumbnails.filter((thumb) => !removedPages.includes(thumb.page)),
    [thumbnails, removedPages]
  );

  const step: Step = useMemo(() => {
    if (!file || !thumbnailsGenerated) return "upload";
    if (!activeJob) return "configure";
    if (activeJob.status === "done") return "done";
    return "processing";
  }, [file, thumbnailsGenerated, activeJob]);

  const currentStepIndex = useMemo(
    () => STEP_ITEMS.findIndex((item) => item.key === step),
    [step]
  );
  const totalSteps = STEP_ITEMS.length;
  const currentStepNumber = Math.max(1, currentStepIndex + 1);
  const workflowPercent = Math.round((currentStepNumber / totalSteps) * 100);
  const outputSizeOptions = useMemo(
    () => buildOutputSizeOptions(previewInfo, isPdfFile, upscaleImages, targetDpi),
    [previewInfo, isPdfFile, upscaleImages, targetDpi]
  );
  const selectedOutputSize = useMemo(
    () => outputSizeOptions.find((item) => item.id === selectedOutputSizeId) ?? outputSizeOptions[0] ?? null,
    [outputSizeOptions, selectedOutputSizeId]
  );
  const selectedQualityDpi = useMemo(() => {
    if (!selectedOutputSize) return 0;
    return upscaleImages ? selectedOutputSize.upscaleDpi : selectedOutputSize.baseDpi;
  }, [selectedOutputSize, upscaleImages]);
  const selectedQuality = useMemo(() => classifyDpi(selectedQualityDpi), [selectedQualityDpi]);
  const footerDateLabel = useMemo(
    () => new Date().toLocaleDateString("en-US", { year: "numeric", month: "short", day: "2-digit" }),
    []
  );
  const nextStepMessage = useMemo(() => {
    if (step === "upload") {
      return {
        title: "Next: Add your file",
        detail: "Drag and drop a PDF/image or click Choose File. Upload starts automatically.",
      };
    }
    if (step === "configure") {
      return {
        title: "Next: Confirm output settings",
        detail: "Choose RGB/CMYK and print options, then click Generate Print-Ready PDF.",
      };
    }
    if (step === "processing") {
      return {
        title: "Next: Wait for processing",
        detail: "Your file is rendering now. Download and flipbook preview will unlock when complete.",
      };
    }
    return {
      title: "Next: Deliver your file",
      detail: "Download the final PDF or open Flipbook Preview to inspect pages at larger size.",
    };
  }, [step]);

  useEffect(() => {
    void refreshJobs();
  }, []);

  useEffect(() => {
    const timer = setInterval(() => {
      void refreshJobs();
    }, 1800);
    return () => clearInterval(timer);
  }, []);

  useEffect(() => {
    const timer = window.setInterval(() => setNowMs(Date.now()), 1000);
    return () => window.clearInterval(timer);
  }, []);

  useEffect(() => {
    try {
      window.localStorage.setItem(ETA_FACTOR_STORAGE_KEY, String(etaFactor));
    } catch {
      // Ignore storage errors in browser privacy modes.
    }
  }, [etaFactor]);

  useEffect(() => {
    document.documentElement.dataset.theme = themeMode;
    document.documentElement.style.colorScheme = themeMode;
    try {
      window.localStorage.setItem(THEME_MODE_STORAGE_KEY, themeMode);
    } catch {
      // Ignore storage errors in privacy mode.
    }
  }, [themeMode]);

  useEffect(() => {
    if (outputSizeOptions.length === 0) return;
    if (!outputSizeOptions.some((option) => option.id === selectedOutputSizeId)) {
      setSelectedOutputSizeId(outputSizeOptions[0].id);
    }
  }, [outputSizeOptions, selectedOutputSizeId]);

  async function refreshJobs() {
    try {
      const data = await listJobs();
      setJobs(data);
    } catch {
      // Non-blocking for beta.
    }
  }

  function onFilePicked(nextFile: File | null) {
    setPendingFile(nextFile);
    setFile(null);
    setUploadState("idle");
    setUploadProgress(0);
    setUploadMessage("");
    setError("");
    setThumbnails([]);
    setPreviewInfo(null);
    setRemovedPages([]);
    setThumbnailsGenerated(false);
    setPreviewExpanded(true);
    setPreviewProgress(0);
    setIsPdfFile(false);
    setSelectedOutputSizeId("source");
    setConfigureStep("preview");
    setHiddenPageNotice(null);
    setPendingRemovePage(null);
  }

  async function startUploadForFile(nextFile: File) {
    onFilePicked(nextFile);
    setError("");
    setUploadState("uploading");
    setUploadProgress(0);
    setUploadMessage("Uploading file...");

    try {
      const uploadedFile = await readFileWithProgress(nextFile, (progress) => {
        setUploadProgress(progress);
      });

      setFile(uploadedFile);
      const looksLikePdf =
        uploadedFile.type === "application/pdf" || uploadedFile.name.toLowerCase().endsWith(".pdf");
      setIsPdfFile(looksLikePdf);
      setUploadState("success");
      setUploadMessage("Upload successful. Thumbnails generated automatically.");
      setUploadProgress(100);
      await runThumbnailExtraction(uploadedFile, looksLikePdf);
    } catch {
      setUploadState("error");
      setUploadMessage("Upload failed. Try again.");
      setError("Upload failed. Please choose the file again.");
    }
  }

  function handleDragOver(event: DragEvent<HTMLDivElement>) {
    event.preventDefault();
    if (!dragActive) {
      setDragActive(true);
    }
  }

  function handleDragLeave(event: DragEvent<HTMLDivElement>) {
    if (!event.currentTarget.contains(event.relatedTarget as Node | null)) {
      setDragActive(false);
    }
  }

  function handleDrop(event: DragEvent<HTMLDivElement>) {
    event.preventDefault();
    setDragActive(false);
    const dropped = event.dataTransfer.files?.[0] ?? null;
    if (dropped) {
      void startUploadForFile(dropped);
    }
  }

  function readFileWithProgress(selectedFile: File, onProgress: (progress: number) => void): Promise<File> {
    return new Promise((resolve, reject) => {
      const reader = new FileReader();

      reader.onprogress = (event) => {
        if (event.lengthComputable) {
          const progress = Math.min(100, Math.round((event.loaded / event.total) * 100));
          onProgress(progress);
        }
      };

      reader.onload = () => {
        const result = reader.result;
        if (!(result instanceof ArrayBuffer)) {
          reject(new Error("Unable to read file"));
          return;
        }
        const normalizedType = selectedFile.type || "application/octet-stream";
        resolve(new File([result], selectedFile.name, { type: normalizedType }));
      };

      reader.onerror = () => reject(new Error("Unable to read file"));
      reader.readAsArrayBuffer(selectedFile);
    });
  }

  async function runThumbnailExtraction(targetFile: File, pdfLike: boolean) {
    const runId = ++previewRunId.current;
    setPreviewLoading(true);
    setPreviewProgress(0);
    setThumbnails([]);
    setPreviewInfo(null);
    setRemovedPages([]);
    setThumbnailsGenerated(false);
    setError("");

    try {
      setPreviewProgress(15);
      const preview = await generatePreview(targetFile);
      if (previewRunId.current !== runId) return;

      setPreviewProgress(70);
      setThumbnails(preview.thumbnails);
      setPreviewInfo(preview.info);
      setPreviewProgress(100);

      if (pdfLike && preview.thumbnails.length === 0) {
        throw new Error("No pages found");
      }

      setThumbnailsGenerated(true);
      setPreviewExpanded(true);
      const options = buildOutputSizeOptions(preview.info, pdfLike, upscaleImages, targetDpi);
      if (options.length > 0) {
        setSelectedOutputSizeId(options[0].id);
      }
    } catch {
      setError("Preview could not be generated for this file.");
    } finally {
      if (previewRunId.current === runId) {
        setPreviewLoading(false);
      }
    }
  }

  async function handleSubmit(event: FormEvent) {
    event.preventDefault();
    if (!file) {
      setError("Upload a file first.");
      return;
    }
    if (!thumbnailsGenerated) {
      setError("Extract thumbnails before generating the print-ready PDF.");
      return;
    }

    setError("");
    setSubmitting(true);

    try {
      const uploadFile = await buildUploadFile(file);
      const summary: JobSummary = {
        pageCount: isPdfFile ? visibleThumbs.length : 1,
        pageSize: previewInfo?.page_size_label ?? "Unknown",
        resolution: previewInfo?.resolution_label ?? "Unknown",
        inputColor: previewInfo?.color_space_label ?? "Unknown",
        outputColor: outputMode,
        addBleed,
        addCropMarks,
        upscaleImages,
        estimatedUpscaledResolution: estimateUpscaledResolution(previewInfo?.resolution_label, upscaleImages),
        bleedMode,
        targetDpi,
        outputSizeLabel: selectedOutputSize
          ? `${selectedOutputSize.widthIn.toFixed(2)} x ${selectedOutputSize.heightIn.toFixed(2)} in`
          : "Source size",
        scaleMode,
        printQualityLabel: selectedQuality.label,
        printQualityStatus: selectedQuality.status,
      };
      const job = await createJob({
        file: uploadFile,
        outputMode,
        bleedMode,
        targetDpi,
        outputWidthIn: selectedOutputSize?.widthIn,
        outputHeightIn: selectedOutputSize?.heightIn,
        scaleMode,
        addBleed,
        addCropMarks,
        upscaleImages,
      });
      setActiveJobId(job.id);
      setJobs((prev) => [job, ...prev.filter((item) => item.id !== job.id)]);
      setJobSummaries((prev) => ({ ...prev, [job.id]: summary }));
      setDownloadedJobs((prev) => ({ ...prev, [job.id]: false }));
      void refreshJobs();
    } catch (err) {
      setError(err instanceof Error ? err.message : "Unable to process file");
    } finally {
      setSubmitting(false);
    }
  }

  async function buildUploadFile(originalFile: File): Promise<File> {
    if (!isPdfFile || removedPages.length === 0) {
      return originalFile;
    }

    const sourceBuffer = await originalFile.arrayBuffer();
    const sourcePdf = await PDFDocument.load(sourceBuffer);
    const totalPages = sourcePdf.getPageCount();
    const keepIndexes = Array.from({ length: totalPages }, (_, index) => index).filter(
      (index) => !removedPages.includes(index + 1)
    );

    if (keepIndexes.length === 0) {
      throw new Error("At least one page must remain before generating the PDF.");
    }

    const nextPdf = await PDFDocument.create();
    const copiedPages = await nextPdf.copyPages(sourcePdf, keepIndexes);
    copiedPages.forEach((page) => nextPdf.addPage(page));

    const updatedBytes = await nextPdf.save();
    const normalizedBytes = Uint8Array.from(updatedBytes);
    const updatedName = originalFile.name.replace(/\.pdf$/i, "") + "-edited.pdf";
    return new File([normalizedBytes], updatedName, { type: "application/pdf" });
  }

  function removePage(pageNumber: number) {
    if (removedPages.includes(pageNumber)) return;
    setPendingRemovePage(pageNumber);
  }

  function confirmRemovePage() {
    if (!pendingRemovePage) return;
    const pageNumber = pendingRemovePage;
    if (!removedPages.includes(pageNumber)) {
      setRemovedPages((prev) => [...prev, pageNumber]);
    }
    setHiddenPageNotice({ page: pageNumber });
    setPendingRemovePage(null);
  }

  function cancelRemovePage() {
    setPendingRemovePage(null);
  }

  function restoreAllPages() {
    setRemovedPages([]);
    setHiddenPageNotice(null);
    setPendingRemovePage(null);
  }

  function restoreOnePage(pageNumber: number) {
    setRemovedPages((prev) => prev.filter((page) => page !== pageNumber));
    setHiddenPageNotice((prev) => (prev?.page === pageNumber ? null : prev));
    setPendingRemovePage((prev) => (prev === pageNumber ? null : prev));
  }

  function resetFlow() {
    setPendingFile(null);
    setFile(null);
    setUploadState("idle");
    setUploadProgress(0);
    setUploadMessage("");
    setThumbnails([]);
    setPreviewInfo(null);
    setRemovedPages([]);
    setThumbnailsGenerated(false);
    setPreviewExpanded(true);
    setPreviewProgress(0);
    setIsPdfFile(false);
    setActiveJobId(null);
    setJobSummaries({});
    setDownloadedJobs({});
    setFlipbookOpen(false);
    setFlipbookPages([]);
    setFlipbookIndex(0);
    setError("");
    setDragActive(false);
    setSelectedOutputSizeId("source");
    setConfigureStep("preview");
    setHiddenPageNotice(null);
    setPendingRemovePage(null);
  }

  async function handleDownload(jobId: string) {
    try {
      const response = await fetch(downloadUrl(jobId));
      if (!response.ok) {
        throw new Error("Download failed");
      }
      const blob = await response.blob();
      const href = URL.createObjectURL(blob);
      const anchor = document.createElement("a");
      anchor.href = href;
      anchor.download = `print-rescue-${jobId}.pdf`;
      document.body.appendChild(anchor);
      anchor.click();
      anchor.remove();
      URL.revokeObjectURL(href);
      setDownloadedJobs((prev) => ({ ...prev, [jobId]: true }));
    } catch {
      setError("Download failed. Please try again.");
    }
  }

  async function openFlipbook(jobId: string) {
    setFlipbookLoading(true);
    setFlipbookOpen(true);
    setFlipbookPages([]);
    setFlipbookIndex(0);
    try {
      const response = await getJobFlipbook(jobId);
      setFlipbookPages(response.thumbnails);
      setFlipbookIndex(0);
    } catch {
      setError("Unable to load flipbook preview.");
      setFlipbookOpen(false);
    } finally {
      setFlipbookLoading(false);
    }
  }

  const activeSummary = activeJob ? jobSummaries[activeJob.id] : null;
  const activeProgress = estimateJobProgress(activeJob, activeSummary, nowMs, etaFactor);
  const showUploadCard = step === "upload";
  const showConfigureCard = step === "configure";
  const showProcessCard = step === "processing";
  const showDownloadCard = step === "done" && Boolean(activeJob);
  const configureItems: Array<{ key: ConfigureStep; label: string }> = [
    { key: "preview", label: "Preview & Pages" },
    { key: "outputSize", label: "Output Size & Resolution" },
    { key: "marks", label: "Bleeds & Crop Marks" },
    { key: "color", label: "Color Profile" },
  ];
  const configureStepIndex = configureItems.findIndex((item) => item.key === configureStep);
  const canAdvancePreview = thumbnailsGenerated && (!isPdfFile || visibleThumbs.length > 0);

  useEffect(() => {
    if (!activeJob || activeJob.status !== "done") return;
    if (!activeSummary) return;
    if (calibratedJobIdsRef.current[activeJob.id]) return;

    const started = Date.parse(activeJob.created_at);
    const finished = Date.parse(activeJob.updated_at);
    if (!Number.isFinite(started) || !Number.isFinite(finished) || finished <= started) {
      calibratedJobIdsRef.current[activeJob.id] = true;
      return;
    }

    const actualSec = Math.max(1, (finished - started) / 1000);
    const baseSec = Math.max(1, estimateDurationSecondsBase(activeSummary));
    const observedFactor = clamp(actualSec / baseSec, 0.9, 4);
    const nextFactor = clamp(etaFactor * 0.7 + observedFactor * 0.3, 0.9, 4);
    setEtaFactor(nextFactor);
    calibratedJobIdsRef.current[activeJob.id] = true;
  }, [activeJob, activeSummary, etaFactor]);

  return (
    <main className="app-shell">
      <header className="hero">
        <div className="hero-top">
          <p className="eyebrow">Print Rescue Beta</p>
          <div className="hero-actions">
            <button
              type="button"
              className="secondary ghost-btn theme-toggle"
              onClick={() => setThemeMode((prev) => (prev === "dark" ? "light" : "dark"))}
              aria-label="Toggle light and dark mode"
            >
              {themeMode === "dark" ? "Light Mode" : "Dark Mode"}
            </button>
            {step !== "upload" ? (
              <button type="button" className="secondary ghost-btn" onClick={resetFlow}>
                New Job
              </button>
            ) : null}
          </div>
        </div>
        <h1>Print-Ready PDF Builder</h1>
      </header>

      <section className="panel compact workflow-panel">
        <div className="simple-progress" role="status" aria-live="polite">
          <div className="simple-progress-head">
            <p className="simple-progress-kicker">Step {currentStepNumber} of {totalSteps}</p>
            <p className="simple-progress-title">{STEP_ITEMS[currentStepIndex]?.label ?? "Upload"}</p>
          </div>
          <div className="simple-progress-track" aria-label={`Progress ${workflowPercent}%`}>
            <div className="simple-progress-fill" style={{ width: `${workflowPercent}%` }} />
          </div>
          <p className="simple-progress-detail">{nextStepMessage.detail}</p>
        </div>
      </section>

      {showUploadCard ? (
      <section className={`panel stage-card ${step === "upload" ? "active-step" : ""}`}>
        <h2 className="stage-title">1. Upload</h2>
        <div className="form">
          <div
            className={`upload-zone ${dragActive ? "drag-active" : ""}`}
            onDragOver={handleDragOver}
            onDragLeave={handleDragLeave}
            onDrop={handleDrop}
          >
            <input
              ref={fileInputRef}
              className="file-input-hidden"
              type="file"
              accept=".pdf,.png,.jpg,.jpeg"
              onChange={(e) => {
                const selected = e.target.files?.[0] ?? null;
                if (selected) {
                  void startUploadForFile(selected);
                } else {
                  onFilePicked(null);
                }
              }}
            />
            <p className="upload-title">{dragActive ? "Drop file to upload" : "Drag and drop your file"}</p>
            <p className="upload-sub">PDF, PNG, JPG supported</p>
            <button type="button" className="secondary" onClick={() => fileInputRef.current?.click()}>
              {pendingFile ? "Choose Different File" : "Choose File"}
            </button>
            {pendingFile ? (
              <p className="upload-picked">
                Selected: {pendingFile.name}
                {uploadState === "uploading" ? " • Uploading..." : ""}
              </p>
            ) : null}
          </div>

          {uploadState === "uploading" || uploadState === "success" ? (
            <div className="progress-wrap" role="status" aria-live="polite">
              <div className="progress-track">
                <div className="progress-bar" style={{ width: `${uploadProgress}%` }} />
              </div>
              <p className="progress-label">Upload {uploadProgress}%</p>
            </div>
          ) : null}

          {uploadState === "success" ? (
            <div className="success-note">
              <span className="check-icon" aria-hidden="true">
                <svg viewBox="0 0 24 24">
                  <path d="M9.2 16.2 4.8 11.8l-1.6 1.6 6 6L21 7.6 19.4 6z" />
                </svg>
              </span>
              <span>{uploadMessage}</span>
            </div>
          ) : null}

          {previewLoading ? (
            <div className="progress-wrap" role="status" aria-live="polite">
              <div className="progress-track">
                <div className="progress-bar" style={{ width: `${previewProgress}%` }} />
              </div>
              <p className="progress-label">Thumbnail extraction {previewProgress}%</p>
            </div>
          ) : null}
          {error ? <p className="error">{error}</p> : null}
        </div>
      </section>
      ) : null}

      {showConfigureCard ? (
        <section className={`panel stage-card ${step === "configure" ? "active-step" : ""}`}>
          <h2 className="stage-title">2. Configure</h2>

          {file && configureStep === "preview" ? (
            <section className="preview-card">
              <div className="preview-header">
                <h3>Document Preview</h3>
                <div className="preview-controls">
                  {removedPages.length > 0 ? (
                    <button type="button" className="secondary toggle" onClick={restoreAllPages}>
                      Restore All
                    </button>
                  ) : null}
                  {thumbnails.length > 1 ? (
                    <button
                      type="button"
                      className="secondary toggle"
                      onClick={() => setPreviewExpanded(!previewExpanded)}
                    >
                      {previewExpanded ? "Collapse Thumbnails" : `Expand Thumbnails (${thumbnails.length})`}
                    </button>
                  ) : null}
                </div>
              </div>

              {!thumbnailsGenerated ? (
                <p className="muted">Upload a file to generate page previews.</p>
              ) : thumbnails.length === 0 ? (
                <p className="muted">No pages available in this file.</p>
              ) : (
                <>
                  {pendingRemovePage ? (
                    <div className="inline-alert warning" role="status" aria-live="polite">
                      <p>Hide page {pendingRemovePage} from this run?</p>
                      <div className="inline-alert-actions">
                        <button type="button" className="secondary toggle" onClick={cancelRemovePage}>
                          Cancel
                        </button>
                        <button type="button" className="toggle" onClick={confirmRemovePage}>
                          Hide Page
                        </button>
                      </div>
                    </div>
                  ) : null}

                  {hiddenPageNotice ? (
                    <div className="inline-alert" role="status" aria-live="polite">
                      <p>Page {hiddenPageNotice.page} hidden from this run.</p>
                      <div className="inline-alert-actions">
                        <button
                          type="button"
                          className="secondary toggle"
                          onClick={() => restoreOnePage(hiddenPageNotice.page)}
                        >
                          Undo
                        </button>
                        <button
                          type="button"
                          className="secondary toggle"
                          onClick={() => setHiddenPageNotice(null)}
                        >
                          Hide notice
                        </button>
                      </div>
                    </div>
                  ) : null}

                  {previewExpanded ? (
                    <div className={`thumb-grid ${thumbnails.length === 1 ? "single-page" : ""}`}>
                      {thumbnails.map((thumb) => {
                        const isHidden = removedPages.includes(thumb.page);
                        return (
                          <figure key={`${thumb.page}-${thumb.src}`} className={isHidden ? "thumb-hidden" : ""}>
                            {!isHidden ? (
                              <button
                                type="button"
                                className="trash-btn"
                                onClick={() => removePage(thumb.page)}
                                aria-label={`Hide page ${thumb.page}`}
                                title={`Hide page ${thumb.page}`}
                              >
                                <svg viewBox="0 0 24 24" aria-hidden="true">
                                  <path d="M9 3h6l1 2h4v2H4V5h4l1-2Zm-2 6h2v9H7V9Zm4 0h2v9h-2V9Zm4 0h2v9h-2V9Z" />
                                </svg>
                              </button>
                            ) : null}
                            {isHidden ? (
                              <button
                                type="button"
                                className="restore-btn"
                                onClick={() => restoreOnePage(thumb.page)}
                                aria-label={`Restore page ${thumb.page}`}
                                title={`Restore page ${thumb.page}`}
                              >
                                <svg viewBox="0 0 24 24" aria-hidden="true">
                                  <path d="M12 5V1L7 6l5 5V7c3.3 0 6 2.7 6 6s-2.7 6-6 6a6 6 0 0 1-5.7-4H4.2A8 8 0 0 0 12 21c4.4 0 8-3.6 8-8s-3.6-8-8-8Z" />
                                </svg>
                              </button>
                            ) : null}
                            <img src={thumb.src} alt={`Page ${thumb.page} preview`} />
                            <figcaption>{isHidden ? `Page ${thumb.page} (hidden)` : `Page ${thumb.page}`}</figcaption>
                          </figure>
                        );
                      })}
                    </div>
                  ) : (
                    <div className="primary-thumb">
                      <button
                        type="button"
                        className="trash-btn"
                        onClick={() => removePage(thumbnails[0].page)}
                        aria-label={`Hide page ${thumbnails[0].page}`}
                        title={`Hide page ${thumbnails[0].page}`}
                      >
                        <svg viewBox="0 0 24 24" aria-hidden="true">
                          <path d="M9 3h6l1 2h4v2H4V5h4l1-2Zm-2 6h2v9H7V9Zm4 0h2v9h-2V9Zm4 0h2v9h-2V9Z" />
                        </svg>
                      </button>
                      <img src={thumbnails[0].src} alt={`Page ${thumbnails[0].page} preview`} />
                      <span>Page {thumbnails[0].page}</span>
                    </div>
                  )}

                  <p className="muted preview-meta">
                    Showing {visibleThumbs.length} of {thumbnails.length} pages
                    {removedPages.length > 0 ? ` (${removedPages.length} removed)` : ""}
                  </p>
                  {previewInfo ? (
                    <div className="info-grid preview-info-bottom">
                      <p>
                        <strong>Page Count:</strong> {previewInfo.page_count}
                      </p>
                      <p>
                        <strong>Size:</strong> {previewInfo.page_size_label}
                      </p>
                      <p>
                        <strong>Resolution:</strong> {previewInfo.resolution_label}
                      </p>
                      <p>
                        <strong>Color Space:</strong> {previewInfo.color_space_label}
                      </p>
                    </div>
                  ) : null}
                </>
              )}
            </section>
          ) : null}

          <form className="form" onSubmit={handleSubmit}>
            <div className="configure-flow-head">
              <p className="muted configure-step-label">Configure step {configureStepIndex + 1} of {configureItems.length}</p>
              <h3 className="configure-main-title">{configureItems[configureStepIndex]?.label ?? "Configure"}</h3>
              <ol className="configure-stepper" aria-label="Configure progress">
                {configureItems.map((item, index) => {
                  const done = index < configureStepIndex;
                  const active = index === configureStepIndex;
                  return (
                    <li key={item.key} className={`${done ? "done" : ""} ${active ? "active" : ""}`}>
                      <span>{done ? "✓" : index + 1}</span>
                      <small>{item.label}</small>
                    </li>
                  );
                })}
              </ol>
            </div>
            <div className="settings-grid">
              {configureStep === "preview" ? (
                <section className={`setting-card ${!thumbnailsGenerated ? "disabled" : ""}`}>
                  <p className="setting-eyebrow">Preview</p>
                  <h3 className="setting-title-lg">Page Selection</h3>
                  <p className="muted">Review thumbnails above, hide pages you do not want, then continue.</p>
                  <div className="info-grid">
                    <p>
                      <strong>Visible Pages:</strong> {visibleThumbs.length}
                    </p>
                    <p>
                      <strong>Hidden Pages:</strong> {removedPages.length}
                    </p>
                    <p>
                      <strong>Total Pages:</strong> {thumbnails.length}
                    </p>
                  </div>
                </section>
              ) : null}
              {configureStep === "outputSize" ? (
                <section className={`setting-card ${!thumbnailsGenerated ? "disabled" : ""}`}>
                  <p className="setting-eyebrow">Output</p>
                  <h3 className="setting-title-lg">Output Size and Resolution</h3>
                  <p className="muted">Choose final dimensions and quality settings.</p>

                  <div className="sub-setting">
                    <p className="sub-setting-title">Target Output Size</p>
                    <select
                      className="dpi-select"
                      value={selectedOutputSize?.id ?? "source"}
                      onChange={(e) => setSelectedOutputSizeId(e.target.value)}
                      disabled={!thumbnailsGenerated}
                    >
                      {outputSizeOptions.map((option) => (
                        <option key={option.id} value={option.id}>
                          {option.label}
                        </option>
                      ))}
                    </select>
                    {selectedOutputSize ? (
                      <div className="size-preview">
                        <p>
                          {selectedOutputSize.widthIn.toFixed(2)} x {selectedOutputSize.heightIn.toFixed(2)} in
                        </p>
                        <p className="muted">{selectedOutputSize.detail}</p>
                        <p className="muted">Base quality: ~{Math.round(selectedOutputSize.baseDpi)} DPI</p>
                        <p className="muted">With upscale: ~{Math.round(selectedOutputSize.upscaleDpi)} DPI</p>
                        <p className={`quality-indicator ${selectedQuality.status}`}>
                          Print Quality Validation:{" "}
                          {selectedQuality.status === "optimal" ? "Optimal" : "Below Optimal"} ({selectedQuality.label})
                        </p>
                        {selectedOutputSize.warning ? <p className="error">{selectedOutputSize.warning}</p> : null}

                        <p className="muted">Scale mode: Fill (default)</p>
                        <div className={`upscale-focus ${upscaleImages ? "active" : ""}`}>
                          <p className="upscale-title">AI Upscale for Print Quality</p>
                          <label className="toggle-row">
                            <input
                              type="checkbox"
                              checked={upscaleImages}
                              onChange={() => setUpscaleImages(!upscaleImages)}
                              disabled={!thumbnailsGenerated}
                            />
                            <span>
                              <strong>Upscale low-res images</strong>
                              <small>Improves print clarity for smaller source images.</small>
                            </span>
                            <span
                              className="warn-icon"
                              title="Upscaling improves many low-resolution images, but very poor originals may still print poorly. Check final PDF files with your printer for best quality output."
                              aria-label="Upscaling quality warning"
                            >
                              <svg viewBox="0 0 24 24" aria-hidden="true">
                                <path d="M12 2 1 21h22L12 2Zm0 5.2 5.4 10H6.6L12 7.2Zm-1 3.3v3.8h2v-3.8h-2Zm0 4.9v1.8h2v-1.8h-2Z" />
                              </svg>
                            </span>
                          </label>
                          <div className="sub-setting">
                            <p className="sub-setting-title">Target DPI</p>
                            <select
                              className="dpi-select"
                              value={targetDpi}
                              onChange={(e) => setTargetDpi(Number(e.target.value))}
                              disabled={!thumbnailsGenerated || !upscaleImages}
                            >
                              <option value={150}>150 DPI</option>
                              <option value={200}>200 DPI</option>
                              <option value={300}>300 DPI (recommended)</option>
                              <option value={450}>450 DPI</option>
                              <option value={600}>600 DPI</option>
                            </select>
                          </div>
                          {upscaleImages ? (
                            <p className="muted upscale-note">
                              Estimated post-upscale resolution:{" "}
                              {estimateUpscaledResolution(previewInfo?.resolution_label, true)}.
                            </p>
                          ) : (
                            <p className="muted upscale-note">Recommended when source quality is below print standards.</p>
                          )}
                        </div>
                        <div className="size-preview-rail">
                          <LayoutSchematic
                            widthIn={selectedOutputSize.widthIn}
                            heightIn={selectedOutputSize.heightIn}
                            sourceWidthIn={previewInfo?.source_width_in ?? selectedOutputSize.widthIn}
                            sourceHeightIn={previewInfo?.source_height_in ?? selectedOutputSize.heightIn}
                            addBleed={addBleed}
                            addCropMarks={addCropMarks}
                            scaleMode={scaleMode}
                          />
                        </div>
                      </div>
                    ) : null}
                  </div>
                </section>
              ) : configureStep === "marks" ? (
                <section className={`setting-card ${!thumbnailsGenerated ? "disabled" : ""}`}>
                  <p className="setting-eyebrow">Fixes</p>
                  <h3 className="setting-title-lg">Bleeds and Crop Marks</h3>
                  <p className="muted">Enable finishing guides for clean trim output.</p>

                  <label className="toggle-row">
                    <input
                      type="checkbox"
                      checked={addBleed}
                      onChange={() => setAddBleed(!addBleed)}
                      disabled={!thumbnailsGenerated}
                    />
                    <span>
                      <strong>Add 3mm bleed</strong>
                      <small>Extends artwork for edge-to-edge cutting.</small>
                    </span>
                  </label>

                  <p className="muted">Bleed mode: AI (default)</p>

                  <label className="toggle-row">
                    <input
                      type="checkbox"
                      checked={addCropMarks}
                      onChange={() => setAddCropMarks(!addCropMarks)}
                      disabled={!thumbnailsGenerated}
                    />
                    <span>
                      <strong>Add crop marks</strong>
                      <small>Draws trim guides around the finished page size.</small>
                    </span>
                  </label>
                </section>
              ) : configureStep === "color" ? (
                <section className={`setting-card ${!thumbnailsGenerated ? "disabled" : ""}`}>
                  <p className="setting-eyebrow">Output</p>
                  <h3 className="setting-title-lg">Color Profile</h3>
                  <p className="muted">Choose where this file will be printed.</p>
                  <div className="segment-wrap" role="radiogroup" aria-label="Output mode">
                    <button
                      type="button"
                      className={`segment-btn ${outputMode === "CMYK" ? "active" : ""}`}
                      onClick={() => setOutputMode("CMYK")}
                      disabled={!thumbnailsGenerated}
                    >
                      CMYK
                      <span>Digital/offset print</span>
                    </button>
                    <button
                      type="button"
                      className={`segment-btn ${outputMode === "RGB" ? "active" : ""}`}
                      onClick={() => setOutputMode("RGB")}
                      disabled={!thumbnailsGenerated}
                    >
                      RGB
                      <span>Bright screen-first output</span>
                    </button>
                  </div>
                  <p className="muted learn-more-row">
                    Not sure whether to choose RGB or CMYK?
                    <button type="button" className="learn-more-link" onClick={() => setColorGuideOpen(true)}>
                      Learn more
                    </button>
                  </p>
                </section>
              ) : null}
            </div>

            {error ? <p className="error">{error}</p> : null}
            {thumbnailsGenerated && selectedQuality.status === "below" ? (
              <p className="error strong">
                Print quality is below optimal for this size. Choose a smaller output size or enable upscaling.
              </p>
            ) : null}

            <div className="actions">
              {configureStep === "preview" ? (
                <button
                  type="button"
                  onClick={() => setConfigureStep("outputSize")}
                  disabled={!canAdvancePreview || previewLoading}
                >
                  Next: Output Size & Resolution
                </button>
              ) : null}
              {configureStep === "outputSize" ? (
                <button
                  type="button"
                  onClick={() => setConfigureStep("marks")}
                  disabled={!thumbnailsGenerated || previewLoading}
                >
                  Next: Bleeds & Crop Marks
                </button>
              ) : null}
              {configureStep === "marks" ? (
                <button
                  type="button"
                  onClick={() => setConfigureStep("color")}
                  disabled={!thumbnailsGenerated || previewLoading}
                >
                  Next: Color Profile
                </button>
              ) : null}
              {configureStep === "outputSize" ? (
                <button type="button" className="secondary" onClick={() => setConfigureStep("preview")}>
                  Back to Preview
                </button>
              ) : null}
              {configureStep === "marks" ? (
                <button type="button" className="secondary" onClick={() => setConfigureStep("outputSize")}>
                  Back to Output Size
                </button>
              ) : null}
              {configureStep === "color" ? (
                <button type="button" className="secondary" onClick={() => setConfigureStep("marks")}>
                  Back to Bleeds & Crop Marks
                </button>
              ) : null}
              <button
                type="submit"
                disabled={
                  submitting ||
                  !file ||
                  !thumbnailsGenerated ||
                  previewLoading ||
                  (isPdfFile && visibleThumbs.length === 0) ||
                  configureStep !== "color"
                }
              >
                {submitting ? "Starting..." : "Generate Print-Ready PDF"}
              </button>
              <button type="button" className="secondary" onClick={resetFlow}>
                Reset
              </button>
            </div>
          </form>
        </section>
      ) : null}

      {showProcessCard ? (
        <section className={`panel stage-card ${step === "processing" || step === "done" ? "active-step" : ""}`}>
          <h2 className="stage-title">3. Process</h2>
          {activeJob ? (
            <div className="status-card">
                {activeSummary ? (
                  <div className="job-meta-grid">
                    <p>
                      <strong>Final Page Count:</strong> {activeSummary.pageCount}
                    </p>
                    <p>
                      <strong>Page Size:</strong> {activeSummary.pageSize}
                    </p>
                    <p>
                      <strong>Resolution:</strong> {activeSummary.resolution}
                    </p>
                    {activeSummary.upscaleImages ? (
                      <p>
                        <strong>Upscaled Resolution:</strong> {activeSummary.estimatedUpscaledResolution}
                      </p>
                    ) : null}
                    <p>
                      <strong>Input Color:</strong> {activeSummary.inputColor}
                    </p>
                    <p>
                      <strong>Output Color:</strong> {activeSummary.outputColor}
                    </p>
                    <p>
                      <strong>Bleed:</strong> {activeSummary.addBleed ? "On" : "Off"}
                    </p>
                    <p>
                      <strong>Bleed Mode:</strong> {activeSummary.bleedMode === "ai" ? "AI (Local Beta)" : "Standard"}
                    </p>
                    <p>
                      <strong>Crop Marks:</strong> {activeSummary.addCropMarks ? "On" : "Off"}
                    </p>
                    <p>
                      <strong>Upscale:</strong> {activeSummary.upscaleImages ? "On" : "Off"}
                    </p>
                    <p>
                      <strong>Target DPI:</strong> {activeSummary.targetDpi}
                    </p>
                    <p>
                      <strong>Output Size:</strong> {activeSummary.outputSizeLabel}
                    </p>
                    <p>
                      <strong>Scale Mode:</strong> {activeSummary.scaleMode === "fill" ? "Fill (crop to page)" : "Fit (no crop)"}
                    </p>
                    <p className={`quality-inline ${activeSummary.printQualityStatus}`}>
                      <strong>Print Quality:</strong> {activeSummary.printQualityStatus === "optimal" ? "Optimal" : "Below Optimal"} (
                      {activeSummary.printQualityLabel})
                    </p>
                  </div>
                ) : null}

                <p>
                  <strong>{activeJob.filename}</strong>
                </p>
                <p>Status: {activeJob.status}</p>
                <div className="job-progress-wrap" aria-label="job progress">
                  <div className="progress-track">
                    <div
                      className={`progress-bar ${activeJob.status === "failed" ? "failed" : ""}`}
                      style={{ width: `${activeProgress.progressPercent}%` }}
                    />
                  </div>
                  <p className="progress-label">{activeProgress.primaryLabel}</p>
                  {activeProgress.secondaryLabel ? (
                    <p className="muted">{activeProgress.secondaryLabel}</p>
                  ) : null}
                </div>
                <p>{activeJob.message}</p>
              </div>
          ) : (
            <p className="muted">No job running yet.</p>
          )}
        </section>
      ) : null}

      {showDownloadCard && activeJob ? (
        <section className={`panel stage-card ${step === "done" ? "active-step" : ""}`}>
          <h2 className="stage-title">4. Download</h2>
          <div className="download-block">
            <div className="download-actions">
              <button type="button" className="download" onClick={() => void handleDownload(activeJob.id)}>
                Download PDF
              </button>
              <button
                type="button"
                className="secondary"
                onClick={() => void openFlipbook(activeJob.id)}
                disabled={flipbookLoading}
              >
                {flipbookLoading ? "Loading Flipbook..." : "Open Flipbook Preview"}
              </button>
            </div>
            {downloadedJobs[activeJob.id] ? (
              <div className="success-note compact">
                <span className="check-icon" aria-hidden="true">
                  <svg viewBox="0 0 24 24">
                    <path d="M9.2 16.2 4.8 11.8l-1.6 1.6 6 6L21 7.6 19.4 6z" />
                  </svg>
                </span>
                <span>Download complete</span>
              </div>
            ) : null}
          </div>
        </section>
      ) : null}

      {step === "done" ? (
        <section className="panel compact">
          <div className="section-head">
            <h2>Recent Jobs</h2>
            <button
              type="button"
              className="secondary toggle"
              onClick={() => setRecentJobsExpanded((v) => !v)}
            >
              {recentJobsExpanded ? "Collapse" : "Expand"}
            </button>
          </div>
          {recentJobsExpanded ? (
            jobs.length === 0 ? (
              <p className="muted">Your run history will appear here.</p>
            ) : (
              <ul className="job-list">
                {jobs.map((job) => (
                  <li key={job.id}>
                    <span>{job.filename}</span>
                    <span className={`chip ${job.status}`}>{job.status}</span>
                  </li>
                ))}
              </ul>
            )
          ) : (
            <p className="muted">Hidden by default to keep focus on active work.</p>
          )}
        </section>
      ) : null}

      <footer className="app-footer">
        <p>Print Rescue Beta v0.1</p>
        <p>{footerDateLabel}</p>
        <p>Copyright 2026 Tinkr Creative, LLC</p>
      </footer>

      {flipbookOpen ? (
        <div className="flipbook-overlay" role="dialog" aria-modal="true" aria-label="Flipbook preview">
          <div className="flipbook-modal">
            <div className="flipbook-head">
              <h3>Flipbook Preview</h3>
              <button type="button" className="secondary" onClick={() => setFlipbookOpen(false)}>
                Close
              </button>
            </div>
            {flipbookLoading ? (
              <p className="muted">Loading pages...</p>
            ) : flipbookPages.length === 0 ? (
              <p className="muted">No pages available.</p>
            ) : (
              <>
                <div className="flipbook-stage">
                  <img
                    src={flipbookPages[flipbookIndex].src}
                    alt={`Flipbook page ${flipbookPages[flipbookIndex].page}`}
                  />
                </div>
                <div className="flipbook-controls">
                  <button
                    type="button"
                    className="secondary"
                    onClick={() => setFlipbookIndex((v) => Math.max(0, v - 1))}
                    disabled={flipbookIndex === 0}
                  >
                    Prev
                  </button>
                  <span>
                    Page {flipbookPages[flipbookIndex].page} / {flipbookPages.length}
                  </span>
                  <button
                    type="button"
                    className="secondary"
                    onClick={() => setFlipbookIndex((v) => Math.min(flipbookPages.length - 1, v + 1))}
                    disabled={flipbookIndex === flipbookPages.length - 1}
                  >
                    Next
                  </button>
                </div>
              </>
            )}
          </div>
        </div>
      ) : null}

      {colorGuideOpen ? (
        <div className="flipbook-overlay" role="dialog" aria-modal="true" aria-label="RGB vs CMYK guide">
          <div className="flipbook-modal color-guide-modal">
            <div className="flipbook-head">
              <h3>RGB vs CMYK: Which should I choose?</h3>
              <button type="button" className="secondary" onClick={() => setColorGuideOpen(false)}>
                Close
              </button>
            </div>
            <div className="color-guide-copy">
              <p>
                <strong>Choose RGB if you want the brightest, most vibrant result</strong> and your printer can process
                RGB files in their print software.
              </p>
              <p>
                This is often best for modern digital printers with extra inks (for example 6 or 8 inks), especially on
                glossy or photo papers.
              </p>
              <p>
                <strong>Choose CMYK if your print shop asks for CMYK files.</strong> CMYK is the safer option for
                traditional CMYK-only printing workflows.
              </p>
              <p>
                In simple terms:
              </p>
              <p>RGB: Bigger color range, usually more pop and brightness.</p>
              <p>CMYK: More limited color range, but reliable when CMYK is required.</p>
              <p className="muted">
                If you are unsure, ask your printer: “Do you prefer RGB files and convert in RIP, or should I send CMYK
                PDFs?”
              </p>
            </div>
          </div>
        </div>
      ) : null}
    </main>
  );
}

function LayoutSchematic({
  widthIn,
  heightIn,
  sourceWidthIn,
  sourceHeightIn,
  addBleed,
  addCropMarks,
  scaleMode,
}: {
  widthIn: number;
  heightIn: number;
  sourceWidthIn: number;
  sourceHeightIn: number;
  addBleed: boolean;
  addCropMarks: boolean;
  scaleMode: ScaleMode;
}) {
  const bleedIn = addBleed ? 0.118 : 0;
  const cropMarginIn = addCropMarks ? 0.333 : 0;
  const mediaW = widthIn + bleedIn * 2 + cropMarginIn * 2;
  const mediaH = heightIn + bleedIn * 2 + cropMarginIn * 2;

  const vw = 340;
  const vh = 170;
  const scale = Math.min((vw - 30) / Math.max(mediaW, 0.1), (vh - 30) / Math.max(mediaH, 0.1));
  const mediaWidth = mediaW * scale;
  const mediaHeight = mediaH * scale;
  const mediaX = (vw - mediaWidth) / 2;
  const mediaY = (vh - mediaHeight) / 2;

  const bleedX = mediaX + cropMarginIn * scale;
  const bleedY = mediaY + cropMarginIn * scale;
  const bleedW = (widthIn + bleedIn * 2) * scale;
  const bleedH = (heightIn + bleedIn * 2) * scale;

  const trimX = bleedX + bleedIn * scale;
  const trimY = bleedY + bleedIn * scale;
  const trimW = widthIn * scale;
  const trimH = heightIn * scale;

  const srcRatio = sourceWidthIn / Math.max(sourceHeightIn, 0.001);
  const trimRatio = widthIn / Math.max(heightIn, 0.001);
  let imageW = trimW;
  let imageH = trimH;
  let imageX = trimX;
  let imageY = trimY;
  if (scaleMode === "fill") {
    if (srcRatio > trimRatio) {
      imageH = trimH;
      imageW = imageH * srcRatio;
      imageX = trimX - (imageW - trimW) / 2;
    } else {
      imageW = trimW;
      imageH = imageW / srcRatio;
      imageY = trimY - (imageH - trimH) / 2;
    }
  } else {
    if (srcRatio > trimRatio) {
      imageW = trimW;
      imageH = imageW / srcRatio;
      imageY = trimY + (trimH - imageH) / 2;
    } else {
      imageH = trimH;
      imageW = imageH * srcRatio;
      imageX = trimX + (trimW - imageW) / 2;
    }
  }

  return (
    <svg viewBox={`0 0 ${vw} ${vh}`} className="layout-svg" aria-label="Output layout preview">
      <rect x={mediaX} y={mediaY} width={mediaWidth} height={mediaHeight} className="lay-media" />
      <rect x={bleedX} y={bleedY} width={bleedW} height={bleedH} className="lay-bleed" />
      <rect x={trimX} y={trimY} width={trimW} height={trimH} className="lay-trim" />
      <rect x={imageX} y={imageY} width={imageW} height={imageH} className="lay-image" />

      {addCropMarks ? (
        <>
          <line x1={trimX - 10} y1={trimY} x2={trimX - 2} y2={trimY} className="lay-crop" />
          <line x1={trimX} y1={trimY - 10} x2={trimX} y2={trimY - 2} className="lay-crop" />
          <line x1={trimX + trimW + 2} y1={trimY} x2={trimX + trimW + 10} y2={trimY} className="lay-crop" />
          <line x1={trimX + trimW} y1={trimY - 10} x2={trimX + trimW} y2={trimY - 2} className="lay-crop" />
          <line x1={trimX - 10} y1={trimY + trimH} x2={trimX - 2} y2={trimY + trimH} className="lay-crop" />
          <line x1={trimX} y1={trimY + trimH + 2} x2={trimX} y2={trimY + trimH + 10} className="lay-crop" />
          <line x1={trimX + trimW + 2} y1={trimY + trimH} x2={trimX + trimW + 10} y2={trimY + trimH} className="lay-crop" />
          <line x1={trimX + trimW} y1={trimY + trimH + 2} x2={trimX + trimW} y2={trimY + trimH + 10} className="lay-crop" />
        </>
      ) : null}
    </svg>
  );
}

function buildOutputSizeOptions(
  info: PreviewInfo | null,
  isPdfFile: boolean,
  upscaleImages: boolean,
  targetDpi: number
): OutputSizeOption[] {
  if (!info) return [];
  if (isPdfFile) {
    const widthIn = info.source_width_in ?? 8.5;
    const heightIn = info.source_height_in ?? 11;
    const baseDpi = 300;
    return [
      {
        id: "source",
        label: `Source size (${widthIn.toFixed(2)} x ${heightIn.toFixed(2)} in)`,
        detail: "Keeps original page dimensions.",
        widthIn,
        heightIn,
        recommended: true,
        baseDpi,
        upscaleDpi: upscaleImages ? Math.max(baseDpi, targetDpi) : baseDpi,
        qualityLabel: "Excellent",
        qualityStatus: "optimal",
      },
    ];
  }

  const widthPx = info.width_px ?? 0;
  const heightPx = info.height_px ?? 0;
  if (widthPx <= 0 || heightPx <= 0) {
    return [
      {
        id: "source",
        label: "Source size",
        detail: "Using original size.",
        widthIn: 8.5,
        heightIn: 11,
        recommended: true,
        baseDpi: 72,
        upscaleDpi: upscaleImages ? targetDpi : 72,
        qualityLabel: "Low",
        qualityStatus: "below",
        warning: "Source metadata is limited. Verify output before printing.",
      },
    ];
  }

  const baseDpi = Math.max(72, Math.round(info.source_dpi ?? 72));
  const nativeWidthIn = widthPx / Math.max(baseDpi, 1);
  const nativeHeightIn = heightPx / Math.max(baseDpi, 1);
  const aspect = widthPx / heightPx;

  const sourceQuality = classifyDpi(baseDpi);
  const options: OutputSizeOption[] = [
    {
      id: "source",
      label: `Best quality auto (${nativeWidthIn.toFixed(2)} x ${nativeHeightIn.toFixed(2)} in)`,
      detail: `Matches source dimensions for strongest detail.`,
      widthIn: clampRound(nativeWidthIn, 0.1, 60),
      heightIn: clampRound(nativeHeightIn, 0.1, 60),
      recommended: true,
      baseDpi,
      upscaleDpi: upscaleImages ? Math.max(baseDpi, targetDpi) : baseDpi,
      qualityLabel: sourceQuality.label,
      qualityStatus: sourceQuality.status,
      warning: sourceQuality.warning,
    },
  ];

  const presets = [
    { name: "4 x 6 in", w: 4, h: 6 },
    { name: "5 x 7 in", w: 5, h: 7 },
    { name: "8 x 10 in", w: 8, h: 10 },
    { name: "Letter", w: 8.5, h: 11 },
    { name: "A4", w: 8.27, h: 11.69 },
    { name: "11 x 17 in", w: 11, h: 17 },
  ];

  for (const preset of presets) {
    const orient = chooseOrientation(preset.w, preset.h, aspect);
    const reqDpi = Math.min(widthPx / orient.w, heightPx / orient.h);
    const upscaleDpi = upscaleImages ? Math.max(reqDpi, targetDpi) : reqDpi;
    const quality = classifyDpi(reqDpi);
    const recommended = upscaleImages ? upscaleDpi >= 200 : reqDpi >= 200;
    options.push({
      id: `preset_${preset.name.replace(/\s+/g, "_")}_${orient.w}x${orient.h}`,
      label: `${preset.name} (${orient.w.toFixed(2)} x ${orient.h.toFixed(2)} in)${recommended ? " • Recommended" : ""}`,
      detail: `Base ~${Math.round(reqDpi)} DPI. Upscale ~${Math.round(upscaleDpi)} DPI.`,
      widthIn: orient.w,
      heightIn: orient.h,
      recommended,
      baseDpi: reqDpi,
      upscaleDpi,
      qualityLabel: quality.label,
      qualityStatus: quality.status,
      warning: quality.warning,
    });
  }

  const dedup = new Map<string, OutputSizeOption>();
  for (const option of options) {
    const key = `${option.widthIn.toFixed(2)}x${option.heightIn.toFixed(2)}`;
    if (!dedup.has(key)) dedup.set(key, option);
  }
  return Array.from(dedup.values());
}

function chooseOrientation(widthIn: number, heightIn: number, aspect: number): { w: number; h: number } {
  const portrait = { w: Math.min(widthIn, heightIn), h: Math.max(widthIn, heightIn) };
  const landscape = { w: portrait.h, h: portrait.w };
  const portraitDelta = Math.abs(portrait.w / portrait.h - aspect);
  const landscapeDelta = Math.abs(landscape.w / landscape.h - aspect);
  return landscapeDelta < portraitDelta ? landscape : portrait;
}

function clampRound(value: number, min: number, max: number): number {
  return Math.round(Math.max(min, Math.min(max, value)) * 100) / 100;
}

function classifyDpi(dpi: number): { label: string; status: "optimal" | "below"; warning?: string } {
  if (dpi >= 300) return { label: "Excellent", status: "optimal" };
  if (dpi >= 220) return { label: "Good", status: "optimal" };
  if (dpi >= 170) {
    return { label: "Fair", status: "below", warning: "May be soft for close viewing. Test print recommended." };
  }
  return { label: "Low", status: "below", warning: "Not optimal for print quality at this size." };
}

function estimateUpscaledResolution(resolutionLabel: string | undefined, upscaleEnabled: boolean): string {
  if (!upscaleEnabled) return "Not enabled";
  if (!resolutionLabel) return "Estimated unknown";

  const rangeMatch = resolutionLabel.match(/(\d+)\s*-\s*(\d+)/);
  if (rangeMatch) {
    const min = Number(rangeMatch[1]) * 2;
    const max = Number(rangeMatch[2]) * 2;
    return `~${min}-${max} DPI`;
  }

  const singleMatch = resolutionLabel.match(/(\d+)/);
  if (singleMatch) {
    const value = Number(singleMatch[1]) * 2;
    return `~${value} DPI`;
  }

  return "Estimated unknown";
}

type JobProgressEstimate = {
  progressPercent: number;
  primaryLabel: string;
  secondaryLabel: string;
};

function estimateJobProgress(
  job: JobRecord | null,
  summary: JobSummary | null,
  nowMs: number,
  etaFactor: number
): JobProgressEstimate {
  if (!job) {
    return {
      progressPercent: 0,
      primaryLabel: "No active job",
      secondaryLabel: "",
    };
  }

  if (job.status === "done") {
    return {
      progressPercent: 100,
      primaryLabel: "Processing complete",
      secondaryLabel: "Ready to download",
    };
  }

  if (job.status === "failed") {
    return {
      progressPercent: 100,
      primaryLabel: "Processing failed",
      secondaryLabel: "Please adjust settings and try again",
    };
  }

  const createdMs = Date.parse(job.created_at);
  const safeCreatedMs = Number.isFinite(createdMs) ? createdMs : nowMs;
  const elapsedSec = Math.max(0, Math.floor((nowMs - safeCreatedMs) / 1000));
  const estimatedTotalSec = estimateDurationSeconds(summary, etaFactor);
  const adaptiveTotalSec = Math.max(estimatedTotalSec, Math.ceil(elapsedSec / 0.82));
  const remainingSec = Math.max(0, adaptiveTotalSec - elapsedSec);

  if (job.status === "queued") {
    const queuedPct = clamp(8 + (elapsedSec / Math.max(adaptiveTotalSec, 1)) * 20, 8, 30);
    return {
      progressPercent: queuedPct,
      primaryLabel: "Queued for processing",
      secondaryLabel: `Starting soon • ${formatDuration(remainingSec)} remaining`,
    };
  }

  const processingPct = clamp(20 + (elapsedSec / Math.max(adaptiveTotalSec, 1)) * 76, 20, 98);
  return {
    progressPercent: processingPct,
    primaryLabel: "Processing...",
    secondaryLabel:
      remainingSec > 0
        ? `About ${formatDuration(remainingSec)} remaining • ${formatDuration(elapsedSec)} elapsed`
        : `Finalizing output • ${formatDuration(elapsedSec)} elapsed`,
  };
}

function estimateDurationSecondsBase(summary: JobSummary | null): number {
  if (!summary) return 45;

  let estimate = 16;
  estimate += Math.max(1, summary.pageCount) * 3.4;
  if (summary.addBleed) estimate += 8;
  if (summary.bleedMode === "ai" && summary.addBleed) estimate += 22;
  if (summary.addCropMarks) estimate += 3;
  if (summary.upscaleImages) {
    estimate += Math.max(1, summary.pageCount) * 9;
    if (summary.targetDpi >= 300) estimate += 8;
    if (summary.targetDpi >= 450) estimate += 16;
    if (summary.targetDpi >= 600) estimate += 18;
  }
  return estimate;
}

function estimateDurationSeconds(summary: JobSummary | null, etaFactor: number): number {
  return Math.round(estimateDurationSecondsBase(summary) * clamp(etaFactor, 0.9, 4));
}

function formatDuration(totalSeconds: number): string {
  const seconds = Math.max(0, Math.floor(totalSeconds));
  const minutes = Math.floor(seconds / 60);
  const remaining = seconds % 60;
  if (minutes <= 0) return `${remaining}s`;
  return `${minutes}m ${remaining}s`;
}

function clamp(value: number, min: number, max: number): number {
  return Math.max(min, Math.min(max, value));
}

export default App;
