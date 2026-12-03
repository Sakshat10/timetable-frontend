/**
 * File type detection and spreadsheet reading. Spreadsheets (XLSX, XLS, CSV) are read directly with SheetJS, never
 * through OCR. Only cell VALUES are read (formatted text); formulas and macros are never evaluated or run.
 */
import * as XLSX from "xlsx";
import { findHeader, type Cell, type SourceTable } from "./extract";

export type FileKind = "xlsx" | "xls" | "csv" | "pdf" | "png" | "jpeg";

export const MAX_FILE_BYTES = 10 * 1024 * 1024;
export const ACCEPT = ".xlsx,.xls,.csv,.pdf,.png,.jpg,.jpeg";
export const FORMAT_LABEL: Record<FileKind, string> = { xlsx: "Excel workbook", xls: "Excel 97–2003 workbook", csv: "CSV file", pdf: "PDF", png: "PNG image", jpeg: "JPEG image" };

const EXTENSIONS: Record<string, FileKind> = { xlsx: "xlsx", xls: "xls", csv: "csv", pdf: "pdf", png: "png", jpg: "jpeg", jpeg: "jpeg" };

const startsWith = (bytes: Uint8Array, signature: number[]) => signature.every((b, i) => bytes[i] === b);

/**
 * The kind of a file, from its extension AND its first bytes (the content must be what the name says: a renamed
 * executable or archive is refused). Returns an error message instead when the file cannot be accepted.
 */
export function detectKind(name: string, size: number, head: Uint8Array): { kind: FileKind } | { error: string } {
  if (size === 0) return { error: "The file is empty." };
  if (size > MAX_FILE_BYTES) return { error: `The file is ${(size / 1024 / 1024).toFixed(1)} MB. The largest file that can be imported is ${MAX_FILE_BYTES / 1024 / 1024} MB.` };
  const extension = name.toLowerCase().split(".").pop() ?? "";
  const kind = EXTENSIONS[extension];
  if (!kind) return { error: "This file type is not supported. Use an Excel workbook (.xlsx, .xls), a CSV file, a PDF, or a JPG or PNG image." };
  const zip = startsWith(head, [0x50, 0x4b, 0x03, 0x04]);
  const ole = startsWith(head, [0xd0, 0xcf, 0x11, 0xe0, 0xa1, 0xb1, 0x1a, 0xe1]);
  const ok: Record<FileKind, boolean> = {
    xlsx: zip,
    // Old Excel files are OLE documents; some systems save XLSX (zip) or HTML/text tables with an .xls name.
    xls: ole || zip || isText(head),
    csv: isText(head),
    pdf: startsWith(head, [0x25, 0x50, 0x44, 0x46, 0x2d]),
    png: startsWith(head, [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]),
    jpeg: startsWith(head, [0xff, 0xd8, 0xff]),
  };
  if (!ok[kind]) return { error: `The file is named .${extension} but its content is not a ${FORMAT_LABEL[kind]}. Export it again from the original program.` };
  return { kind };
}

function isText(head: Uint8Array): boolean {
  // No NUL bytes and mostly printable: CSV / text. (UTF-8 and UTF-16 BOMs are allowed.)
  if (startsWith(head, [0xff, 0xfe]) || startsWith(head, [0xfe, 0xff])) return true;
  let printable = 0;
  for (const b of head) {
    if (b === 0) return false;
    if (b >= 0x20 || b === 0x09 || b === 0x0a || b === 0x0d) printable++;
  }
  return head.length === 0 || printable / head.length > 0.95;
}

const MAX_ROWS = 2000;

/** Reads the first worksheet that looks like a teacher list (it has a recognisable header), else the first one. */
export function readSpreadsheet(data: ArrayBuffer, kind: FileKind = "xlsx"): SourceTable {
  const options = { dense: true, cellFormula: false, cellHTML: false, cellStyles: false, sheetRows: MAX_ROWS + 20 } as const;
  const workbook = kind === "csv" ? XLSX.read(decodeText(data), { ...options, type: "string", raw: true }) : XLSX.read(data, { ...options, type: "array" });
  return chooseSheet(workbook);
}

/** CSV text: UTF-8 (with or without BOM), else Windows-1252 (what Excel often saves), so accented names survive. */
function decodeText(data: ArrayBuffer): string {
  try {
    return new TextDecoder("utf-8", { fatal: true }).decode(data).replace(/^\uFEFF/, "");
  } catch {
    return new TextDecoder("windows-1252").decode(data);
  }
}

function chooseSheet(workbook: XLSX.WorkBook): SourceTable {
  const sheets = workbook.SheetNames.map((name) => ({ name, ...sheetRows(workbook.Sheets[name]!) }));
  const chosen = sheets.find((s) => findHeader(s.rows) !== null) ?? sheets[0];
  if (!chosen) return { kind: "spreadsheet", rows: [], label: "Empty workbook" };
  return { kind: "spreadsheet", rows: chosen.rows, firstLine: chosen.firstLine, label: workbook.SheetNames.length > 1 ? `Sheet “${chosen.name}”` : "" };
}

/** Rows with blank rows kept, so row numbers in messages and the report are the worksheet's own row numbers. */
function sheetRows(sheet: XLSX.WorkSheet): { rows: Cell[][]; firstLine: number } {
  const rows = XLSX.utils.sheet_to_json<unknown[]>(sheet, { header: 1, raw: false, defval: "", blankrows: true });
  const firstLine = sheet["!ref"] ? XLSX.utils.decode_range(sheet["!ref"]).s.r + 1 : 1;
  return { rows: rows.slice(0, MAX_ROWS + 20).map((row) => row.map((value) => ({ text: value === null || value === undefined ? "" : String(value), confidence: null }))), firstLine };
}
