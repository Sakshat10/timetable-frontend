/**
 * Table → raw teacher records (pure). Every source ends up as a table of cells: spreadsheets directly, text PDFs and
 * OCR through layout.ts. This module finds the header row, maps columns to fields and keeps each cell's OCR confidence.
 */

export type Field = "name" | "employeeCode" | "email" | "primarySubject" | "additionalSubjects" | "eligibilityMode" | "grades" | "streams" | "status";
export type SourceKind = "spreadsheet" | "pdf-text" | "ocr";

export interface Cell {
  text: string;
  /** OCR confidence 0..100; null when the text was read directly (spreadsheet, text PDF). */
  confidence: number | null;
}

export interface SourceTable {
  kind: SourceKind;
  rows: Cell[][];
  /** Human description of where the rows came from ("Sheet “Teachers”", "2 pages"). */
  label: string;
  /** The source row number of rows[0] (a worksheet whose used range starts below row 1). Default 1. */
  firstLine?: number;
}

export interface RawRecord {
  /** 1-based row number in the source table (spreadsheet row / reconstructed line), for messages and the report. */
  line: number;
  values: Partial<Record<Field, Cell>>;
}

export interface Extraction {
  kind: SourceKind;
  label: string;
  records: RawRecord[];
  columns: Partial<Record<Field, string>>;
  /** Required columns that were not found: the file cannot be imported until it has them. */
  missing: Field[];
  /** Header cells that were not recognised (shown so the admin knows they were ignored). */
  ignored: string[];
}

export const FIELD_LABEL: Record<Field, string> = {
  name: "Teacher name",
  employeeCode: "Employee code",
  email: "Email",
  primarySubject: "Primary subject",
  additionalSubjects: "Additional subjects",
  eligibilityMode: "Eligibility mode",
  grades: "Eligible grades",
  streams: "Eligible streams",
  status: "Status",
};

/** Accepted header spellings, normalised (lower case, letters and digits separated by single spaces). Exact matches win over partial ones. */
const HEADERS: Record<Field, string[]> = {
  name: ["teacher name", "name", "teacher", "full name", "staff name", "faculty name", "employee name", "teacher s name"],
  employeeCode: ["employee code", "emp code", "employee id", "emp id", "staff id", "staff code", "teacher code", "teacher id", "code", "emp no", "employee no", "employee number", "id"],
  email: ["email", "e mail", "email address", "email id", "mail"],
  primarySubject: ["primary subject", "main subject", "subject", "subject 1", "primary"],
  additionalSubjects: ["additional subjects", "additional subject", "other subjects", "additional eligible subjects", "secondary subjects", "secondary subject", "eligible subjects", "more subjects"],
  eligibilityMode: ["eligibility mode", "eligibility", "grade scope", "mode", "grade eligibility", "scope"],
  grades: ["eligible grades streams", "eligible grades and streams", "grades streams", "grades and streams", "eligible grades", "grades", "classes", "eligible classes", "grade", "class", "grades taught", "classes taught"],
  streams: ["eligible streams", "streams", "stream"],
  status: ["status", "active", "state", "teacher status"],
};

/** Partial cues for headers that are not an exact spelling (e.g. "Eligible grades (comma separated)"). Checked in this order. */
const CUES: [Field, RegExp][] = [
  ["additionalSubjects", /\b(additional|other|secondary|more)\b.*\bsubjects?\b/],
  ["primarySubject", /\b(primary|main)\b.*\bsubject\b|^subjects?\b/],
  ["employeeCode", /\b(employee|emp|staff)\b.*\b(code|id|no|number)\b/],
  ["eligibilityMode", /\b(eligibility|scope)\b/],
  ["streams", /\bstreams?\b/],
  ["grades", /\b(grades?|class(es)?)\b/],
  ["email", /\be ?mail\b/],
  ["status", /\bstatus\b/],
  ["name", /\bname\b/],
];

export const REQUIRED_FIELDS: Field[] = ["name"];

export const normaliseHeader = (text: string) =>
  text
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, " ")
    .trim();

/** True when the text is one of the accepted header spellings exactly (used to segment run-together header rows). */
export function isHeaderSpelling(text: string): boolean {
  const header = normaliseHeader(text);
  return header !== "" && Object.values(HEADERS).some((spellings) => spellings.includes(header));
}

function fieldForHeader(text: string, taken: Set<Field>): Field | null {
  const header = normaliseHeader(text);
  if (header === "") return null;
  for (const [field, spellings] of Object.entries(HEADERS) as [Field, string[]][]) {
    if (!taken.has(field) && spellings.includes(header)) return field;
  }
  for (const [field, cue] of CUES) if (!taken.has(field) && cue.test(header)) return field;
  return null;
}

/** Maps the cells of one row to fields; returns how many cells were recognised. */
function mapHeader(row: Cell[]): { map: Map<number, Field>; recognised: number } {
  const taken = new Set<Field>();
  const map = new Map<number, Field>();
  // Exact spellings first, across the whole row, so "Subject" + "Additional subjects" both land correctly.
  row.forEach((cell, index) => {
    const header = normaliseHeader(cell.text);
    for (const [field, spellings] of Object.entries(HEADERS) as [Field, string[]][]) {
      if (!taken.has(field) && spellings.includes(header)) {
        taken.add(field);
        map.set(index, field);
        return;
      }
    }
  });
  row.forEach((cell, index) => {
    if (map.has(index)) return;
    const field = fieldForHeader(cell.text, taken);
    if (field) {
      taken.add(field);
      map.set(index, field);
    }
  });
  return { map, recognised: map.size };
}

const HEADER_SEARCH_ROWS = 15;

/** The header row: the first row (within the first rows) that names the teacher column and at least one other known column. */
export function findHeader(rows: Cell[][]): { index: number; map: Map<number, Field> } | null {
  let best: { index: number; map: Map<number, Field> } | null = null;
  for (let i = 0; i < Math.min(rows.length, HEADER_SEARCH_ROWS); i++) {
    const { map, recognised } = mapHeader(rows[i] ?? []);
    if (recognised < 2) continue;
    if (!best || recognised > best.map.size) best = { index: i, map };
    if ([...map.values()].includes("name")) return { index: i, map };
  }
  return best;
}

const isBlank = (row: Cell[]) => row.every((cell) => cell.text.trim() === "");

/**
 * Builds raw records from a table. Rows after the header become records; blank rows and repeated headers (multi-page
 * PDFs) are skipped. For PDF/OCR sources a row with no name and no employee code continues the previous record (a cell
 * whose text wrapped onto the next line).
 */
export function extractRecords(table: SourceTable): Extraction {
  const header = findHeader(table.rows);
  if (!header) {
    return { kind: table.kind, label: table.label, records: [], columns: {}, missing: [...REQUIRED_FIELDS], ignored: [] };
  }
  const columns: Partial<Record<Field, string>> = {};
  const ignored: string[] = [];
  (table.rows[header.index] ?? []).forEach((cell, index) => {
    const field = header.map.get(index);
    if (field) columns[field] = cell.text.trim();
    else if (cell.text.trim() !== "") ignored.push(cell.text.trim());
  });
  const missing = REQUIRED_FIELDS.filter((field) => columns[field] === undefined);
  const headerKey = (table.rows[header.index] ?? []).map((c) => normaliseHeader(c.text)).join("|");

  const records: RawRecord[] = [];
  for (let i = header.index + 1; i < table.rows.length; i++) {
    const row = table.rows[i] ?? [];
    if (isBlank(row)) continue;
    if (row.map((c) => normaliseHeader(c.text)).join("|") === headerKey) continue;
    const values: Partial<Record<Field, Cell>> = {};
    header.map.forEach((field, index) => {
      const cell = row[index];
      if (cell && cell.text.trim() !== "") values[field] = { text: cell.text.replace(/\s+/g, " ").trim(), confidence: cell.confidence };
    });
    if (Object.keys(values).length === 0) continue;
    const previous = records[records.length - 1];
    if (table.kind !== "spreadsheet" && previous && !values.name && !values.employeeCode) {
      for (const [field, cell] of Object.entries(values) as [Field, Cell][]) {
        const before = previous.values[field];
        previous.values[field] = before
          ? { text: `${before.text}${/[,;/]$/.test(before.text) ? " " : ", "}${cell.text}`, confidence: minConfidence(before.confidence, cell.confidence) }
          : cell;
      }
      continue;
    }
    records.push({ line: i + (table.firstLine ?? 1), values });
  }
  return { kind: table.kind, label: table.label, records, columns, missing, ignored };
}

export function minConfidence(a: number | null, b: number | null): number | null {
  if (a === null) return b;
  if (b === null) return a;
  return Math.min(a, b);
}
