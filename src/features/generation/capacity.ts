/**
 * The "not enough teacher capacity" readiness issue (ELIGIBLE_TEACHER_CAPACITY_INSUFFICIENT), read from the backend's own details (pure).
 *
 * Two shapes (timetable-feasibility.analyzer.ts):
 *  - GROUP: one grade/stream of a subject. When the subject spans several groups, the details also carry the SUBJECT-WIDE figures, where a
 *    teacher eligible in several grades is counted once (a teacher has one weekly capacity, not one per grade).
 *  - POOLED: several groups that compete for the same teachers, with the bottleneck teachers.
 * Figures are always the backend's; nothing here adds up teachers' capacity. NO_ELIGIBLE_TEACHER is a different problem and is not handled here.
 */
import { z } from "zod";
import type { Feasibility, FeasibilityIssue, SubjectCapacityRow } from "@/lib/api/types";
import { subjectCapacityRowSchema } from "@/lib/api/schemas";

export const CAPACITY_CODE = "ELIGIBLE_TEACHER_CAPACITY_INSUFFICIENT";

const teacherRef = z.looseObject({ teacherId: z.string(), name: z.string(), currentLoad: z.number(), remainingCapacity: z.number() });
const groupDetails = z.looseObject({
  kind: z.literal("GROUP"),
  unassignedPeriods: z.number(),
  remainingCapacity: z.number(),
  shortfall: z.number(),
  subjectGroups: z.number().optional(),
  subjectUnassignedPeriods: z.number().optional(),
  subjectRemainingCapacity: z.number().optional(),
  subjectShortfall: z.number().optional(),
  eligibleTeachers: z.array(teacherRef),
});
const pooledDetails = z.looseObject({
  kind: z.literal("POOLED"),
  unassignedPeriods: z.number(),
  remainingCapacity: z.number(),
  shortfall: z.number(),
  groups: z.array(z.looseObject({ grade: z.string(), subjectId: z.string(), subject: z.string(), streamId: z.string().optional() })),
  teachers: z.array(teacherRef),
});

export interface CapacityProblem {
  /** Stable across refreshes: the subject (GROUP) or the set of subjects (POOLED). Used to tell whether the problem is still there. */
  key: string;
  title: string;
  subjectIds: string[];
  /** Periods per week, from the backend. */
  required: number;
  available: number;
  shortfall: number;
  /** The figures cover several grades/streams of the subject, each eligible teacher counted once. */
  shared: boolean;
  /** The grade/stream groups concerned (labels as the backend writes them). */
  scope: string[];
  /** The teachers the backend counted as eligible for these groups, each listed ONCE (by id). */
  teachers: { teacherId: string; name: string }[];
}

const subjectOfGroupId = (id: string | null) => (id ? (id.split("|").at(-1) ?? null) : null);
const subjectNameOfLabel = (label: string) => label.split(" · ").slice(1).join(" · ").replace(/ \([^)]*\)$/, "");

export function subjectCapacityRows(report: Pick<Feasibility, "breakdown">): SubjectCapacityRow[] {
  const raw = (report.breakdown as Record<string, unknown>).subjectCapacity;
  const parsed = z.array(subjectCapacityRowSchema).safeParse(raw);
  return parsed.success ? parsed.data : [];
}

function capacityIssues(report: Pick<Feasibility, "errors">) {
  return report.errors.filter((issue) => issue.code === CAPACITY_CODE);
}

function addTeachers(into: Map<string, string>, teachers: readonly { teacherId: string; name: string }[]) {
  for (const t of teachers) if (!into.has(t.teacherId)) into.set(t.teacherId, t.name);
}

/** The capacity problem an issue belongs to, or null for any other issue (or details the backend did not send). */
export function capacityProblemFor(issue: Pick<FeasibilityIssue, "code" | "entity" | "details">, report: Pick<Feasibility, "errors" | "breakdown">): CapacityProblem | null {
  if (issue.code !== CAPACITY_CODE) return null;
  const pooled = pooledDetails.safeParse(issue.details);
  if (pooled.success) {
    const d = pooled.data;
    const subjectIds = [...new Set(d.groups.map((g) => g.subjectId))].sort();
    const subjects = [...new Set(d.groups.map((g) => g.subject))];
    const teachers = new Map<string, string>();
    addTeachers(teachers, d.teachers);
    return {
      key: `P:${subjectIds.join(",")}`,
      title: subjects.length === 1 ? `Insufficient ${subjects[0]} teacher capacity` : `Insufficient teacher capacity: ${subjects.join(", ")}`,
      subjectIds,
      required: d.unassignedPeriods,
      available: d.remainingCapacity,
      shortfall: d.shortfall,
      shared: true,
      scope: issue.entity.label.split(", "),
      teachers: [...teachers].map(([teacherId, name]) => ({ teacherId, name })),
    };
  }
  const group = groupDetails.safeParse(issue.details);
  const subjectId = subjectOfGroupId(issue.entity.id);
  if (!group.success || !subjectId) return null;
  const d = group.data;
  // Every capacity issue of the same subject (the other grades/streams): one problem, each teacher listed once.
  const related = capacityIssues(report).filter((other) => {
    const g = groupDetails.safeParse(other.details);
    return g.success && subjectOfGroupId(other.entity.id) === subjectId;
  });
  const teachers = new Map<string, string>();
  for (const other of related) {
    const g = groupDetails.safeParse(other.details);
    if (g.success) addTeachers(teachers, g.data.eligibleTeachers);
  }
  const row = subjectCapacityRows(report).find((r) => r.subjectId === subjectId);
  const subjectName = row?.subjectName ?? subjectNameOfLabel(issue.entity.label);
  const shared = (d.subjectGroups ?? 1) > 1 && d.subjectUnassignedPeriods !== undefined && d.subjectRemainingCapacity !== undefined;
  return {
    key: `G:${subjectId}`,
    title: `Insufficient ${subjectName} teacher capacity`,
    subjectIds: [subjectId],
    required: shared ? d.subjectUnassignedPeriods! : d.unassignedPeriods,
    available: shared ? d.subjectRemainingCapacity! : d.remainingCapacity,
    shortfall: shared ? (d.subjectShortfall ?? Math.max(0, d.subjectUnassignedPeriods! - d.subjectRemainingCapacity!)) : d.shortfall,
    shared,
    scope: related.map((r) => r.entity.label),
    teachers: [...teachers].map(([teacherId, name]) => ({ teacherId, name })),
  };
}

/**
 * The problem in a fresh report, or null when the backend reports no capacity shortage for any of its subjects: only then is it resolved.
 * The shape can change after a change of capacity: when every grade fits on its own but the grades still compete for the same teachers,
 * the per-grade (GROUP) issues are replaced by one POOLED issue. That is still the same shortage, so it is matched by SUBJECT, not by key.
 */
export function findProblem(report: Pick<Feasibility, "errors" | "breakdown">, previous: Pick<CapacityProblem, "key" | "subjectIds">): CapacityProblem | null {
  const problems = capacityIssues(report)
    .map((issue) => capacityProblemFor(issue, report))
    .filter((p): p is CapacityProblem => p !== null);
  return problems.find((p) => p.key === previous.key) ?? problems.find((p) => p.subjectIds.some((id) => previous.subjectIds.includes(id))) ?? null;
}
