/**
 * Validation of draft rows (pure), mirroring the backend contracts:
 *  - teacher.schema.ts: name 1..200 after trim; employee code trimmed + upper-cased, ≤50, unique in the school (empty = none)
 *  - teacher-subject.schema.ts: one link per subject; type PRIMARY | SECONDARY; gradeScope ALL_GRADES | SELECTED_GRADES
 *  - teacher-subject-grade: grade ids of THIS academic year, writable only while it is DRAFT
 *
 *  - teacher-subject-stream: a stream row is one stream of a grade (Grade 11 Commerce ≠ Grade 11 Science); a grade row is the ENTIRE grade.
 *    A streamed grade named without a stream is an error: it is never read as every stream.
 *
 * Levels: "error" blocks the row; "review" (unconfirmed OCR) blocks it until the administrator confirms it;
 * "warning" must be acknowledged once before importing; "info" is informative only.
 */
import { FIELD_LABEL, type Field } from "./extract";
import { type DraftRow, type ImportContext } from "./mapping";

export type IssueLevel = "error" | "review" | "warning" | "info";
export interface Issue {
  level: IssueLevel;
  field: Field | "row";
  message: string;
}
export type RowStatus = "skipped" | "error" | "review" | "warning" | "ready";

export const MAX_NAME = 200;
export const MAX_CODE = 50;

export const normaliseCode = (code: string) => code.trim().toUpperCase();
const normaliseName = (name: string) => name.trim().replace(/\s+/g, " ").toLowerCase();

export function validateRows(rows: DraftRow[], ctx: ImportContext): Map<string, Issue[]> {
  const included = rows.filter((r) => !r.skipped);
  const codeCount = new Map<string, number>();
  const nameCount = new Map<string, number>();
  for (const row of included) {
    const code = normaliseCode(row.employeeCode);
    if (code) codeCount.set(code, (codeCount.get(code) ?? 0) + 1);
    const name = normaliseName(row.name);
    if (name) nameCount.set(name, (nameCount.get(name) ?? 0) + 1);
  }
  const existingCodes = new Map(ctx.existing.filter((t) => t.employeeCode).map((t) => [normaliseCode(t.employeeCode!), t]));
  const existingNames = new Map<string, number>();
  for (const t of ctx.existing) existingNames.set(normaliseName(t.name), (existingNames.get(normaliseName(t.name)) ?? 0) + 1);
  const subjectName = (id: string) => ctx.subjects.find((s) => s.id === id)?.name ?? "Unknown subject";
  const gradeName = (id: string) => ctx.grades.find((g) => g.id === id)?.name ?? "Unknown grade";

  const result = new Map<string, Issue[]>();
  for (const row of rows) {
    const issues: Issue[] = [];
    result.set(row.id, issues);
    if (row.skipped) continue;
    const err = (field: Issue["field"], message: string) => issues.push({ level: "error", field, message });
    const warn = (field: Issue["field"], message: string) => issues.push({ level: "warning", field, message });
    const info = (field: Issue["field"], message: string) => issues.push({ level: "info", field, message });

    // Teacher
    const name = row.name.trim();
    if (name === "") err("name", "Teacher name is required");
    else if (name.length > MAX_NAME) err("name", `Teacher name must not exceed ${MAX_NAME} characters`);
    const code = normaliseCode(row.employeeCode);
    if (code.length > MAX_CODE) err("employeeCode", `Employee code must not exceed ${MAX_CODE} characters`);
    if (code && (codeCount.get(code) ?? 0) > 1) err("employeeCode", `Employee code ${code} is used by more than one row in this file`);
    const holder = code ? existingCodes.get(code) : undefined;
    const sameTeacher = holder !== undefined && normaliseName(holder.name) === normaliseName(name);
    if (holder && !sameTeacher) err("employeeCode", `Employee code ${code} already belongs to ${holder.name} in this school. Skip this row or change the code.`);
    if (sameTeacher)
      warn(
        "employeeCode",
        `${holder.name} (${code}) already exists in this school (for example from an earlier, incomplete import). The teacher is not created again: only the subjects and eligibility that are missing are added. Nothing existing is removed or changed${row.active ? "" : ", and the teacher is not deactivated"}.`,
      );
    if (name && (nameCount.get(normaliseName(name)) ?? 0) > 1 && !code) warn("name", `Another row in this file is also called ${name}. Check it is not the same teacher twice.`);
    if (name && !holder && (existingNames.get(normaliseName(name)) ?? 0) > 0) warn("name", `A teacher called ${name} already exists in this school. Importing creates a second teacher.`);
    if (row.statusInvalid) err("status", `Status “${row.statusRaw}” is not recognised: use Active or Inactive`);

    // Subjects (qualification) — separate from grade eligibility
    const seen = new Set<string>();
    for (const entry of row.subjects) {
      const field: Field = entry.type === "PRIMARY" ? "primarySubject" : "additionalSubjects";
      if (entry.match === "unmatched") err(field, entry.raw ? `“${entry.raw}” does not match any subject of this school. Choose the subject.` : "Choose a subject for the added line, or remove it.");
      else if (entry.match === "ambiguous") err(field, `“${entry.raw}” could be ${entry.candidates.map(subjectName).join(" or ")}. Choose the subject.`);
      else if (entry.subjectId && seen.has(entry.subjectId)) info(field, `${subjectName(entry.subjectId)} is listed twice; it is added once.`);
      else if (entry.match === "inferred" && entry.subjectId) warn(field, `“${entry.raw}” was matched to ${subjectName(entry.subjectId)}. Check this is right.`);
      if (entry.subjectId) seen.add(entry.subjectId);
    }
    const hasSubjects = row.subjects.some((s) => s.subjectId);
    if (row.subjects.length === 0) info("primarySubject", "No subjects: the teacher is created without any subject eligibility.");
    if (row.subjects.length > 0 && !row.subjects.some((s) => s.type === "PRIMARY")) info("primarySubject", "No primary subject: every subject is added as an additional subject.");

    // Grade eligibility
    if (row.modeInvalid) err("eligibilityMode", `Eligibility mode “${row.modeRaw}” is not recognised: use All grades or Selected grades`);
    const listed = row.grades.filter((g) => g.gradeId && !g.problem);
    for (const entry of row.grades) {
      if (entry.problem) err("grades", entry.problem);
      else if (entry.match === "unmatched") err("grades", `“${entry.raw}” does not match a grade of ${ctx.yearName}. Choose the grade.`);
      else if (entry.match === "ambiguous") err("grades", `“${entry.raw}” could be ${entry.candidates.map(gradeName).join(" or ")}. Choose the grade.`);
      else if (entry.match === "inferred" && entry.gradeId) warn("grades", `“${entry.raw}” was matched to ${gradeName(entry.gradeId)}${entry.streams.length ? ` · ${entry.streams.join(", ")}` : ""}. Check this is right.`);
    }
    if (hasSubjects || row.subjects.length > 0) {
      if (row.mode === null && !row.modeInvalid && row.grades.length === 0) {
        err("eligibilityMode", "Grade eligibility is missing: list the grades, or set the eligibility mode to All grades.");
      } else if (row.mode === "SELECTED_GRADES" && row.grades.length === 0) {
        err("grades", "Selected grades is chosen but no grades are listed.");
      } else if (row.mode === "ALL_GRADES" && row.grades.length > 0) {
        warn("grades", "All grades is chosen, so the listed grades are not used.");
      } else if (row.mode === null && listed.length > 0) {
        info("eligibilityMode", "No eligibility mode given: the listed grades are used (Selected grades).");
      }
      if (effectiveMode(row) === "SELECTED_GRADES" && row.grades.length > 0 && !ctx.yearIsDraft) {
        err("grades", `Grade eligibility can only be recorded while ${ctx.yearName} is a draft year. Use All grades, or import from the draft year.`);
      }
    } else if (row.grades.length > 0 || row.mode !== null) {
      info("grades", "No subjects, so the grade eligibility is not used.");
    }
    if (!row.active && row.subjects.length > 0) info("status", "Inactive: the teacher is created active, given the subjects, then deactivated (the server refuses subjects for inactive teachers).");

    // OCR certainty
    if (row.source === "ocr" && !row.verified) {
      issues.push({ level: "review", field: "row", message: row.uncertain.length > 0 ? `Read by OCR with low confidence: ${row.uncertain.map((f) => FIELD_LABEL[f]).join(", ")}. Check against the document and confirm the row.` : "Read by OCR: check against the document and confirm the row." });
    }
  }
  return result;
}

/** The existing teacher a row completes: same employee code AND same name (a re-uploaded roster). A different name is a conflict, not a match. */
export function existingTeacherFor(row: Pick<DraftRow, "employeeCode" | "name">, ctx: ImportContext) {
  const code = normaliseCode(row.employeeCode);
  if (!code) return undefined;
  const teacher = ctx.existing.find((t) => t.employeeCode !== null && normaliseCode(t.employeeCode) === code);
  return teacher && normaliseName(teacher.name) === normaliseName(row.name) ? teacher : undefined;
}

/** The eligibility mode that will be sent: the chosen one, or Selected grades when grades are listed without a mode. */
export function effectiveMode(row: DraftRow): "ALL_GRADES" | "SELECTED_GRADES" | null {
  if (row.mode) return row.mode;
  return row.grades.length > 0 ? "SELECTED_GRADES" : null;
}

export function rowStatus(row: DraftRow, issues: Issue[] | undefined): RowStatus {
  if (row.skipped) return "skipped";
  if (issues?.some((i) => i.level === "error")) return "error";
  if (issues?.some((i) => i.level === "review")) return "review";
  if (issues?.some((i) => i.level === "warning")) return "warning";
  return "ready";
}

export interface ReviewSummary {
  total: number;
  ready: number;
  warnings: number;
  errors: number;
  review: number;
  skipped: number;
  /** Rows that will be imported: not skipped and without errors or pending review. */
  importable: number;
  warningCount: number;
}

export function summarise(rows: DraftRow[], issues: Map<string, Issue[]>): ReviewSummary {
  const s: ReviewSummary = { total: rows.length, ready: 0, warnings: 0, errors: 0, review: 0, skipped: 0, importable: 0, warningCount: 0 };
  for (const row of rows) {
    const list = issues.get(row.id);
    const status = rowStatus(row, list);
    if (status === "skipped") s.skipped++;
    else if (status === "error") s.errors++;
    else if (status === "review") s.review++;
    else if (status === "warning") s.warnings++;
    else s.ready++;
    if (status === "ready" || status === "warning") {
      s.importable++;
      s.warningCount += list?.filter((i) => i.level === "warning").length ?? 0;
    }
  }
  return s;
}
