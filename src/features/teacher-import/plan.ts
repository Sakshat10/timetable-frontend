/** Reviewed draft rows → the steps the import will perform (pure). Only rows without errors or pending review are planned. */
import { effectiveMode, existingTeacherFor, normaliseCode, rowStatus, type Issue } from "./validate";
import type { DraftRow, ImportContext } from "./mapping";
import type { PlannedLink, PlannedRow } from "./execute";

export function planImport(rows: DraftRow[], issues: Map<string, Issue[]>, ctx: ImportContext): PlannedRow[] {
  const subject = (id: string) => ctx.subjects.find((s) => s.id === id);
  const grade = (id: string) => ctx.grades.find((g) => g.id === id);
  const streamLabel = (id: string) => {
    const owner = ctx.grades.find((g) => g.streams.some((s) => s.id === id));
    return owner ? `${owner.name} ${owner.streams.find((s) => s.id === id)!.name}` : id;
  };
  const out: PlannedRow[] = [];
  for (const row of rows) {
    const status = rowStatus(row, issues.get(row.id));
    if (status !== "ready" && status !== "warning") continue;
    const scope = effectiveMode(row) ?? "SELECTED_GRADES";
    const resolved = scope === "SELECTED_GRADES" ? row.grades.filter((g) => g.gradeId && !g.problem) : [];
    const wholeGradeIds = [...new Set(resolved.filter((g) => g.whole).map((g) => g.gradeId!))];
    // A stream of a grade that is also chosen whole is redundant (the backend would refuse it): the entire grade covers it.
    const streamIds = [...new Set(resolved.filter((g) => !g.whole && !wholeGradeIds.includes(g.gradeId!)).flatMap((g) => g.streamIds))];
    const links: PlannedLink[] = [];
    // A subject listed as primary and again as additional is linked once, as primary.
    const ordered = [...row.subjects].sort((a, b) => (a.type === b.type ? 0 : a.type === "PRIMARY" ? -1 : 1));
    for (const entry of ordered) {
      if (!entry.subjectId || links.some((l) => l.subjectId === entry.subjectId)) continue;
      const s = subject(entry.subjectId);
      links.push({
        subjectId: entry.subjectId,
        subjectLabel: s ? `${s.name} (${s.code})` : entry.raw,
        type: entry.type,
        gradeScope: scope,
        academicYearId: ctx.yearId,
        grades: wholeGradeIds.map((id) => ({ gradeId: id, label: grade(id)?.name ?? id })),
        streams: streamIds.map((id) => ({ streamId: id, gradeId: ctx.grades.find((g) => g.streams.some((x) => x.id === id))!.id, label: streamLabel(id) })),
      });
    }
    const code = normaliseCode(row.employeeCode);
    const existing = existingTeacherFor(row, ctx);
    out.push({
      ...(existing ? { existingTeacherId: existing.id } : {}),
      rowId: row.id,
      line: row.line,
      name: row.name.trim().replace(/\s+/g, " "),
      employeeCode: code === "" ? null : code,
      deactivate: !row.active,
      links,
      warnings: (issues.get(row.id) ?? []).filter((i) => i.level === "warning").map((i) => i.message),
    });
  }
  return out;
}
