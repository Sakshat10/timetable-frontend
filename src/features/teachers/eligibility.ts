/**
 * Stream-level teacher eligibility (pure). Mirrors the backend rule (timetable-backend src/utils/teacher-eligibility.ts,
 * e2e/dashboard/stream-eligibility-contracts.md): a teacher-subject link may teach a section when
 *   gradeScope is ALL_GRADES, OR it has a WHOLE-GRADE row for the section's grade (every stream included),
 *   OR it has a STREAM row for the section's stream.
 * Nothing is permitted by omission. The backend stays authoritative; this module only describes, plans and pre-filters.
 */
import type { GradeEligibility, GradeScope, LinkEligibilityResponse, TeacherSubjectLink } from "@/lib/api/types";

export interface EligibilityGrade {
  id: string;
  name: string;
  displayOrder: number;
  streams: readonly { id: string; name: string; code: string }[];
}

/** The SELECTED_GRADES choice for ONE academic year: whole grades, and single streams of grades that are not whole. */
export interface Selection {
  wholeGradeIds: readonly string[];
  streamIds: readonly string[];
}

export const EMPTY_SELECTION: Selection = { wholeGradeIds: [], streamIds: [] };

const sorted = (ids: Iterable<string>) => [...new Set(ids)].sort();

export function sortGrades<T extends Pick<EligibilityGrade, "displayOrder" | "name">>(grades: readonly T[]): T[] {
  return [...grades].sort((a, b) => a.displayOrder - b.displayOrder || a.name.localeCompare(b.name));
}

/** The selection of one year from GET /teacher-subjects/:id/eligibility (which answers for every year). */
export function selectionForYear(eligibility: Pick<LinkEligibilityResponse, "wholeGrades" | "streams"> | undefined, yearId: string): Selection {
  if (!eligibility) return EMPTY_SELECTION;
  return {
    wholeGradeIds: sorted(eligibility.wholeGrades.filter((g) => g.academicYearId === yearId).map((g) => g.gradeId)),
    streamIds: sorted(eligibility.streams.filter((s) => s.academicYearId === yearId).map((s) => s.streamId)),
  };
}

/** Keeps only ids of this year's grades and streams, and drops streams of grades that are selected whole (redundant). */
export function normalizeSelection(selection: Selection, grades: readonly EligibilityGrade[]): Selection {
  const gradeIds = new Set(grades.map((g) => g.id));
  const whole = new Set(selection.wholeGradeIds.filter((id) => gradeIds.has(id)));
  const streamGrade = new Map(grades.flatMap((g) => g.streams.map((s) => [s.id, g.id] as const)));
  return {
    wholeGradeIds: sorted(whole),
    streamIds: sorted(selection.streamIds.filter((id) => streamGrade.has(id) && !whole.has(streamGrade.get(id)!))),
  };
}

export const sameSelection = (a: Selection, b: Selection) =>
  sorted(a.wholeGradeIds).join() === sorted(b.wholeGradeIds).join() && sorted(a.streamIds).join() === sorted(b.streamIds).join();

export type GradeState = { kind: "whole" } | { kind: "streams"; streamIds: string[] } | { kind: "none" };

export function gradeState(grade: EligibilityGrade, selection: Selection): GradeState {
  if (selection.wholeGradeIds.includes(grade.id)) return { kind: "whole" };
  const streamIds = grade.streams.filter((s) => selection.streamIds.includes(s.id)).map((s) => s.id);
  return streamIds.length > 0 ? { kind: "streams", streamIds } : { kind: "none" };
}

/** Every stream of a streamed grade is ticked individually (it is NOT the same as the whole grade: future streams are not included). */
export function everyStreamSelected(grade: EligibilityGrade, selection: Selection): boolean {
  return grade.streams.length > 0 && !selection.wholeGradeIds.includes(grade.id) && grade.streams.every((s) => selection.streamIds.includes(s.id));
}

/**
 * Turns whole-grade eligibility on or off. Turning it on replaces the grade's stream choices (they become redundant: the whole grade covers
 * every stream); `replacedStreams` lists them so the caller can ask for confirmation first. Turning it off leaves the grade with no eligibility.
 */
export function setWholeGrade(selection: Selection, grade: EligibilityGrade, on: boolean): { next: Selection; replacedStreams: { id: string; name: string }[] } {
  const streamIds = new Set(grade.streams.map((s) => s.id));
  if (!on) return { next: { ...selection, wholeGradeIds: selection.wholeGradeIds.filter((id) => id !== grade.id) }, replacedStreams: [] };
  return {
    next: { wholeGradeIds: sorted([...selection.wholeGradeIds, grade.id]), streamIds: selection.streamIds.filter((id) => !streamIds.has(id)) },
    replacedStreams: grade.streams.filter((s) => selection.streamIds.includes(s.id)).map((s) => ({ id: s.id, name: s.name })),
  };
}

/** Ticks or unticks ONE stream. Never selects the whole grade, and is a no-op while the whole grade is selected (the stream is already included). */
export function setStream(selection: Selection, grade: EligibilityGrade, streamId: string, on: boolean): Selection {
  if (selection.wholeGradeIds.includes(grade.id) || !grade.streams.some((s) => s.id === streamId)) return selection;
  return { ...selection, streamIds: on ? sorted([...selection.streamIds, streamId]) : selection.streamIds.filter((id) => id !== streamId) };
}

// ------------------------------------------------------------------ saving

/**
 * The calls that turn `current` into `desired`, in the only order the backend accepts:
 *  1. POST whole grades (the backend removes that grade's stream rows in the same transaction);
 *  2. DELETE whole grades that become stream-level or none (refused with 409 while assignments depend on them);
 *  3. PUT the year's complete stream set, only when it differs from what is left after step 1 (a stream row is refused while its grade is whole).
 */
export interface SavePlan {
  addWholeGrades: string[];
  removeWholeGrades: string[];
  /** null: the year's stream set is already right after step 1. */
  replaceStreams: string[] | null;
}

export function planSave(current: Selection, desired: Selection, grades: readonly EligibilityGrade[]): SavePlan {
  const want = normalizeSelection(desired, grades);
  const addWholeGrades = want.wholeGradeIds.filter((id) => !current.wholeGradeIds.includes(id));
  const removeWholeGrades = current.wholeGradeIds.filter((id) => !want.wholeGradeIds.includes(id));
  const absorbed = new Set(grades.filter((g) => addWholeGrades.includes(g.id)).flatMap((g) => g.streams.map((s) => s.id)));
  const remaining = sorted(current.streamIds.filter((id) => !absorbed.has(id)));
  return { addWholeGrades, removeWholeGrades, replaceStreams: remaining.join() === sorted(want.streamIds).join() ? null : [...want.streamIds] };
}

export const planIsEmpty = (plan: SavePlan) => plan.addWholeGrades.length === 0 && plan.removeWholeGrades.length === 0 && plan.replaceStreams === null;

export interface EligibilityWriteApi {
  addGrade(linkId: string, gradeId: string): Promise<unknown>;
  removeGrade(linkId: string, gradeId: string): Promise<unknown>;
  replaceStreams(linkId: string, body: { academicYearId: string; streamIds: string[] }): Promise<unknown>;
}

/** Thrown when a step fails: what was already saved (in words) and the error of the failing step. */
export class EligibilitySaveError extends Error {
  constructor(
    readonly error: unknown,
    readonly saved: string[],
    readonly failedStep: string,
  ) {
    super(failedStep);
    this.name = "EligibilitySaveError";
  }
}

/** Runs a plan step by step. Stops at the first failure (later steps depend on earlier ones) and reports what had been saved. */
export async function runSave(api: EligibilityWriteApi, linkId: string, yearId: string, plan: SavePlan, grades: readonly EligibilityGrade[]): Promise<void> {
  const gradeName = (id: string) => grades.find((g) => g.id === id)?.name ?? "a grade";
  const streamLabel = (id: string) => {
    const grade = grades.find((g) => g.streams.some((s) => s.id === id));
    return grade ? `${grade.name} ${grade.streams.find((s) => s.id === id)!.name}` : "a stream";
  };
  const saved: string[] = [];
  const step = async (label: string, done: string, run: () => Promise<unknown>) => {
    try {
      await run();
      saved.push(done);
    } catch (error) {
      throw new EligibilitySaveError(error, saved, label);
    }
  };
  for (const id of plan.addWholeGrades) await step(`Adding all of ${gradeName(id)}`, `all of ${gradeName(id)} added`, () => api.addGrade(linkId, id));
  for (const id of plan.removeWholeGrades) await step(`Removing all of ${gradeName(id)}`, `all of ${gradeName(id)} removed`, () => api.removeGrade(linkId, id));
  if (plan.replaceStreams !== null) {
    const streamIds = plan.replaceStreams;
    await step(
      "Saving the stream choices",
      streamIds.length === 0 ? "stream choices cleared" : `streams saved (${streamIds.map(streamLabel).join(", ")})`,
      () => api.replaceStreams(linkId, { academicYearId: yearId, streamIds }),
    );
  }
}

// ------------------------------------------------------------------ describing

export interface EligibilityLine {
  gradeId: string;
  gradeName: string;
  /** "All sections" (unstreamed grade) or "All streams" for a whole grade; otherwise the selected stream names. */
  detail: string;
  whole: boolean;
}

/** Per-grade description in grade order, e.g. "Grade 6 · All sections", "Class 11 · Commerce". Only grades of this year that are eligible. */
export function describeSelection(selection: Selection, grades: readonly EligibilityGrade[]): EligibilityLine[] {
  const out: EligibilityLine[] = [];
  for (const grade of sortGrades(grades)) {
    const state = gradeState(grade, selection);
    if (state.kind === "whole") out.push({ gradeId: grade.id, gradeName: grade.name, detail: grade.streams.length > 0 ? "All streams" : "All sections", whole: true });
    else if (state.kind === "streams")
      out.push({ gradeId: grade.id, gradeName: grade.name, detail: grade.streams.filter((s) => state.streamIds.includes(s.id)).map((s) => s.name).join(", "), whole: false });
  }
  return out;
}

export function eligibilitySummaryText(scope: GradeScope, selection: Selection, grades: readonly EligibilityGrade[]): string {
  if (scope === "ALL_GRADES") return "All grades";
  const lines = describeSelection(selection, grades);
  return lines.length === 0 ? "Not eligible for any grade yet" : lines.map((l) => `${l.gradeName}: ${l.detail}`).join("; ");
}

// ------------------------------------------------------------------ checking a section

/**
 * Whether a link may teach a section of (gradeId, streamId) in `yearId`, from the data the pin picker already has: the link (gradeScope and
 * `streamEligibility`) and its whole-grade rows (GET /teacher-subjects/:id/grades, every year).
 */
export function isEligibleForSection(
  link: Pick<TeacherSubjectLink, "gradeScope" | "streamEligibility">,
  gradeRows: readonly GradeEligibility[] | undefined,
  yearId: string,
  gradeId: string,
  streamId: string | null,
): boolean {
  if (link.gradeScope === "ALL_GRADES") return true;
  if ((gradeRows ?? []).some((row) => row.gradeId === gradeId && row.grade.academicYearId === yearId)) return true;
  return streamId !== null && (link.streamEligibility ?? []).some((s) => s.streamId === streamId && s.academicYearId === yearId);
}
