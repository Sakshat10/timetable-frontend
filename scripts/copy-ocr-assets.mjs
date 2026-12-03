#!/usr/bin/env node
/**
 * Copies the document-reading assets used by the teacher import into public/ocr/ (git-ignored), so they are
 * served from this origin. Nothing is fetched from a CDN at runtime: the CSP allows connect-src 'self' only, and
 * uploaded rosters never leave the browser.
 *
 *  - tesseract.js worker + the LSTM-only WebAssembly cores (plain, SIMD, relaxed SIMD; the worker picks one)
 *  - the English model (4.0.0_best_int, gzipped)
 *  - the pdf.js worker and its image-decoder WebAssembly (JBIG2 / JPEG 2000 / colour profiles in scanned PDFs)
 *
 * Runs on `npm install` (postinstall) and before `next build`/`next dev` through npm scripts.
 */
import { copyFileSync, existsSync, mkdirSync, rmSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const root = join(dirname(fileURLToPath(import.meta.url)), "..");
const out = join(root, "public", "ocr");
const nm = (...parts) => join(root, "node_modules", ...parts);

const files = [
  [nm("tesseract.js", "dist", "worker.min.js"), "tesseract/worker.min.js"],
  [nm("tesseract.js-core", "tesseract-core-lstm.wasm.js"), "tesseract/core/tesseract-core-lstm.wasm.js"],
  [nm("tesseract.js-core", "tesseract-core-simd-lstm.wasm.js"), "tesseract/core/tesseract-core-simd-lstm.wasm.js"],
  [nm("tesseract.js-core", "tesseract-core-relaxedsimd-lstm.wasm.js"), "tesseract/core/tesseract-core-relaxedsimd-lstm.wasm.js"],
  [nm("@tesseract.js-data", "eng", "4.0.0_best_int", "eng.traineddata.gz"), "tesseract/lang/eng.traineddata.gz"],
  [nm("pdfjs-dist", "build", "pdf.worker.min.mjs"), "pdfjs/pdf.worker.min.mjs"],
  [nm("pdfjs-dist", "wasm", "jbig2.wasm"), "pdfjs/wasm/jbig2.wasm"],
  [nm("pdfjs-dist", "wasm", "jbig2_nowasm_fallback.js"), "pdfjs/wasm/jbig2_nowasm_fallback.js"],
  [nm("pdfjs-dist", "wasm", "openjpeg.wasm"), "pdfjs/wasm/openjpeg.wasm"],
  [nm("pdfjs-dist", "wasm", "openjpeg_nowasm_fallback.js"), "pdfjs/wasm/openjpeg_nowasm_fallback.js"],
  [nm("pdfjs-dist", "wasm", "qcms_bg.wasm"), "pdfjs/wasm/qcms_bg.wasm"],
];

const missing = files.filter(([from]) => !existsSync(from));
if (missing.length > 0) {
  // Dependencies not installed yet (e.g. a partial install): do not fail the install, but say what is missing.
  console.warn(`copy-ocr-assets: skipped, missing:\n${missing.map(([from]) => `  ${from}`).join("\n")}`);
  process.exit(0);
}

rmSync(out, { recursive: true, force: true });
for (const [from, to] of files) {
  const target = join(out, to);
  mkdirSync(dirname(target), { recursive: true });
  copyFileSync(from, target);
}
console.log(`copy-ocr-assets: ${files.length} files copied to public/ocr/`);
