"use client";

import { useMemo } from "react";
import { useQueryClient } from "@tanstack/react-query";
import { teacherSubjectsApi, teachersApi } from "@/lib/api/endpoints";
import { qk } from "@/lib/query/keys";
import { useCurriculumOverview } from "@/features/curriculum/hooks";
import { useSubjects, useTeachers, invalidateGenerationInput } from "@/features/teachers/hooks";
import type { ImportContext } from "./mapping";
import type { ImportApi } from "./execute";

/** The school data the import is matched and validated against: subjects, this year's grades (with streams), existing teachers. */
export function useImportContext(year: { id: string; name: string; status: string }) {
  const subjects = useSubjects();
  const teachers = useTeachers();
  const overview = useCurriculumOverview(year.id);
  const queries = [subjects, teachers, overview];
  const context = useMemo<ImportContext | null>(() => {
    if (!subjects.data || !teachers.data || !overview.data) return null;
    return {
      yearId: year.id,
      subjects: subjects.data.map((s) => ({ id: s.id, name: s.name, code: s.code })),
      grades: overview.data.grades.map((g) => ({ id: g.id, name: g.name, displayOrder: g.displayOrder, streams: g.streams.map((s) => ({ id: s.id, name: s.name, code: s.code })) })),
      existing: teachers.data.map((t) => ({ id: t.id, name: t.name, employeeCode: t.employeeCode ?? null })),
      yearName: year.name,
      yearIsDraft: year.status === "DRAFT",
    };
  }, [subjects.data, teachers.data, overview.data, year.id, year.name, year.status]);
  return {
    context,
    isLoading: queries.some((q) => q.isPending),
    error: queries.find((q) => q.isError)?.error ?? null,
    retry: () => queries.forEach((q) => void q.refetch()),
  };
}

/** The existing endpoints, all scoped by the server to the signed-in administrator's school. */
export const importApi: ImportApi = {
  createTeachers: (body, key) => teachersApi.createMany(body, key),
  linkSubject: (teacherId, body) => teachersApi.linkSubject(teacherId, body),
  listLinks: async (teacherId) => (await teachersApi.subjects(teacherId)).map((l) => ({ id: l.id, subjectId: l.subjectId })),
  addGrade: (linkId, gradeId) => teacherSubjectsApi.addGrade(linkId, gradeId),
  listGrades: async (linkId) => (await teacherSubjectsApi.grades(linkId)).map((g) => ({ gradeId: g.gradeId })),
  addStream: (linkId, streamId) => teacherSubjectsApi.addStream(linkId, streamId),
  listStreams: async (linkId) => (await teacherSubjectsApi.streams(linkId)).map((s) => ({ streamId: s.streamId })),
  deactivate: (teacherId) => teachersApi.update(teacherId, { isActive: false }),
  isActive: async (teacherId) => (await teachersApi.get(teacherId)).isActive,
};

export function useRefreshAfterImport(yearId: string) {
  const client = useQueryClient();
  return () =>
    Promise.all([
      client.invalidateQueries({ queryKey: qk.teachers() }),
      client.invalidateQueries({ queryKey: ["teacher-links"] }),
      client.invalidateQueries({ queryKey: qk.assignments(yearId) }),
      invalidateGenerationInput(client, yearId),
    ]).then(() => undefined);
}
