"use client";

/**
 * The results report of the teacher import, generated in the browser (the template is in template.ts). Both contain
 * only the administrator's own school data. Cell values are written as text (never as formulas).
 */
import * as XLSX from "xlsx";
import { missingSteps, rowOutcome, type RunState } from "./execute";
import type { DraftRow, ImportContext } from "./mapping";
import type { Issue } from "./validate";

function textSheet(rows: (string | number)[][], widths: number[]): XLSX.WorkSheet {
  const sheet = XLSX.utils.aoa_to_sheet(rows.map((row) => row.map((value) => (typeof value === "number" ? value : String(value)))));
  sheet["!cols"] = widths.map((wch) => ({ wch }));
  return sheet;
}

export function resultsWorkbook(run: RunState, rows: DraftRow[], issues: Map<string, Issue[]>, ctx: ImportContext): Uint8Array {
  const header = ["Source row", "Teacher name", "Employee code", "Result", "Subjects", "Details"];
  const out: (string | number)[][] = [header];
  const planned = new Map(run.rows.map((r) => [r.plan.rowId, r]));
  for (const row of rows) {
    const runRow = planned.get(row.id);
    if (runRow) {
      const outcome = rowOutcome(runRow);
      const subjects = runRow.links
        .map((l) => `${l.subjectLabel}${l.type === "PRIMARY" ? " (primary)" : ""}: ${linkTargets(l)}`)
        .join("; ");
      const details =
        outcome === "failed"
          ? runRow.create.error ?? "Not created"
          : outcome === "incomplete"
            ? `Created, but incomplete: ${missingSteps(runRow).join("; ")}`
            : outcome === "pending"
              ? "Not attempted"
              : runRow.plan.warnings.join(" ");
      out.push([row.line, runRow.plan.name, runRow.plan.employeeCode ?? "", OUTCOME_LABEL[outcome], subjects, details]);
    } else {
      const reasons = row.skipped ? ["Skipped by the administrator"] : (issues.get(row.id) ?? []).filter((i) => i.level === "error" || i.level === "review").map((i) => i.message);
      out.push([row.line, row.name, row.employeeCode, "Skipped", "", reasons.join(" ")]);
    }
  }
  const book = XLSX.utils.book_new();
  XLSX.utils.book_append_sheet(book, textSheet(out, [10, 28, 16, 12, 60, 80]), "Results");
  XLSX.utils.book_append_sheet(book, textSheet([["Academic year", ctx.yearName], ["Generated", new Date().toISOString()]], [16, 30]), "About");
  return XLSX.write(book, { type: "array", bookType: "xlsx" }) as Uint8Array;
}

export const linkTargets = (l: { gradeScope: string; grades: { label: string }[]; streams: { label: string }[] }) =>
  l.gradeScope === "ALL_GRADES" ? "all grades" : [...l.grades.map((g) => `all of ${g.label}`), ...l.streams.map((s) => s.label)].join(", ") || "no grades";

export const OUTCOME_LABEL = { imported: "Imported", incomplete: "Incomplete", failed: "Failed", pending: "Not attempted" } as const;

export function saveFile(bytes: Uint8Array, filename: string) {
  const blob = new Blob([bytes as BlobPart], { type: "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet" });
  const url = URL.createObjectURL(blob);
  const link = document.createElement("a");
  link.href = url;
  link.download = filename;
  document.body.append(link);
  link.click();
  link.remove();
  setTimeout(() => URL.revokeObjectURL(url), 10_000);
}
