/**
 * Raw records → editable draft rows (pure): subject and grade matching against the school's real data.
 *
 * Matching is never silent:
 *  - "exact": the subject code or full name, the grade's number or full name. Reliable.
 *  - "inferred": one unambiguous candidate found by abbreviation or a whole word ("Maths" → Mathematics,
 *    "Science" → General Science when it is the only subject with that word). Shown as a warning to review.
 *  - "ambiguous" (several candidates) and "unmatched" (none) are errors the administrator resolves by choosing.
 *  - "manual": chosen by the administrator in the preview.
 */
import { minConfidence, type Cell, type Extraction, type Field, type RawRecord, type SourceKind } from "./extract";

export type GradeScope = "ALL_GRADES" | "SELECTED_GRADES";
export type LinkType = "PRIMARY" | "SECONDARY";
export type Match = "exact" | "inferred" | "manual" | "ambiguous" | "unmatched";

export interface SubjectRef {
  id: string;
  name: string;
  code: string;
}
export interface GradeRef {
  id: string;
  name: string;
  displayOrder: number;
  streams: { id: string; name: string; code: string }[];
}
export interface ExistingTeacher {
  id: string;
  name: string;
  employeeCode: string | null;
}
export interface ImportContext {
  /** The academic year whose grades and streams are used (stream eligibility is replaced per year). */
  yearId: string;
  subjects: SubjectRef[];
  grades: GradeRef[];
  existing: ExistingTeacher[];
  yearName: string;
  yearIsDraft: boolean;
}

export interface SubjectEntry {
  key: string;
  raw: string;
  type: LinkType;
  subjectId: string | null;
  match: Match;
  candidates: string[];
}

export interface GradeEntry {
  key: string;
  raw: string;
  gradeId: string | null;
  /** The entire grade (every stream). Always true for a resolved grade without streams; for a streamed grade only when the file says so. */
  whole: boolean;
  /** Single streams of the grade (stream eligibility). Empty when `whole`. */
  streamIds: string[];
  /** Their names, for display. */
  streams: string[];
  match: Match;
  candidates: string[];
  /** Why the entry cannot be used as it is (unknown stream, a streamed grade without a stream choice…): an error to resolve. */
  problem: string | null;
}

export interface DraftRow {
  id: string;
  line: number;
  source: SourceKind;
  name: string;
  employeeCode: string;
  active: boolean;
  statusRaw: string | null;
  statusInvalid: boolean;
  subjects: SubjectEntry[];
  mode: GradeScope | null;
  modeRaw: string | null;
  modeInvalid: boolean;
  grades: GradeEntry[];
  /** Fields whose OCR confidence was below LOW_CONFIDENCE; cleared field by field when the administrator edits them. */
  uncertain: Field[];
  confidence: Partial<Record<Field, number | null>>;
  /** OCR rows must be confirmed by the administrator before they can be imported. Spreadsheet and text-PDF rows start verified. */
  verified: boolean;
  /** Left out of the import by the administrator. */
  skipped: boolean;
}

/** OCR confidence (0..100) under which a field is treated as uncertain. */
export const LOW_CONFIDENCE = 80;

let seq = 0;
export const entryKey = () => `e${++seq}`;

export const norm = (text: string) =>
  text
    .toLowerCase()
    .replace(/&/g, " and ")
    .replace(/[^a-z0-9]+/g, " ")
    .trim();

/** Common abbreviations → the start of the full subject name. A hint only: it must still match exactly one subject. */
const SUBJECT_ALIASES: Record<string, string[]> = {
  maths: ["mathematics", "math"],
  math: ["mathematics"],
  bio: ["biology"],
  chem: ["chemistry"],
  phy: ["physics"],
  phys: ["physics"],
  eng: ["english"],
  sst: ["social studies", "social science"],
  "social studies": ["social science"],
  evs: ["environmental"],
  cs: ["computer science"],
  comp: ["computer"],
  "comp sci": ["computer science"],
  pe: ["physical education"],
  "p e": ["physical education"],
  pt: ["physical training", "physical education"],
  gk: ["general knowledge"],
  hist: ["history"],
  geo: ["geography"],
  econ: ["economics"],
  eco: ["economics"],
  accounts: ["accountancy", "accounting", "account"],
  acc: ["accountancy", "accounting", "account"],
  bst: ["business studies"],
};

const words = (text: string) => norm(text).split(" ").filter(Boolean);

export function matchSubject(raw: string, subjects: SubjectRef[]): Pick<SubjectEntry, "subjectId" | "match" | "candidates"> {
  const text = raw.trim();
  const paren = /^(.*?)\s*\(\s*([A-Za-z0-9_-]{1,20})\s*\)\s*$/.exec(text);
  const codes = [text, paren?.[2]].filter((c): c is string => Boolean(c)).map((c) => c.toUpperCase());
  const byCode = subjects.filter((s) => codes.includes(s.code.toUpperCase()));
  if (byCode.length === 1) return { subjectId: byCode[0]!.id, match: "exact", candidates: [] };

  const name = norm(paren ? paren[1]! : text);
  if (name === "") return { subjectId: null, match: "unmatched", candidates: [] };
  const byName = subjects.filter((s) => norm(s.name) === name);
  if (byName.length === 1) return { subjectId: byName[0]!.id, match: "exact", candidates: [] };
  if (byName.length > 1) return { subjectId: null, match: "ambiguous", candidates: byName.map((s) => s.id) };

  const aliases = SUBJECT_ALIASES[name] ?? [];
  const candidates = subjects.filter((s) => {
    const subject = norm(s.name);
    if (name.length >= 3 && subject.startsWith(name)) return true;
    if (words(s.name).includes(name)) return true;
    return aliases.some((alias) => subject === alias || subject.startsWith(`${alias} `) || subject.startsWith(alias));
  });
  if (candidates.length === 1) return { subjectId: candidates[0]!.id, match: "inferred", candidates: [] };
  if (candidates.length > 1) return { subjectId: null, match: "ambiguous", candidates: candidates.map((s) => s.id) };
  return { subjectId: null, match: "unmatched", candidates: [] };
}

/** Splits a list cell on commas, semicolons, vertical bars and new lines ("/" only inside an entry that matches nothing). */
export function splitList(text: string | undefined): string[] {
  if (!text) return [];
  return text
    .split(/[,;|\n]+/)
    .map((part) => part.trim())
    .filter(Boolean);
}

function subjectEntries(primary: string | undefined, additional: string | undefined, subjects: SubjectRef[]): SubjectEntry[] {
  const out: SubjectEntry[] = [];
  const add = (raw: string, type: LinkType) => {
    const matched = matchSubject(raw, subjects);
    if (matched.match === "unmatched" && raw.includes("/")) {
      for (const part of raw.split("/").map((p) => p.trim()).filter(Boolean)) out.push({ key: entryKey(), raw: part, type, ...matchSubject(part, subjects) });
      return;
    }
    out.push({ key: entryKey(), raw, type, ...matched });
  };
  const primaries = splitList(primary);
  primaries.forEach((raw, i) => add(raw, i === 0 ? "PRIMARY" : "SECONDARY"));
  for (const raw of splitList(additional)) add(raw, primaries.length === 0 && out.length === 0 ? "PRIMARY" : "SECONDARY");
  return out;
}

// ------------------------------------------------------------------ grades

const ROMAN: Record<string, number> = { i: 1, ii: 2, iii: 3, iv: 4, v: 5, vi: 6, vii: 7, viii: 8, ix: 9, x: 10, xi: 11, xii: 12 };
const toNumber = (token: string): number | null => {
  const t = token.toLowerCase();
  if (/^\d{1,2}$/.test(t)) return Number(t);
  return ROMAN[t] ?? null;
};

/** The number in a grade's name ("Grade 6", "Class XI", "Std 10"), or null ("Nursery"). */
export function gradeNumber(name: string): number | null {
  for (const token of words(name)) {
    const n = toNumber(token);
    if (n !== null) return n;
  }
  return null;
}

const GRADE_PREFIX = /^(?:grade|class|std|standard|gr|cl)\.?\s*/i;
const NUMBER = String.raw`(\d{1,2}|(?:xi{0,2}|i?x|v?i{1,3}|iv|v))`;
const RANGE = new RegExp(String.raw`^${NUMBER}\s*(?:-|–|to)\s*(?:grade|class|std)?\.?\s*${NUMBER}$`, "i");
const NUMBERED = new RegExp(String.raw`^${NUMBER}(?:\s*[-–:·(]?\s*([a-z][a-z .&]*?))?\s*\)?$`, "i");

export const ALL_GRADES_WORDS = new Set(["all", "all grades", "all classes", "every grade", "any", "all grades all streams"]);

function resolveStream(grade: GradeRef, streamText: string): { stream: { id: string; name: string } | null; match: Match; problem: string | null } {
  const wanted = norm(streamText);
  if (grade.streams.length === 0) return { stream: null, match: "unmatched", problem: `${grade.name} has no streams, so “${streamText}” cannot be matched` };
  const exact = grade.streams.find((s) => norm(s.name) === wanted || norm(s.code) === wanted);
  if (exact) return { stream: exact, match: "exact", problem: null };
  const partial = grade.streams.filter((s) => wanted.length >= 3 && norm(s.name).startsWith(wanted));
  if (partial.length === 1) return { stream: partial[0]!, match: "inferred", problem: null };
  return { stream: null, match: "unmatched", problem: `${grade.name} has no stream called “${streamText}” (it has ${grade.streams.map((s) => s.name).join(", ")})` };
}

/** Words after a grade number that explicitly mean the ENTIRE grade ("11 all streams", "Class 11 entire grade"). */
const WHOLE_GRADE_WORDS = /^(all|all streams|all sections|entire|entire grade|whole|whole grade|every stream|both|both streams)$/;

/** A streamed grade named without a stream: never read as every stream. */
export const needsStreamChoice = (grade: GradeRef) =>
  `${grade.name} has streams (${grade.streams.map((s) => s.name).join(", ")}): say which one (for example “${gradeNumber(grade.name) ?? grade.name} ${grade.streams[0]!.name}”), write “${gradeNumber(grade.name) ?? grade.name} all streams” for the entire grade, or choose in the row editor`;

const unresolved = (raw: string, match: Match = "unmatched", candidates: string[] = []): Omit<GradeEntry, "key"> => ({ raw, gradeId: null, whole: false, streamIds: [], streams: [], match, candidates, problem: null });

/** The entry for one grade (and optional stream text) once the grade is known. */
function entryForGrade(raw: string, grade: GradeRef, streamText: string | undefined, match: Match): Omit<GradeEntry, "key"> {
  const base = { raw, gradeId: grade.id, candidates: [] as string[] };
  if (streamText && WHOLE_GRADE_WORDS.test(norm(streamText))) return { ...base, whole: true, streamIds: [], streams: [], match, problem: null };
  if (!streamText) {
    // An unstreamed grade is always the entire grade; a streamed grade needs a stream (or an explicit "all streams").
    return grade.streams.length === 0
      ? { ...base, whole: true, streamIds: [], streams: [], match, problem: null }
      : { ...base, whole: false, streamIds: [], streams: [], match, problem: needsStreamChoice(grade) };
  }
  const stream = resolveStream(grade, streamText);
  return stream.stream
    ? { ...base, whole: false, streamIds: [stream.stream.id], streams: [stream.stream.name], match: stream.match === "inferred" || match === "inferred" ? "inferred" : match, problem: null }
    : { ...base, whole: false, streamIds: [], streams: [], match: "unmatched", problem: stream.problem };
}

/** Resolves one entry of the grades column ("6", "Grade 6", "XI", "11 Commerce", "11 all streams", "6-8", "Nursery"). */
export function matchGradeEntry(raw: string, grades: GradeRef[]): Omit<GradeEntry, "key">[] {
  const text = raw.trim().replace(GRADE_PREFIX, "");
  const range = RANGE.exec(text);
  if (range) {
    const from = toNumber(range[1]!);
    const to = toNumber(range[2]!);
    if (from !== null && to !== null && from <= to && to - from < 20) {
      const out: Omit<GradeEntry, "key">[] = [];
      for (let n = from; n <= to; n++) out.push(...matchGradeEntry(String(n), grades).map((e) => ({ ...e, raw: `${raw.trim()} (${n})` })));
      return out;
    }
  }
  const byName = grades.filter((g) => norm(g.name) === norm(raw));
  if (byName.length === 1) return [entryForGrade(raw, byName[0]!, undefined, "exact")];

  const numbered = NUMBERED.exec(text);
  if (!numbered) return [unresolved(raw)];
  const n = toNumber(numbered[1]!);
  const matches = grades.filter((g) => gradeNumber(g.name) === n);
  if (matches.length === 0) return [unresolved(raw)];
  if (matches.length > 1) return [unresolved(raw, "ambiguous", matches.map((g) => g.id))];
  return [entryForGrade(raw, matches[0]!, numbered[2]?.trim() || undefined, "exact")];
}

function gradeEntries(gradesCell: string | undefined, streamsCell: string | undefined, grades: GradeRef[]): { entries: GradeEntry[]; saidAll: boolean } {
  let saidAll = false;
  const entries: GradeEntry[] = [];
  for (const raw of splitList(gradesCell)) {
    if (ALL_GRADES_WORDS.has(norm(raw))) {
      saidAll = true;
      continue;
    }
    for (const entry of matchGradeEntry(raw, grades)) entries.push({ key: entryKey(), ...entry });
  }
  // A separate streams column: "11 Commerce" works like the grades column; a bare stream name ("Commerce") applies to the listed streamed
  // grades that have that stream (resolving "11" + "Commerce"), and is an error when none does (it must say which grade).
  for (const raw of splitList(streamsCell)) {
    if (ALL_GRADES_WORDS.has(norm(raw))) continue;
    if (/\d|^(?:grade|class|std)\b/i.test(raw) || /^(?:xi{0,2}|i?x|v?i{1,3}|iv|v)\b/i.test(raw)) {
      for (const entry of matchGradeEntry(raw, grades)) entries.push({ key: entryKey(), ...entry });
      continue;
    }
    let attached = false;
    for (const entry of entries) {
      const grade = grades.find((g) => g.id === entry.gradeId);
      if (!grade || grade.streams.length === 0 || entry.whole) continue;
      const stream = resolveStream(grade, raw);
      if (stream.stream) {
        entry.streamIds = [...new Set([...entry.streamIds, stream.stream.id])];
        entry.streams = [...new Set([...entry.streams, stream.stream.name])];
        if (entry.problem === needsStreamChoice(grade)) entry.problem = null;
        if (stream.match === "inferred" && entry.match === "exact") entry.match = "inferred";
        attached = true;
      }
    }
    if (!attached) entries.push({ key: entryKey(), ...unresolved(raw), problem: `“${raw}” does not say which grade it belongs to (write it as, for example, “11 ${raw}”)` });
  }
  return { entries: mergeGrades(entries), saidAll };
}

/** One entry per grade: "11 Commerce" + "11 Science" become Grade 11 with both streams; the entire grade wins over single streams. */
export function mergeGrades(entries: GradeEntry[]): GradeEntry[] {
  const out: GradeEntry[] = [];
  for (const entry of entries) {
    const same = entry.gradeId && entry.problem === null ? out.find((e) => e.gradeId === entry.gradeId && e.problem === null) : undefined;
    if (!same) {
      out.push(entry);
      continue;
    }
    same.raw = `${same.raw}, ${entry.raw}`;
    if (entry.match === "inferred") same.match = "inferred";
    if (same.whole || entry.whole) {
      same.whole = true;
      same.streamIds = [];
      same.streams = [];
    } else {
      same.streamIds = [...new Set([...same.streamIds, ...entry.streamIds])];
      same.streams = [...new Set([...same.streams, ...entry.streams])];
    }
  }
  // A bare streamed grade ("11", needs a choice) is resolved by a stream or entire-grade entry of the same grade.
  return out.filter((e) => !(e.problem && e.gradeId && out.some((o) => o !== e && o.gradeId === e.gradeId && o.problem === null)));
}

/** The row's resolved grade entries as an eligibility selection (entire grades + single streams). */
export function selectionFromEntries(entries: readonly GradeEntry[]): { wholeGradeIds: string[]; streamIds: string[] } {
  const ok = entries.filter((e) => e.gradeId && !e.problem);
  return { wholeGradeIds: [...new Set(ok.filter((e) => e.whole).map((e) => e.gradeId!))], streamIds: [...new Set(ok.filter((e) => !e.whole).flatMap((e) => e.streamIds))] };
}

/**
 * Entries for a selection chosen in the row editor (marked "manual"). Unresolved entries are kept so they stay visible as errors, except
 * those of a grade the administrator has now decided (an entire-grade or stream choice for it resolves "11 needs a stream").
 */
export function entriesFromSelection(selection: { wholeGradeIds: readonly string[]; streamIds: readonly string[] }, grades: readonly GradeRef[], previous: readonly GradeEntry[]): GradeEntry[] {
  const out: GradeEntry[] = [];
  for (const grade of [...grades].sort((a, b) => a.displayOrder - b.displayOrder)) {
    const before = previous.find((e) => e.gradeId === grade.id && !e.problem);
    if (selection.wholeGradeIds.includes(grade.id)) {
      out.push({ key: entryKey(), raw: before?.raw ?? grade.name, gradeId: grade.id, whole: true, streamIds: [], streams: [], match: "manual", candidates: [], problem: null });
      continue;
    }
    const streams = grade.streams.filter((s) => selection.streamIds.includes(s.id));
    if (streams.length > 0)
      out.push({ key: entryKey(), raw: before?.raw ?? `${grade.name} ${streams.map((s) => s.name).join(", ")}`, gradeId: grade.id, whole: false, streamIds: streams.map((s) => s.id), streams: streams.map((s) => s.name), match: "manual", candidates: [], problem: null });
  }
  const decided = new Set(out.map((e) => e.gradeId));
  return [...out, ...previous.filter((e) => (!e.gradeId || e.problem) && !(e.gradeId && decided.has(e.gradeId)))];
}

// ------------------------------------------------------------------ mode, status

export function parseMode(raw: string | undefined): { mode: GradeScope | null; invalid: boolean } {
  if (!raw || raw.trim() === "") return { mode: null, invalid: false };
  const value = norm(raw);
  if (["all grades", "all", "all classes", "any grade", "every grade"].includes(value)) return { mode: "ALL_GRADES", invalid: false };
  if (["selected grades", "selected", "selected classes", "specific grades", "specific", "listed grades", "listed"].includes(value)) return { mode: "SELECTED_GRADES", invalid: false };
  return { mode: null, invalid: true };
}

export function parseStatus(raw: string | undefined): { active: boolean; invalid: boolean } {
  if (!raw || raw.trim() === "") return { active: true, invalid: false };
  const value = norm(raw);
  if (["active", "yes", "y", "1", "true", "current", "working"].includes(value)) return { active: true, invalid: false };
  if (["inactive", "no", "n", "0", "false", "left", "deactivated", "not active"].includes(value)) return { active: false, invalid: false };
  return { active: true, invalid: true };
}

// ------------------------------------------------------------------ records → rows

export function buildRows(extraction: Extraction, ctx: ImportContext): DraftRow[] {
  return extraction.records.map((record) => buildRow(record, extraction.kind, ctx));
}

function buildRow(record: RawRecord, source: SourceKind, ctx: ImportContext): DraftRow {
  const v = record.values;
  const text = (field: Field) => v[field]?.text;
  const { entries, saidAll } = gradeEntries(text("grades"), text("streams"), ctx.grades);
  const mode = parseMode(text("eligibilityMode"));
  const status = parseStatus(text("status"));
  const confidence: Partial<Record<Field, number | null>> = {};
  const uncertain: Field[] = [];
  for (const [field, cell] of Object.entries(v) as [Field, Cell][]) {
    confidence[field] = cell.confidence;
    if (cell.confidence !== null && cell.confidence < LOW_CONFIDENCE) uncertain.push(field);
  }
  return {
    id: `row-${record.line}-${entryKey()}`,
    line: record.line,
    source,
    name: text("name") ?? "",
    employeeCode: text("employeeCode") ?? "",
    active: status.active,
    statusRaw: text("status") ?? null,
    statusInvalid: status.invalid,
    subjects: subjectEntries(text("primarySubject"), text("additionalSubjects"), ctx.subjects),
    mode: mode.mode ?? (saidAll ? "ALL_GRADES" : null),
    modeRaw: text("eligibilityMode") ?? (saidAll ? text("grades") ?? null : null),
    modeInvalid: mode.invalid,
    grades: entries,
    uncertain,
    confidence,
    verified: source !== "ocr",
    skipped: false,
  };
}

/** Lowest confidence over a row's fields (for sorting and display). */
export function rowConfidence(row: DraftRow): number | null {
  return Object.values(row.confidence).reduce<number | null>((min, c) => minConfidence(min, c ?? null), null);
}
