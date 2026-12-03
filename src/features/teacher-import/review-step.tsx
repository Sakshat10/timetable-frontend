"use client";

import { useEffect, useId, useMemo, useState } from "react";
import { AlertTriangle, CheckCircle2, CircleHelp, Eye, FileSearch, Pencil, RotateCcw, Undo2, XCircle } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Checkbox } from "@/components/ui/checkbox";
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { Label } from "@/components/ui/label";
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table";
import { Panel } from "@/components/shared/stat-card";
import { ConfirmDialog } from "@/components/shared/confirm-dialog";
import { StatusBadge } from "@/components/shared/status-badge";
import { plural } from "@/lib/format";
import { cn } from "@/lib/utils";
import type { Field } from "./extract";
import { initialRun, type RunState } from "./execute";
import { planImport } from "./plan";
import type { DraftRow, ImportContext } from "./mapping";
import { effectiveMode, rowStatus, summarise, validateRows, type Issue, type RowStatus } from "./validate";
import { RowEditor } from "./row-editor";
import { FORMAT_LABEL } from "./spreadsheet";
import type { LoadedFile } from "./import-page";

type Filter = "all" | Exclude<RowStatus, "ready"> | "ready";

export const STATUS_BADGE: Record<RowStatus, { label: string; tone: "success" | "warning" | "danger" | "info" | "neutral" }> = {
  ready: { label: "Ready", tone: "success" },
  warning: { label: "Check warnings", tone: "warning" },
  review: { label: "Needs review", tone: "info" },
  error: { label: "Error", tone: "danger" },
  skipped: { label: "Skipped", tone: "neutral" },
};

export function useLeaveGuard(active: boolean) {
  useEffect(() => {
    if (!active) return;
    const handler = (event: BeforeUnloadEvent) => {
      event.preventDefault();
    };
    window.addEventListener("beforeunload", handler);
    return () => window.removeEventListener("beforeunload", handler);
  }, [active]);
}

export function ReviewStep({
  file,
  rows,
  setRows,
  context,
  onBack,
  onStart,
}: {
  file: LoadedFile;
  rows: DraftRow[];
  setRows: (update: (rows: DraftRow[]) => DraftRow[]) => void;
  context: ImportContext;
  onBack: () => void;
  onStart: (run: RunState) => void;
}) {
  const issues = useMemo(() => validateRows(rows, context), [rows, context]);
  const summary = useMemo(() => summarise(rows, issues), [rows, issues]);
  const [filter, setFilter] = useState<Filter>("all");
  const [editing, setEditing] = useState<string | null>(null);
  const [confirming, setConfirming] = useState(false);
  const [bulkConfirm, setBulkConfirm] = useState(false);
  useLeaveGuard(true);

  const visible = rows.filter((r) => filter === "all" || rowStatus(r, issues.get(r.id)) === filter);
  const update = (id: string, patch: (row: DraftRow) => DraftRow) => setRows((all) => all.map((r) => (r.id === id ? patch(r) : r)));
  const blocking = summary.errors + summary.review;
  const confirmable = rows.filter((r) => !r.skipped && r.source === "ocr" && !r.verified && r.uncertain.length === 0);
  const editingRow = rows.find((r) => r.id === editing) ?? null;
  const { extraction } = file;
  const emailIgnored = extraction.columns.email !== undefined;

  return (
    <div className="space-y-5">
      <Panel className="flex flex-wrap items-start justify-between gap-4">
        <div className="min-w-0 space-y-1">
          <p className="flex items-center gap-2 text-sm font-semibold text-foreground">
            <FileSearch className="size-4 text-primary" aria-hidden />
            <span className="truncate">{file.name}</span>
          </p>
          <p className="text-sm text-muted-foreground">
            {FORMAT_LABEL[file.kind]}
            {extraction.label ? ` · ${extraction.label}` : ""} · {plural(rows.length, "teacher row")} found
          </p>
        </div>
        <Button variant="outline" size="sm" onClick={onBack}>
          <RotateCcw /> Choose another file
        </Button>
        <div className="w-full space-y-2 text-sm">
          {extraction.kind === "ocr" ? (
            <Notice tone="info">
              This file was read by text recognition. Every row must be checked against the document and confirmed before it can be imported. Values the recogniser was unsure about are highlighted.
            </Notice>
          ) : null}
          {emailIgnored ? <Notice tone="neutral">The “{extraction.columns.email}” column is not imported: Timetable Maker doesn’t store teacher email addresses.</Notice> : null}
          {extraction.ignored.length > 0 ? <Notice tone="neutral">Columns not recognised and ignored: {extraction.ignored.join(", ")}.</Notice> : null}
          {!context.yearIsDraft ? (
            <Notice tone="warning">{context.yearName} is not a draft year, so grade eligibility for selected grades cannot be recorded here. Use All grades, or open the import from the draft year.</Notice>
          ) : null}
        </div>
      </Panel>

      <div className="flex flex-wrap items-center gap-2" role="group" aria-label="Show rows">
        <FilterButton active={filter === "all"} onClick={() => setFilter("all")} label="All" count={summary.total} />
        <FilterButton active={filter === "ready"} onClick={() => setFilter("ready")} label="Ready" count={summary.ready} tone="success" />
        <FilterButton active={filter === "warning"} onClick={() => setFilter("warning")} label="Warnings" count={summary.warnings} tone="warning" />
        <FilterButton active={filter === "review"} onClick={() => setFilter("review")} label="Needs review" count={summary.review} tone="info" />
        <FilterButton active={filter === "error"} onClick={() => setFilter("error")} label="Errors" count={summary.errors} tone="danger" />
        <FilterButton active={filter === "skipped"} onClick={() => setFilter("skipped")} label="Skipped" count={summary.skipped} />
        <div className="ms-auto flex flex-wrap gap-2">
          {confirmable.length > 0 ? (
            <Button variant="outline" size="sm" onClick={() => setBulkConfirm(true)}>
              <CheckCircle2 /> Confirm {plural(confirmable.length, "row")}…
            </Button>
          ) : null}
          {summary.errors > 0 ? (
            <Button variant="outline" size="sm" onClick={() => setRows((all) => all.map((r) => (rowStatus(r, issues.get(r.id)) === "error" ? { ...r, skipped: true } : r)))}>
              Skip {plural(summary.errors, "row")} with errors
            </Button>
          ) : null}
        </div>
      </div>

      <div className="rounded-xl border bg-surface shadow-card">
        <Table aria-label="Teachers to import">
          <TableHeader>
            <TableRow>
              <TableHead className="w-12 text-right">Row</TableHead>
              <TableHead>Teacher name</TableHead>
              <TableHead className="hidden md:table-cell">Employee code</TableHead>
              <TableHead className="hidden sm:table-cell">Subjects</TableHead>
              <TableHead className="hidden lg:table-cell">Eligibility</TableHead>
              <TableHead className="hidden lg:table-cell">Eligible grades</TableHead>
              <TableHead>Validation</TableHead>
              <TableHead className="text-right">
                <span className="sr-only">Actions</span>
              </TableHead>
            </TableRow>
          </TableHeader>
          <TableBody>
            {visible.length === 0 ? (
              <TableRow>
                <TableCell colSpan={8} className="py-8 text-center text-sm text-muted-foreground">
                  No rows to show.
                </TableCell>
              </TableRow>
            ) : (
              visible.map((row) => <PreviewRow key={row.id} row={row} issues={issues.get(row.id) ?? []} context={context} onEdit={() => setEditing(row.id)} onToggleSkip={() => update(row.id, (r) => ({ ...r, skipped: !r.skipped }))} />)
            )}
          </TableBody>
        </Table>
      </div>

      <div className="sticky bottom-0 z-10 -mx-4 flex flex-wrap items-center justify-between gap-3 border-t bg-background/95 px-4 py-3 backdrop-blur sm:mx-0 sm:rounded-xl sm:border sm:px-5">
        <p className="text-sm" aria-live="polite">
          {blocking > 0 ? (
            <span className="text-muted-foreground">
              {[summary.errors > 0 ? `fix or skip ${plural(summary.errors, "row")} with errors` : null, summary.review > 0 ? `confirm ${plural(summary.review, "row")} read by text recognition` : null]
                .filter(Boolean)
                .join(" and ")
                .replace(/^./, (c) => c.toUpperCase())}{" "}
              before importing.
            </span>
          ) : (
            <span>
              <span className="font-semibold text-foreground">{plural(summary.importable, "teacher")}</span> <span className="text-muted-foreground">ready to import</span>
              {summary.skipped > 0 ? <span className="text-muted-foreground"> · {summary.skipped} skipped</span> : null}
            </span>
          )}
        </p>
        <Button onClick={() => setConfirming(true)} disabled={blocking > 0 || summary.importable === 0}>
          Review and import
        </Button>
      </div>

      <RowEditor
        row={editingRow}
        issues={editingRow ? (issues.get(editingRow.id) ?? []) : []}
        context={context}
        onChange={(next) => update(next.id, () => next)}
        onClose={() => setEditing(null)}
      />
      <ConfirmDialog
        open={bulkConfirm}
        onOpenChange={setBulkConfirm}
        title={`Confirm ${plural(confirmable.length, "row")} read by text recognition?`}
        description="Do this only after comparing every name, code, subject and grade of these rows with the document: text recognition can misread a value even when it reports high confidence. Rows with low-confidence values are not included; confirm them one by one."
        confirmLabel={`Confirm ${plural(confirmable.length, "row")}`}
        onConfirm={async () => {
          const ids = new Set(confirmable.map((r) => r.id));
          setRows((all) => all.map((r) => (ids.has(r.id) ? { ...r, verified: true } : r)));
        }}
      />
      <ConfirmImportDialog open={confirming} onOpenChange={setConfirming} rows={rows} issues={issues} context={context} onStart={onStart} />
    </div>
  );
}

function Notice({ tone, children }: { tone: "info" | "warning" | "neutral"; children: React.ReactNode }) {
  const Icon = tone === "warning" ? AlertTriangle : tone === "info" ? Eye : CircleHelp;
  return (
    <p
      className={cn(
        "flex items-start gap-2 rounded-lg border px-3 py-2",
        tone === "warning" && "border-warning/30 bg-warning-muted text-warning-foreground",
        tone === "info" && "border-primary/20 bg-primary-soft/60 text-secondary-foreground",
        tone === "neutral" && "bg-muted/40 text-muted-foreground",
      )}
    >
      <Icon className="mt-0.5 size-4 shrink-0" aria-hidden />
      <span>{children}</span>
    </p>
  );
}

function FilterButton({ active, onClick, label, count, tone }: { active: boolean; onClick: () => void; label: string; count: number; tone?: "success" | "warning" | "danger" | "info" }) {
  return (
    <Button variant={active ? "secondary" : "ghost"} size="sm" onClick={onClick} aria-pressed={active} className={cn("gap-1.5", active && "ring-1 ring-primary/30")}>
      {label}
      <span
        className={cn(
          "rounded-full px-1.5 text-xs tabular",
          tone === "danger" && count > 0 ? "bg-destructive/10 text-destructive" : tone === "warning" && count > 0 ? "bg-warning-muted text-warning-foreground" : tone === "info" && count > 0 ? "bg-primary-soft text-primary" : "bg-muted text-muted-foreground",
        )}
      >
        {count}
      </span>
    </Button>
  );
}

/** A value read with low OCR confidence is highlighted, with its confidence, until the administrator edits or confirms it. */
export function Uncertain({ row, field, children }: { row: DraftRow; field: Field; children: React.ReactNode }) {
  if (!row.uncertain.includes(field) || row.verified) return <>{children}</>;
  const confidence = row.confidence[field];
  return (
    <span className="rounded bg-warning-muted px-1 ring-1 ring-warning/40" title={`Low confidence${confidence != null ? ` (${confidence}%)` : ""}: check against the document`}>
      {children}
      <span className="sr-only"> (low confidence{confidence != null ? `, ${confidence}%` : ""})</span>
    </span>
  );
}

function PreviewRow({ row, issues, context, onEdit, onToggleSkip }: { row: DraftRow; issues: Issue[]; context: ImportContext; onEdit: () => void; onToggleSkip: () => void }) {
  const status = rowStatus(row, issues);
  const badge = STATUS_BADGE[status];
  const blocking = issues.filter((i) => i.level === "error" || i.level === "review");
  const warnings = issues.filter((i) => i.level === "warning");
  const first = (blocking[0] ?? warnings[0])?.message;
  const subject = (id: string | null) => context.subjects.find((s) => s.id === id);
  const grade = (id: string | null) => context.grades.find((g) => g.id === id);
  const mode = effectiveMode(row);

  return (
    <TableRow className={cn(row.skipped && "opacity-55")} data-row-line={row.line}>
      <TableCell className="text-right align-top text-xs text-muted-foreground tabular">{row.line}</TableCell>
      <TableCell className="max-w-48 align-top whitespace-normal">
        <span className="font-medium text-foreground">
          <Uncertain row={row} field="name">
            {row.name || <span className="text-destructive">Missing</span>}
          </Uncertain>
        </span>
        {row.employeeCode ? <span className="mt-0.5 block font-mono text-xs text-muted-foreground md:hidden">{row.employeeCode}</span> : null}
        {!row.active ? <span className="mt-0.5 block text-xs text-muted-foreground">Inactive</span> : null}
        {row.subjects.length > 0 ? (
          <span className="mt-1 block text-xs text-muted-foreground sm:hidden">
            {row.subjects.map((s) => subject(s.subjectId)?.name ?? `“${s.raw}”`).join(", ")}
          </span>
        ) : null}
      </TableCell>
      <TableCell className="hidden align-top md:table-cell">
        <span className="font-mono text-xs">
          <Uncertain row={row} field="employeeCode">
            {row.employeeCode ? row.employeeCode.trim().toUpperCase() : <span className="font-sans text-muted-foreground">None</span>}
          </Uncertain>
        </span>
      </TableCell>
      <TableCell className="hidden max-w-64 align-top whitespace-normal sm:table-cell">
        {row.subjects.length === 0 ? (
          <span className="text-xs text-muted-foreground">None</span>
        ) : (
          <ul className="flex flex-wrap gap-1" aria-label={`Subjects of ${row.name || `row ${row.line}`}`}>
            {row.subjects.map((s) => {
              const ref = subject(s.subjectId);
              const unresolved = !ref;
              return (
                <li
                  key={s.key}
                  className={cn(
                    "inline-flex items-center gap-1 rounded-md border px-1.5 py-0.5 text-xs",
                    unresolved ? "border-destructive/40 bg-destructive/5 text-destructive" : s.match === "inferred" ? "border-dashed border-warning/60 bg-warning-muted/60" : "bg-muted/40",
                  )}
                >
                  {unresolved ? <XCircle className="size-3" aria-hidden /> : s.match === "inferred" ? <CircleHelp className="size-3 text-warning-foreground" aria-hidden /> : null}
                  {ref ? ref.name : `“${s.raw}”`}
                  {s.type === "PRIMARY" ? <span className="text-[0.65rem] font-medium tracking-wide text-muted-foreground uppercase">Primary</span> : null}
                  <span className="sr-only">{unresolved ? " (not matched: choose the subject)" : s.match === "inferred" ? ` (matched from “${s.raw}”: check)` : ""}</span>
                </li>
              );
            })}
          </ul>
        )}
      </TableCell>
      <TableCell className="hidden align-top text-sm lg:table-cell">
        {row.subjects.length === 0 ? (
          <span className="text-xs text-muted-foreground">Not needed</span>
        ) : row.modeInvalid ? (
          <span className="text-destructive">“{row.modeRaw}”</span>
        ) : mode === "ALL_GRADES" ? (
          "All grades"
        ) : mode === "SELECTED_GRADES" ? (
          "Selected grades"
        ) : (
          <span className="text-destructive">Missing</span>
        )}
      </TableCell>
      <TableCell className="hidden max-w-56 align-top text-sm whitespace-normal lg:table-cell">
        <Uncertain row={row} field="grades">
          {mode === "ALL_GRADES" ? (
            <span className="text-muted-foreground">All</span>
          ) : row.grades.length === 0 ? (
            <span className="text-muted-foreground">None</span>
          ) : (
            row.grades.map((g, i) => (
              <span key={g.key} className={cn(!g.gradeId || g.problem ? "text-destructive" : undefined)}>
                {i > 0 ? ", " : ""}
                {g.gradeId && !g.problem ? grade(g.gradeId)?.name : `“${g.raw}”`}
                {!g.problem && g.streams.length > 0 ? <span className="text-muted-foreground"> ({g.streams.join(", ")})</span> : null}
                {!g.problem && g.whole && (grade(g.gradeId)?.streams.length ?? 0) > 0 ? <span className="text-muted-foreground"> (all streams)</span> : null}
              </span>
            ))
          )}
        </Uncertain>
      </TableCell>
      <TableCell className="max-w-64 align-top whitespace-normal">
        <StatusBadge tone={badge.tone}>{badge.label}</StatusBadge>
        {first && !row.skipped ? <p className="mt-1 line-clamp-2 text-xs text-muted-foreground">{first}</p> : null}
        {blocking.length + warnings.length > 1 && !row.skipped ? <p className="text-xs text-muted-foreground">+{blocking.length + warnings.length - 1} more</p> : null}
      </TableCell>
      <TableCell className="text-right align-top">
        <div className="flex justify-end gap-1">
          {!row.skipped ? (
            <Button variant="ghost" size="icon-sm" onClick={onEdit} aria-label={`Edit row ${row.line}${row.name ? `, ${row.name}` : ""}`}>
              <Pencil />
            </Button>
          ) : null}
          <Button variant="ghost" size="icon-sm" onClick={onToggleSkip} aria-label={row.skipped ? `Include row ${row.line} again` : `Remove row ${row.line} from the import`}>
            {row.skipped ? <Undo2 /> : <XCircle />}
          </Button>
        </div>
      </TableCell>
    </TableRow>
  );
}

function ConfirmImportDialog({
  open,
  onOpenChange,
  rows,
  issues,
  context,
  onStart,
}: {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  rows: DraftRow[];
  issues: Map<string, Issue[]>;
  context: ImportContext;
  onStart: (run: RunState) => void;
}) {
  const ackId = useId();
  const [acknowledged, setAcknowledged] = useState(false);
  const plan = useMemo(() => planImport(rows, issues, context), [rows, issues, context]);
  const summary = summarise(rows, issues);
  const links = plan.reduce((n, p) => n + p.links.length, 0);
  const grades = plan.reduce((n, p) => n + p.links.reduce((m, l) => m + l.grades.length, 0), 0);
  const streams = plan.reduce((n, p) => n + p.links.reduce((m, l) => m + l.streams.length, 0), 0);
  const inactive = plan.filter((p) => p.deactivate && !p.existingTeacherId).length;
  const existing = plan.filter((p) => p.existingTeacherId).length;
  const warningCount = plan.reduce((n, p) => n + p.warnings.length, 0);

  return (
    <Dialog
      open={open}
      onOpenChange={(next) => {
        setAcknowledged(false);
        onOpenChange(next);
      }}
    >
      <DialogContent className="sm:max-w-lg">
        <DialogHeader>
          <DialogTitle>Import {plural(plan.length, "teacher")}?</DialogTitle>
          <DialogDescription>Teachers are saved to your school. Check the summary, then confirm.</DialogDescription>
        </DialogHeader>
        <ul className="space-y-1.5 text-sm" aria-label="What the import does">
          <li>
            <span className="font-medium text-foreground">{plural(plan.length - existing, "teacher")}</span> will be created
            {inactive > 0 ? ` (${inactive} then deactivated, as marked Inactive)` : ""}.
          </li>
          {existing > 0 ? (
            <li>
              <span className="font-medium text-foreground">{plural(existing, "existing teacher")}</span> will be completed: only missing subjects and eligibility are added.
            </li>
          ) : null}
          <li className="text-muted-foreground">
            {plural(links, "subject link")}, {plural(grades, "entire-grade eligibility", "entire-grade eligibilities")} and {plural(streams, "stream eligibility", "stream eligibilities")} for {context.yearName} will be added.
          </li>
          {summary.skipped > 0 ? <li className="text-muted-foreground">{plural(summary.skipped, "row")} skipped: not imported.</li> : null}
          <li className="text-muted-foreground">No class assignments are created.</li>
        </ul>
        {warningCount > 0 ? (
          <div className="space-y-3 rounded-xl border border-warning/30 bg-warning-muted px-3.5 py-3 text-sm text-warning-foreground">
            <p className="flex items-start gap-2">
              <AlertTriangle className="mt-0.5 size-4 shrink-0" aria-hidden />
              <span>
                <span className="font-semibold">{plural(warningCount, "warning")}</span> on {plural(plan.filter((p) => p.warnings.length > 0).length, "row")}, such as subjects matched from abbreviations and streams recorded as whole grades.
              </span>
            </p>
            <div className="flex items-start gap-2.5">
              <Checkbox id={ackId} checked={acknowledged} onCheckedChange={(v) => setAcknowledged(v === true)} className="mt-0.5 bg-surface" />
              <Label htmlFor={ackId} className="font-normal leading-snug text-foreground">
                I have reviewed the warnings and want to import these teachers as shown.
              </Label>
            </div>
          </div>
        ) : null}
        <DialogFooter>
          <Button variant="outline" onClick={() => onOpenChange(false)}>
            Back to review
          </Button>
          <Button disabled={plan.length === 0 || (warningCount > 0 && !acknowledged)} onClick={() => onStart(initialRun(plan))}>
            Import {plural(plan.length, "teacher")}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}

