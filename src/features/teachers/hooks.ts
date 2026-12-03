"use client";

import { useMutation, useQueries, useQuery, useQueryClient, type QueryClient } from "@tanstack/react-query";
import { assignmentsApi, curriculumApi, subjectsApi, teacherSubjectsApi, teacherWorkloadsApi, teachersApi } from "@/lib/api/endpoints";
import type { CreateTeacherBody, CreateTeacherSubjectBody, SetMaxWeeklyPeriodsBody, TeacherSubjectLink, UpdateTeacherBody, UpdateTeacherSubjectBody } from "@/lib/api/types";
import { qk } from "@/lib/query/keys";
import { runSave, sortGrades, type EligibilityGrade, type SavePlan } from "./eligibility";

/** Local keys, nested under the shared prefixes so the documented invalidations cover them. */
export const teacherKeys = {
  yearAssignments: (yearId: string, teacherId: string) => [...qk.assignments(yearId), { teacherId }] as const,
};

/** Generation input changed: readiness, curriculum summary and version staleness must be re-read. */
export function invalidateGenerationInput(client: QueryClient, yearId: string) {
  return Promise.all([
    client.invalidateQueries({ queryKey: qk.feasibility(yearId) }),
    client.invalidateQueries({ queryKey: qk.curriculum(yearId) }),
    client.invalidateQueries({ queryKey: ["versions", yearId] }),
  ]);
}

export function useTeachers() {
  return useQuery({ queryKey: qk.teachers(), queryFn: () => teachersApi.list() });
}

export function useTeacher(id: string) {
  return useQuery({ queryKey: qk.teacher(id), queryFn: () => teachersApi.get(id) });
}

export function useTeacherLinks(teacherId: string | null) {
  return useQuery({
    queryKey: qk.teacherLinks(teacherId ?? ""),
    queryFn: () => teachersApi.subjects(teacherId ?? ""),
    enabled: Boolean(teacherId),
  });
}

/** GET /teacher-subjects/:id/eligibility for each link (whole grades + streams, every year; filter with selectionForYear). */
export function useLinkEligibility(links: readonly Pick<TeacherSubjectLink, "id">[] | undefined, enabled = true) {
  const list = links ?? [];
  return useQueries({
    queries: list.map((link) => ({ queryKey: qk.linkEligibility(link.id), queryFn: () => teacherSubjectsApi.eligibility(link.id), enabled })),
    combine: (results) => ({
      byLink: new Map(list.map((link, index) => [link.id, results[index]?.data])),
      errorByLink: new Map(list.map((link, index) => [link.id, results[index]?.error ?? null])),
      pending: results.some((r) => r.isPending),
      error: results.find((r) => r.error)?.error ?? null,
      refetch: () => Promise.all(results.map((r) => r.refetch())),
    }),
  });
}

/** Grades of a year WITH their streams (from the curriculum overview), for the eligibility editor. */
export function useEligibilityGrades(yearId: string) {
  return useQuery({
    queryKey: qk.curriculum(yearId),
    queryFn: () => curriculumApi.overview(yearId),
    select: (overview): EligibilityGrade[] =>
      sortGrades(overview.grades.map((g) => ({ id: g.id, name: g.name, displayOrder: g.displayOrder, streams: [...g.streams].sort((a, b) => a.name.localeCompare(b.name)).map((s) => ({ id: s.id, name: s.name, code: s.code })) }))),
  });
}

/**
 * Saves one link's eligibility for one year (whole grades + streams) with the plan of eligibility.ts. Whatever happens, the link's data is
 * refetched afterwards, so the editor always shows the server's state (also after a partial failure).
 */
export function useSaveEligibility(yearId: string, teacherId: string) {
  const client = useQueryClient();
  return useMutation({
    mutationFn: ({ linkId, plan, grades }: { linkId: string; plan: SavePlan; grades: readonly EligibilityGrade[] }) => runSave(teacherSubjectsApi, linkId, yearId, plan, grades),
    onSettled: (_d, _e, { linkId }) =>
      Promise.all([
        client.invalidateQueries({ queryKey: qk.linkEligibility(linkId) }),
        client.invalidateQueries({ queryKey: qk.linkGrades(linkId) }),
        client.invalidateQueries({ queryKey: qk.teacherLinks(teacherId) }),
        client.invalidateQueries({ queryKey: qk.teachers() }),
        invalidateGenerationInput(client, yearId),
      ]),
  });
}

export function useSubjects() {
  return useQuery({ queryKey: qk.subjects(), queryFn: () => subjectsApi.list() });
}

export function useTeacherYearAssignments(yearId: string, teacherId: string) {
  return useQuery({
    queryKey: teacherKeys.yearAssignments(yearId, teacherId),
    queryFn: () => assignmentsApi.list({ academicYearId: yearId, teacherId }),
  });
}

// ------------------------------------------------------------------ writes

/** After any teacher write: every teacher query (list, detail, links) and assignments (they embed the teacher). */
async function afterTeacherWrite(client: QueryClient, yearId: string, affectsGeneration: boolean) {
  await Promise.all([
    client.invalidateQueries({ queryKey: qk.teachers() }),
    client.invalidateQueries({ queryKey: qk.assignments(yearId) }),
    affectsGeneration ? invalidateGenerationInput(client, yearId) : Promise.resolve(),
  ]);
}

export function useCreateTeacher(yearId: string) {
  const client = useQueryClient();
  return useMutation({
    mutationFn: (body: CreateTeacherBody) => teachersApi.create(body),
    onSettled: () => afterTeacherWrite(client, yearId, false),
  });
}

export function useCreateTeachers(yearId: string) {
  const client = useQueryClient();
  return useMutation({
    mutationFn: ({ rows, key }: { rows: CreateTeacherBody[]; key: string }) => teachersApi.createMany(rows, key),
    onSettled: () => afterTeacherWrite(client, yearId, false),
  });
}

export function useUpdateTeacher(yearId: string) {
  const client = useQueryClient();
  return useMutation({
    mutationFn: ({ id, body }: { id: string; body: UpdateTeacherBody }) => teachersApi.update(id, body),
    onSettled: (_data, _error, { body }) => afterTeacherWrite(client, yearId, body.isActive !== undefined),
  });
}

export function useDeleteTeacher(yearId: string) {
  const client = useQueryClient();
  return useMutation({
    mutationFn: (id: string) => teachersApi.remove(id),
    onSuccess: (_data, id) => {
      client.removeQueries({ queryKey: qk.teacher(id), exact: true });
    },
    onSettled: () => afterTeacherWrite(client, yearId, true),
  });
}

async function afterLinkWrite(client: QueryClient, yearId: string, teacherId: string, linkId?: string) {
  await Promise.all([
    client.invalidateQueries({ queryKey: qk.teacherLinks(teacherId) }),
    client.invalidateQueries({ queryKey: qk.teachers() }),
    linkId ? client.invalidateQueries({ queryKey: qk.linkGrades(linkId) }) : Promise.resolve(),
    linkId ? client.invalidateQueries({ queryKey: qk.linkEligibility(linkId) }) : Promise.resolve(),
    invalidateGenerationInput(client, yearId),
  ]);
}

export function useLinkSubject(yearId: string, teacherId: string) {
  const client = useQueryClient();
  return useMutation({
    mutationFn: (body: CreateTeacherSubjectBody) => teachersApi.linkSubject(teacherId, body),
    onSettled: () => afterLinkWrite(client, yearId, teacherId),
  });
}

export function useUpdateLink(yearId: string, teacherId: string) {
  const client = useQueryClient();
  return useMutation({
    mutationFn: ({ linkId, body }: { linkId: string; body: UpdateTeacherSubjectBody }) => teacherSubjectsApi.update(linkId, body),
    onSettled: (_d, _e, { linkId }) => afterLinkWrite(client, yearId, teacherId, linkId),
  });
}

export function useRemoveLink(yearId: string, teacherId: string) {
  const client = useQueryClient();
  return useMutation({
    mutationFn: (linkId: string) => teacherSubjectsApi.remove(linkId),
    onSettled: (_d, _e, linkId) => afterLinkWrite(client, yearId, teacherId, linkId),
  });
}

// ------------------------------------------------------------------ workload capacity (backend figures only)

/** Maximum, assigned and available weekly periods of every teacher in a year (GET /teacher-workloads). */
export function useTeacherWorkloads(yearId: string) {
  return useQuery({ queryKey: qk.teacherWorkloads(yearId), queryFn: () => teacherWorkloadsApi.list(yearId) });
}

/** One teacher's workload in a year (GET /teachers/:id/workload). */
export function useTeacherWorkload(yearId: string, teacherId: string | null) {
  return useQuery({ queryKey: qk.teacherWorkload(yearId, teacherId ?? ""), queryFn: () => teachersApi.workload(teacherId ?? "", yearId), enabled: Boolean(teacherId) });
}

/** Refreshes every workload figure, the readiness report and the generation inputs from the backend. */
export function useRefreshWorkload(yearId: string) {
  const client = useQueryClient();
  return () =>
    Promise.all([
      client.invalidateQueries({ queryKey: ["teacher-workloads"] }),
      client.invalidateQueries({ queryKey: qk.teachers() }),
      invalidateGenerationInput(client, yearId),
    ]).then(() => undefined);
}

/**
 * Sets or clears a teacher's maximum weekly periods. Afterwards (success or not) everything is refreshed from the backend, unless
 * `deferRefresh` is set: then the caller refreshes ONCE after several saves (useRefreshWorkload), so the readiness check (rate-limited by
 * the backend) is not re-run per teacher. Nothing is assigned or changed in any timetable.
 */
export function useSetMaxWeeklyPeriods(yearId: string, { deferRefresh = false }: { deferRefresh?: boolean } = {}) {
  const refresh = useRefreshWorkload(yearId);
  return useMutation({
    mutationFn: ({ teacherId, body }: { teacherId: string; body: SetMaxWeeklyPeriodsBody }) => teachersApi.setMaxWeeklyPeriods(teacherId, body, yearId),
    onSettled: () => (deferRefresh ? undefined : refresh()),
  });
}
