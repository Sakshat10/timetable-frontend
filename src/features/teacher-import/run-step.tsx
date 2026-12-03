"use client";

import Link from "next/link";
import { useEffect, useMemo, useRef, useState } from "react";
import { CheckCircle2, FileSpreadsheet, Loader2, RefreshCw, Upload, XCircle } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Progress } from "@/components/ui/progress";
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table";
import { Panel } from "@/components/shared/stat-card";
import { StatusBadge } from "@/components/shared/status-badge";
import { useYear } from "@/features/academic-years/year-context";
import { notifySuccess } from "@/lib/notify";
import { plural } from "@/lib/format";
import { canRetry, missingSteps, rowOutcome, runImport, summariseRun, type RowOutcome, type RunState } from "./execute";
import type { DraftRow, ImportContext } from "./mapping";
import { linkTargets, OUTCOME_LABEL, resultsWorkbook, saveFile } from "./report";
import { summarise, validateRows } from "./validate";
import { importApi, useRefreshAfterImport } from "./use-import";
import { useLeaveGuard } from "./review-step";
import type { LoadedFile } from "./import-page";

const OUTCOME_TONE: Record<RowOutcome, "success" | "warning" | "danger" | "neutral"> = { imported: "success", incomplete: "warning", failed: "danger", pending: "neutral" };

export function RunStep({ file, rows, initial, context, onRestart }: { file: LoadedFile; rows: DraftRow[]; initial: RunState; context: ImportContext; onRestart: () => void }) {
  const { year, basePath } = useYear();
  const refresh = useRefreshAfterImport(year.id);
  const state = useRef<RunState>(initial);
  const [snapshot, setSnapshot] = useState<RunState>(initial);
  const started = useRef(false);
  const issues = useMemo(() => validateRows(rows, context), [rows, context]);
  const review = summarise(rows, issues);
  const summary = summariseRun(snapshot);
  const totalSteps = snapshot.rows.reduce((n, r) => n + 1 + r.links.reduce((m, l) => m + 1 + l.grades.length + l.streams.length, 0) + (r.deactivate ? 1 : 0), 0);
  const doneSteps = snapshot.rows.reduce(
    (n, r) => n + (r.teacherId ? 1 : 0) + r.links.reduce((m, l) => m + (l.state === "done" ? 1 : 0) + l.grades.filter((g) => g.state === "done").length + l.streams.filter((x) => x.state === "done").length, 0) + (r.deactivate?.state === "done" ? 1 : 0),
    0,
  );
  useLeaveGuard(snapshot.running);

  async function go() {
    await runImport(state.current, importApi, setSnapshot);
    await refresh();
    const s = summariseRun(state.current);
    if (s.imported > 0) notifySuccess(`${plural(s.imported, "teacher")} imported`, s.failed + s.incomplete > 0 ? "Some rows need attention: see the summary." : undefined);
  }

  useEffect(() => {
    if (started.current) return;
    started.current = true;
    void go();
    // eslint-disable-next-line react-hooks/exhaustive-deps -- runs once, on entering the step
  }, []);

  const attention = snapshot.rows.filter((r) => {
    const o = rowOutcome(r, snapshot.running);
    return o === "failed" || o === "incomplete" || (o === "pending" && !snapshot.running);
  });

  return (
    <div className="space-y-5">
      <Panel className="space-y-4">
        <div className="flex flex-wrap items-center justify-between gap-3">
          <div className="flex items-center gap-2.5">
            {snapshot.running ? <Loader2 className="size-5 animate-spin text-primary" aria-hidden /> : summary.failed + summary.incomplete === 0 ? <CheckCircle2 className="size-5 text-success" aria-hidden /> : <XCircle className="size-5 text-warning" aria-hidden />}
            <h2 className="text-base font-semibold text-foreground" aria-live="polite">
              {snapshot.running ? "Importing teachers…" : summary.failed + summary.incomplete === 0 ? "Import complete" : "Import finished with problems"}
            </h2>
          </div>
          <span className="text-sm text-muted-foreground tabular">{file.name}</span>
        </div>
        <Progress value={totalSteps === 0 ? 100 : Math.round((doneSteps / totalSteps) * 100)} aria-label="Import progress" />
        {snapshot.running ? <p className="text-sm text-muted-foreground">Keep this page open until the import finishes.</p> : null}
        {snapshot.stopped ? (
          <p role="alert" className="rounded-lg border border-warning/30 bg-warning-muted px-3 py-2 text-sm text-warning-foreground">
            <span className="font-semibold">The import stopped. </span>
            {snapshot.stopped.message}
          </p>
        ) : null}
      </Panel>

      <dl className="grid grid-cols-2 gap-3 sm:grid-cols-3 lg:grid-cols-6" aria-label="Import summary">
        <Stat label="Records detected" value={review.total} />
        <Stat label="Imported" value={summary.imported} tone="success" />
        <Stat label="Incomplete" value={summary.incomplete} tone={summary.incomplete > 0 ? "warning" : undefined} />
        <Stat label="Failed" value={summary.failed} tone={summary.failed > 0 ? "danger" : undefined} />
        <Stat label="Skipped" value={review.total - snapshot.rows.length} />
        {summary.pending > 0 && !snapshot.running ? <Stat label="Not attempted" value={summary.pending} tone="warning" /> : null}
        <Stat label="Warnings" value={snapshot.rows.reduce((n, r) => n + r.plan.warnings.length, 0)} />
      </dl>

      {!snapshot.running && attention.length > 0 ? (
        <Panel className="space-y-3">
          <div className="flex flex-wrap items-start justify-between gap-3">
            <div className="space-y-1">
              <h3 className="text-sm font-semibold text-foreground">Needs attention</h3>
              <p className="text-sm text-muted-foreground">
                Retrying is safe: teachers that were already created are not created again, anything whose answer was lost is checked on the server first, and subjects, grades and streams that are already there are kept and skipped.
                {summary.incomplete > 0 ? " An incomplete teacher exists but is missing some eligibility: retry, or open the teacher to add it by hand." : ""}
              </p>
            </div>
            {canRetry(snapshot) ? (
              <Button onClick={() => void go()}>
                <RefreshCw /> Retry {plural(attention.filter((r) => rowOutcome(r) !== "failed" || !r.create.permanent).length, "row")}
              </Button>
            ) : null}
          </div>
          <ul className="divide-y rounded-lg border" aria-label="Rows that need attention">
            {attention.map((r) => (
              <li key={r.plan.rowId} className="flex flex-wrap items-start justify-between gap-2 px-3 py-2.5 text-sm">
                <div className="min-w-0 space-y-1">
                  <p className="font-medium text-foreground">
                    Row {r.plan.line} · {r.plan.name} <StatusBadge tone={OUTCOME_TONE[rowOutcome(r, snapshot.running)]}>{OUTCOME_LABEL[rowOutcome(r, snapshot.running)]}</StatusBadge>
                  </p>
                  <ul className="list-disc space-y-0.5 pl-4 text-xs text-muted-foreground">
                    {r.teacherId ? missingSteps(r).map((m) => <li key={m}>{m}</li>) : <li>{r.create.error ?? "Not attempted: the import stopped before this teacher was created."}</li>}
                  </ul>
                </div>
                {r.teacherId ? (
                  <Button asChild variant="outline" size="sm">
                    <Link href={`${basePath}/teachers/${r.teacherId}`}>Open teacher</Link>
                  </Button>
                ) : null}
              </li>
            ))}
          </ul>
        </Panel>
      ) : null}

      <div className="rounded-xl border bg-surface shadow-card">
        <Table aria-label="Import results">
          <TableHeader>
            <TableRow>
              <TableHead className="w-12 text-right">Row</TableHead>
              <TableHead>Teacher</TableHead>
              <TableHead className="hidden sm:table-cell">Subjects and grades</TableHead>
              <TableHead>Result</TableHead>
            </TableRow>
          </TableHeader>
          <TableBody>
            {snapshot.rows.map((r) => {
              const outcome = rowOutcome(r, snapshot.running);
              return (
                <TableRow key={r.plan.rowId}>
                  <TableCell className="text-right align-top text-xs text-muted-foreground tabular">{r.plan.line}</TableCell>
                  <TableCell className="align-top whitespace-normal">
                    {r.teacherId && outcome !== "pending" ? (
                      <Link href={`${basePath}/teachers/${r.teacherId}`} className="font-medium text-foreground hover:text-primary hover:underline">
                        {r.plan.name}
                      </Link>
                    ) : (
                      <span className="font-medium text-foreground">{r.plan.name}</span>
                    )}
                    {r.plan.employeeCode ? <span className="block font-mono text-xs text-muted-foreground">{r.plan.employeeCode}</span> : null}
                  </TableCell>
                  <TableCell className="hidden align-top text-xs whitespace-normal text-muted-foreground sm:table-cell">
                    {r.links.length === 0
                      ? "No subjects"
                      : r.links.map((l) => `${l.subjectLabel.replace(/ \(.*\)$/, "")}: ${linkTargets(l)}`).join(" · ")}
                  </TableCell>
                  <TableCell className="align-top">
                    {outcome === "pending" && snapshot.running ? (
                      <span className="inline-flex items-center gap-1.5 text-xs text-muted-foreground">
                        <Loader2 className="size-3.5 animate-spin" aria-hidden /> Working
                      </span>
                    ) : (
                      <StatusBadge tone={OUTCOME_TONE[outcome]}>{OUTCOME_LABEL[outcome]}</StatusBadge>
                    )}
                  </TableCell>
                </TableRow>
              );
            })}
          </TableBody>
        </Table>
      </div>

      {!snapshot.running ? (
        <div className="flex flex-wrap justify-end gap-2">
          <Button variant="outline" onClick={() => saveFile(resultsWorkbook(snapshot, rows, issues, context), `teacher-import-results-${new Date().toISOString().slice(0, 10)}.xlsx`)}>
            <FileSpreadsheet /> Download results
          </Button>
          <Button variant="outline" onClick={onRestart}>
            <Upload /> Import another file
          </Button>
          <Button asChild>
            <Link href={`${basePath}/teachers`}>Go to Teachers</Link>
          </Button>
        </div>
      ) : null}
    </div>
  );
}

function Stat({ label, value, tone }: { label: string; value: number; tone?: "success" | "warning" | "danger" }) {
  return (
    <div className="rounded-xl border bg-surface px-4 py-3 shadow-card">
      <dt className="text-xs font-medium text-muted-foreground">{label}</dt>
      <dd className={tone === "success" ? "text-2xl font-semibold text-success tabular" : tone === "warning" ? "text-2xl font-semibold text-warning-foreground tabular" : tone === "danger" ? "text-2xl font-semibold text-destructive tabular" : "text-2xl font-semibold text-foreground tabular"}>{value}</dd>
    </div>
  );
}
