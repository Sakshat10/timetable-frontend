"use client";

/**
 * PDF and image reading, entirely in the browser: the file is never uploaded. All engines are self-hosted under
 * /ocr/ (scripts/copy-ocr-assets.mjs) and loaded only when a PDF or image is chosen.
 *
 *  - PDF with a text layer: pdf.js reads the positioned text (exact, no OCR).
 *  - Scanned PDF pages (no text) and images: rendered to a canvas and read by tesseract.js (OCR). Every word keeps
 *    its confidence; layout.ts rebuilds rows and columns from the word positions.
 */
import { wordsToTable, wordsToTableWithBounds, type ColumnBounds, type Word } from "./layout";
import type { Cell, SourceTable } from "./extract";

export const MAX_PDF_PAGES = 10;
const OCR_TARGET_WIDTH = 2400;

export interface ReadProgress {
  stage: "reading" | "ocr-loading" | "ocr" | "matching";
  /** 0..1 */
  progress: number;
  detail?: string;
}
type OnProgress = (p: ReadProgress) => void;

// ------------------------------------------------------------------ OCR

type TesseractWorker = Awaited<ReturnType<typeof import("tesseract.js")["createWorker"]>>;

async function createOcrWorker(onProgress: OnProgress, page: () => { index: number; count: number }): Promise<TesseractWorker> {
  const { createWorker, OEM, PSM } = await import("tesseract.js");
  onProgress({ stage: "ocr-loading", progress: 0, detail: "Loading the text recogniser" });
  const worker = await createWorker("eng", OEM.LSTM_ONLY, {
    workerPath: "/ocr/tesseract/worker.min.js",
    corePath: "/ocr/tesseract/core",
    langPath: "/ocr/tesseract/lang",
    gzip: true,
    workerBlobURL: false,
    cacheMethod: "none",
    logger: (m) => {
      if (m.status === "recognizing text") {
        const { index, count } = page();
        onProgress({ stage: "ocr", progress: (index + m.progress) / count, detail: count > 1 ? `Reading page ${index + 1} of ${count}` : "Reading the text" });
      }
    },
    errorHandler: () => undefined,
  });
  // Sparse text: finds every word of a table, wherever it is; rows and columns are rebuilt from positions.
  await worker.setParameters({ tessedit_pageseg_mode: PSM.SPARSE_TEXT, preserve_interword_spaces: "1", user_defined_dpi: "300" });
  return worker;
}

async function ocrWords(worker: TesseractWorker, canvas: HTMLCanvasElement): Promise<Word[]> {
  const { data } = await worker.recognize(canvas, {}, { blocks: true, text: false });
  const words: Word[] = [];
  for (const block of data.blocks ?? []) {
    for (const paragraph of block.paragraphs) {
      for (const line of paragraph.lines) {
        for (const word of line.words) {
          const text = word.text.trim();
          if (text === "" || /^[|_\-—–=]+$/.test(text)) continue; // table rules read as characters
          words.push({ text, confidence: Math.round(word.confidence), x0: word.bbox.x0, y0: word.bbox.y0, x1: word.bbox.x1, y1: word.bbox.y1 });
        }
      }
    }
  }
  return words;
}

/** Scales an image so that its text is large enough for OCR (and not needlessly large), on a white background, in grey. */
function prepareCanvas(source: CanvasImageSource, width: number, height: number): HTMLCanvasElement {
  // A whole-number factor keeps strokes sharp (fractional scaling blurs thin digits such as "11"); measured: 3× gives the best confidence.
  const scale = Math.min(3, Math.max(1, Math.ceil(OCR_TARGET_WIDTH / width)));
  const canvas = document.createElement("canvas");
  canvas.width = Math.round(width * scale);
  canvas.height = Math.round(height * scale);
  const context = canvas.getContext("2d", { willReadFrequently: true })!;
  context.fillStyle = "#fff";
  context.fillRect(0, 0, canvas.width, canvas.height);
  context.imageSmoothingQuality = "high";
  context.filter = "grayscale(1) contrast(1.2)";
  context.drawImage(source, 0, 0, canvas.width, canvas.height);
  return canvas;
}

export async function readImage(file: Blob, onProgress: OnProgress): Promise<SourceTable> {
  onProgress({ stage: "reading", progress: 0.1, detail: "Opening the image" });
  const bitmap = await createImageBitmap(file).catch(() => {
    throw new Error("The image could not be opened. It may be damaged: save it again as JPG or PNG.");
  });
  const canvas = prepareCanvas(bitmap, bitmap.width, bitmap.height);
  bitmap.close();
  const worker = await createOcrWorker(onProgress, () => ({ index: 0, count: 1 }));
  try {
    const words = await ocrWords(worker, canvas);
    return { kind: "ocr", rows: wordsToTable(words), label: "Image read by OCR" };
  } finally {
    await worker.terminate();
  }
}

// ------------------------------------------------------------------ PDF

export async function readPdf(data: ArrayBuffer, onProgress: OnProgress): Promise<SourceTable> {
  onProgress({ stage: "reading", progress: 0.05, detail: "Opening the PDF" });
  const pdfjs = await import("pdfjs-dist");
  pdfjs.GlobalWorkerOptions.workerSrc = "/ocr/pdfjs/pdf.worker.min.mjs";
  const task = pdfjs.getDocument({ data: new Uint8Array(data), wasmUrl: "/ocr/pdfjs/wasm/", disableFontFace: true, useSystemFonts: false, stopAtErrors: false });
  const pdf = await task.promise.catch(async (error: unknown) => {
      await task.destroy();
      const name = (error as { name?: string })?.name;
      throw new Error(name === "PasswordException" ? "The PDF is password-protected. Remove the password and try again." : "The PDF could not be opened. It may be damaged.");
    });
  try {
    if (pdf.numPages > MAX_PDF_PAGES) throw new Error(`The PDF has ${pdf.numPages} pages. At most ${MAX_PDF_PAGES} pages can be imported at once: split it, or use a spreadsheet.`);
    const rows: Cell[][] = [];
    let ocrPages = 0;
    let worker: TesseractWorker | null = null;
    let pageIndex = 0;
    let bounds: ColumnBounds[] | null = null;
    const addPage = (words: Word[]) => {
      const page = wordsToTableWithBounds(words, bounds);
      bounds = page.bounds;
      rows.push(...page.rows);
    };
    try {
      for (let n = 1; n <= pdf.numPages; n++) {
        pageIndex = n - 1;
        onProgress({ stage: "reading", progress: pageIndex / pdf.numPages, detail: `Reading page ${n} of ${pdf.numPages}` });
        const page = await pdf.getPage(n);
        const viewport = page.getViewport({ scale: 1 });
        const content = await page.getTextContent();
        const words: Word[] = [];
        for (const item of content.items) {
          if (!("str" in item) || item.str.trim() === "") continue;
          const [, , , , x, y] = item.transform as number[];
          const height = Math.abs(item.height) || Math.abs((item.transform as number[])[3]!) || 10;
          const top = viewport.height - y! - height;
          // One text item can hold several cells' text ("Teacher name Employee code …" when cells touch): split it into
          // words, placing each by its character offset within the item.
          const perChar = item.str.length > 0 ? item.width / item.str.length : 0;
          for (const match of item.str.matchAll(/\S+/g)) {
            const start = x! + match.index * perChar;
            words.push({ text: match[0], confidence: null, x0: start, y0: top, x1: start + match[0].length * perChar, y1: top + height });
          }
        }
        const characters = words.reduce((sum, w) => sum + w.text.trim().length, 0);
        if (characters >= 20) {
          addPage(words);
        } else {
          // No usable text layer: a scanned page. Render it and read it by OCR.
          ocrPages++;
          worker ??= await createOcrWorker(onProgress, () => ({ index: pageIndex, count: pdf.numPages }));
          const scale = Math.min(4, OCR_TARGET_WIDTH / viewport.width);
          const scaled = page.getViewport({ scale });
          const canvas = document.createElement("canvas");
          canvas.width = Math.round(scaled.width);
          canvas.height = Math.round(scaled.height);
          await page.render({ canvas, viewport: scaled, background: "#ffffff" }).promise;
          const prepared = prepareCanvas(canvas, canvas.width, canvas.height);
          addPage(await ocrWords(worker, prepared));
        }
        page.cleanup();
      }
    } finally {
      if (worker) await worker.terminate();
    }
    const pages = `${pdf.numPages} page${pdf.numPages === 1 ? "" : "s"}`;
    return ocrPages > 0
      ? { kind: "ocr", rows, label: ocrPages === pdf.numPages ? `Scanned PDF read by OCR (${pages})` : `PDF (${pages}, ${ocrPages} scanned and read by OCR)` }
      : { kind: "pdf-text", rows, label: `PDF text (${pages})` };
  } finally {
    await task.destroy();
  }
}
