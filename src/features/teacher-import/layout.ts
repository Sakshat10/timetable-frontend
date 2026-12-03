/**
 * Positioned words (OCR words, PDF text items) → table rows and columns (pure).
 *
 * 1. Rows: words are grouped by their vertical centre; a new row starts when a word's centre is further than half
 *    a typical word height from the current row's centre.
 * 2. Columns: taken from the header row (the row that names the teacher column and another known column). Words of
 *    the header that are close together form one header cell ("Employee" "code"); column boundaries lie halfway
 *    between neighbouring header cells. Every other word goes to the column whose span contains its centre.
 * 3. A cell's confidence is the lowest confidence of its words.
 * Without a recognisable header the words of each row are split on large gaps, and header detection reports what is missing.
 */
import { findHeader, isHeaderSpelling, minConfidence, type Cell } from "./extract";

export interface Word {
  text: string;
  /** 0..100, or null for text read directly from a PDF. */
  confidence: number | null;
  x0: number;
  y0: number;
  x1: number;
  y1: number;
}

const median = (values: number[]) => {
  if (values.length === 0) return 0;
  const sorted = [...values].sort((a, b) => a - b);
  return sorted[Math.floor(sorted.length / 2)]!;
};

export function groupRows(words: Word[]): Word[][] {
  const visible = words.filter((w) => w.text.trim() !== "");
  if (visible.length === 0) return [];
  const height = Math.max(1, median(visible.map((w) => w.y1 - w.y0)));
  const sorted = [...visible].sort((a, b) => (a.y0 + a.y1) / 2 - (b.y0 + b.y1) / 2 || a.x0 - b.x0);
  const rows: { centre: number; words: Word[] }[] = [];
  for (const word of sorted) {
    const centre = (word.y0 + word.y1) / 2;
    const current = rows[rows.length - 1];
    if (current && Math.abs(centre - current.centre) <= height * 0.5) {
      current.words.push(word);
      current.centre = current.words.reduce((sum, w) => sum + (w.y0 + w.y1) / 2, 0) / current.words.length;
    } else {
      rows.push({ centre, words: [word] });
    }
  }
  return rows.map((row) => row.words.sort((a, b) => a.x0 - b.x0));
}

/** Splits a row's words into phrases wherever the horizontal gap is larger than `gap`. */
function phrases(words: Word[], gap: number): Word[][] {
  const out: Word[][] = [];
  for (const word of words) {
    const current = out[out.length - 1];
    const last = current?.[current.length - 1];
    if (current && last && word.x0 - last.x1 <= gap) current.push(word);
    else out.push([word]);
  }
  return out;
}

/**
 * Splits a row's words into header cells by vocabulary, for tables whose header cells touch (no usable gap): the
 * split that covers the most words with known column names wins, preferring longer names ("Teacher name" over
 * "Teacher" + "name"). Returns null unless it finds the teacher-name column and at least one other.
 */
export function segmentHeader(words: Word[]): Word[][] | null {
  const MAX_WORDS = 4;
  const best: ({ score: number; cells: Word[][] } | null)[] = [{ score: 0, cells: [] }];
  for (let i = 1; i <= words.length; i++) {
    best[i] = null;
    for (let k = 1; k <= Math.min(MAX_WORDS, i); k++) {
      const previous = best[i - k];
      if (!previous) continue;
      const cell = words.slice(i - k, i);
      const known = isHeaderSpelling(cell.map((w) => w.text).join(" "));
      if (!known && k > 1) continue;
      const score = previous.score + (known ? k : 0) - 0.1;
      if (!best[i] || score > best[i]!.score) best[i] = { score, cells: [...previous.cells, cell] };
    }
  }
  const cells = best[words.length]?.cells ?? [];
  const header = findHeader([cells.map(toCell)]);
  return header && [...header.map.values()].includes("name") ? cells : null;
}

const toCell = (words: Word[]): Cell => ({
  text: words.map((w) => w.text).join(" ").replace(/\s+/g, " ").trim(),
  confidence: words.reduce<number | null>((min, w) => minConfidence(min, w.confidence), null),
});

export interface ColumnBounds {
  from: number;
  to: number;
}

/**
 * Rebuilds a table from positioned words. `carry` are the column bounds of an earlier page: a continuation page
 * without its own header row is split into the same columns. Returns the bounds used, for the next page.
 */
export function wordsToTableWithBounds(words: Word[], carry: ColumnBounds[] | null = null): { rows: Cell[][]; bounds: ColumnBounds[] | null } {
  const rows = groupRows(words);
  if (rows.length === 0) return { rows: [], bounds: carry };
  const height = Math.max(1, median(rows.flat().map((w) => w.y1 - w.y0)));
  // Words of one cell are about a space apart; columns are separated by clearly more.
  const gap = height * 0.9;
  const phraseRows = rows.map((row) => phrases(row, gap));
  let header = findHeader(phraseRows.map((row) => row.map(toCell)));
  if (!header || ![...header.map.values()].includes("name")) {
    // Header cells too close to separate by spacing: try reading the column names themselves.
    for (let i = 0; i < Math.min(rows.length, 15); i++) {
      const cells = segmentHeader(rows[i]!);
      if (cells) {
        phraseRows[i] = cells;
        header = findHeader(phraseRows.map((row, index) => (index === i ? row.map(toCell) : [])));
        break;
      }
    }
  }

  let bounds: ColumnBounds[];
  if (header) {
    const headerCells = phraseRows[header.index]!;
    const starts = headerCells.map((cell) => cell[0]!.x0);
    const ends = headerCells.map((cell) => cell[cell.length - 1]!.x1);
    // Column i spans from the midpoint with the previous header cell to the midpoint with the next one.
    bounds = starts.map((_, i) => ({
      from: i === 0 ? Number.NEGATIVE_INFINITY : (ends[i - 1]! + starts[i]!) / 2,
      to: i === starts.length - 1 ? Number.POSITIVE_INFINITY : (ends[i]! + starts[i + 1]!) / 2,
    }));
  } else if (carry) {
    bounds = carry;
  } else {
    return { rows: phraseRows.map((row) => row.map(toCell)), bounds: null };
  }

  const table = rows.map((row, rowIndex) => {
    if (header && rowIndex === header.index) return phraseRows[header.index]!.map(toCell);
    const cells: Word[][] = bounds.map(() => []);
    for (const word of row) {
      const centre = (word.x0 + word.x1) / 2;
      const column = bounds.findIndex((b) => centre >= b.from && centre < b.to);
      cells[column === -1 ? bounds.length - 1 : column]!.push(word);
    }
    return cells.map((cellWords) => (cellWords.length === 0 ? { text: "", confidence: null } : toCell(cellWords)));
  });
  return { rows: table, bounds };
}

export function wordsToTable(words: Word[]): Cell[][] {
  return wordsToTableWithBounds(words).rows;
}
