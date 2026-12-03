"use client";

import { extractRecords, type Extraction } from "./extract";
import { readImage, readPdf, type ReadProgress } from "./documents";
import { detectKind, readSpreadsheet, type FileKind } from "./spreadsheet";

export class ImportFileError extends Error {}

/** Reads a chosen file in the browser (it is never uploaded) and extracts the raw teacher records. */
export async function readTeacherFile(file: File, onProgress: (p: ReadProgress) => void): Promise<{ kind: FileKind; extraction: Extraction }> {
  const head = new Uint8Array(await file.slice(0, 16).arrayBuffer());
  const detected = detectKind(file.name, file.size, head);
  if ("error" in detected) throw new ImportFileError(detected.error);
  const { kind } = detected;
  onProgress({ stage: "reading", progress: 0, detail: "Reading the file" });
  try {
    let table;
    if (kind === "xlsx" || kind === "xls" || kind === "csv") {
      table = readSpreadsheet(await file.arrayBuffer(), kind);
    } else if (kind === "pdf") {
      table = await readPdf(await file.arrayBuffer(), onProgress);
    } else {
      table = await readImage(file, onProgress);
    }
    onProgress({ stage: "matching", progress: 1, detail: "Matching subjects and grades" });
    return { kind, extraction: extractRecords(table) };
  } catch (error) {
    if (error instanceof ImportFileError) throw error;
    if (error instanceof Error && /password|damaged|pages|could not be opened/i.test(error.message)) throw new ImportFileError(error.message);
    throw new ImportFileError("The file could not be read. Check that it opens on your computer, then try again or use the template.");
  }
}
