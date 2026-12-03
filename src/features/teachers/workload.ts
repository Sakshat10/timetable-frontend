/**
 * Teacher workload capacity (pure). Every figure (maximum, assigned, available, totals) comes from the backend
 * (GET /teachers/:id/workload, GET /teacher-workloads); this module only validates what the administrator types and words the result.
 */
import type { TeacherWorkload } from "@/lib/api/types";

export type MaxInput = { ok: true; value: number | null } | { ok: false; error: string };

/**
 * The maximum weekly periods typed by the administrator. Blank = the system default (null). Otherwise a whole number 1..hardMax.
 * Going below the periods the teacher is already assigned is refused by the server (409), so it is said here first.
 */
export function parseMaxInput(text: string, limits: { hardMax: number; assigned?: number | null }): MaxInput {
  const trimmed = text.trim();
  if (trimmed === "") return { ok: true, value: null };
  if (!/^\d+$/.test(trimmed)) return { ok: false, error: `Enter a whole number of periods, from 1 to ${limits.hardMax}.` };
  const value = Number(trimmed);
  if (value < 1 || value > limits.hardMax) return { ok: false, error: `Enter a number from 1 to ${limits.hardMax} (${limits.hardMax} is the most the timetable allows).` };
  if (limits.assigned != null && value < limits.assigned)
    return { ok: false, error: `This teacher already has ${limits.assigned} assigned periods a week. Choose at least ${limits.assigned}, or change their assignments first.` };
  return { ok: true, value };
}

/** The value shown in an input for a workload: the configured maximum, or blank when the default applies. */
export const maxInputValue = (workload: Pick<TeacherWorkload, "configuredMaxWeeklyPeriods"> | undefined) =>
  workload?.configuredMaxWeeklyPeriods == null ? "" : String(workload.configuredMaxWeeklyPeriods);

/** Whether the typed value differs from what is stored (blank and "the default" are the same thing). */
export function maxChanged(text: string, workload: Pick<TeacherWorkload, "configuredMaxWeeklyPeriods">): boolean {
  const trimmed = text.trim();
  const current = workload.configuredMaxWeeklyPeriods;
  return trimmed === "" ? current !== null : current === null || Number(trimmed) !== current;
}

/** A note when the school's week is shorter than the maximum (the usable capacity is then the week). */
export function weekLimitNote(workload: Pick<TeacherWorkload, "maxWeeklyPeriods" | "weeklySlots">): string | null {
  return workload.weeklySlots !== null && workload.weeklySlots < workload.maxWeeklyPeriods
    ? `The school week has ${workload.weeklySlots} periods, so at most ${workload.weeklySlots} of the ${workload.maxWeeklyPeriods} can be used.`
    : null;
}
