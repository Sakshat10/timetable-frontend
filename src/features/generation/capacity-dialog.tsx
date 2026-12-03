"use client";

import Link from "next/link";
import { useMemo, useState } from "react";
import { CheckCircle2, Info, Loader2 } from "lucide-react";
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table";
import { ConfirmDialog, PendingButton } from "@/components/shared/confirm-dialog";
import { ErrorState } from "@/components/shared/states";
import { useYear } from "@/features/academic-years/year-context";
import { useRefreshWorkload, useSetMaxWeeklyPeriods, useTeacherWorkloads } from "@/features/teachers/hooks";
import { maxChanged, maxInputValue, parseMaxInput } from "@/features/teachers/workload";
import { isApiError } from "@/lib/api/errors";
import { notifySuccess } from "@/lib/notify";
import { plural } from "@/lib/format";
import { cn } from "@/lib/utils";
import type { TeacherWorkload } from "@/lib/api/types";
import { findProblem, subjectCapacityRows, type CapacityProblem } from "./capacity";
import { useFeasibility } from "./hooks";

/** Required / available / shortfall, in periods per week, exactly as the backend reported them. */
export function CapacityFigures({ problem, className }: { problem: Pick<CapacityProblem, "required" | "available" | "shortfall">; className?: string }) {
  const items = [
    { label: "Required", value: problem.required },
    { label: "Available", value: problem.available },
    { label: "Shortfall", value: problem.shortfall, tone: problem.shortfall > 0 ? "text-destructive" : "text-success" },
  ];
  return (
    <dl className={cn("grid grid-cols-3 gap-2", className)} aria-label="Teacher capacity, periods per week">
      {items.map((item) => (
        <div key={item.label} className="min-w-0 rounded-lg border bg-surface px-3 py-2">
          <dt className="text-xs font-medium text-muted-foreground">{item.label}</dt>
          <dd className={cn("text-lg font-semibold tabular", item.tone)}>
            {item.value} <span className="block text-xs font-normal text-muted-foreground sm:inline">periods/week</span>
          </dd>
        </div>
      ))}
    </dl>
  );
}

/**
 * "Manage teacher workload" for one capacity problem. Lists only the teachers the backend counted as eligible (each once), with their
 * maximum, assigned and available weekly periods from GET /teacher-workloads. Raising a maximum is saved per teacher; the readiness report
 * is then re-run and the dialog shows the backend's new figures, or that the problem is resolved. Nothing is assigned by this.
 */
export function CapacityDialog({ problem, open, onOpenChange }: { problem: CapacityProblem | null; open: boolean; onOpenChange: (open: boolean) => void }) {
  const [busy, setBusy] = useState(false);
  return (
    <Dialog open={open} onOpenChange={(next) => (!busy ? onOpenChange(next) : undefined)}>
      <DialogContent className="max-h-[90dvh] overflow-y-auto sm:max-w-2xl">
        {open && problem ? <CapacityBody key={problem.key} initial={problem} onClose={() => onOpenChange(false)} onBusy={setBusy} /> : null}
      </DialogContent>
    </Dialog>
  );
}

interface RowState {
  text: string;
  error: string | null;
}

function CapacityBody({ initial, onClose, onBusy }: { initial: CapacityProblem; onClose: () => void; onBusy: (busy: boolean) => void }) {
  const { year, basePath } = useYear();
  const feasibility = useFeasibility(year.id);
  const workloads = useTeacherWorkloads(year.id);
  const save = useSetMaxWeeklyPeriods(year.id, { deferRefresh: true });
  const refresh = useRefreshWorkload(year.id);
  const [rows, setRows] = useState<Record<string, RowState>>({});
  const [saved, setSaved] = useState(0);
  const [confirmLower, setConfirmLower] = useState<string[] | null>(null);
  const [pending, setPending] = useState(false);

  // The live problem from the latest report (null: the backend no longer reports it); the teacher list stays the one first shown.
  const live = feasibility.data ? findProblem(feasibility.data, initial) : initial;
  const resolved = feasibility.data !== undefined && live === null && !feasibility.isFetching;
  const current = live ?? initial;
  const subjectRows = feasibility.data ? subjectCapacityRows(feasibility.data).filter((r) => initial.subjectIds.includes(r.subjectId)) : [];
  const byId = useMemo(() => new Map((workloads.data?.teachers ?? []).map((w) => [w.teacherId, w])), [workloads.data]);
  // The teachers first shown, plus any the backend now counts for this shortage (its shape can change, e.g. per-grade → pooled); each once.
  const teacherRefs = [...initial.teachers, ...(live?.teachers ?? []).filter((t) => !initial.teachers.some((i) => i.teacherId === t.teacherId))];
  const teachers = teacherRefs.map((t) => ({ ...t, workload: byId.get(t.teacherId) }));
  const textOf = (w: TeacherWorkload) => rows[w.teacherId]?.text ?? maxInputValue(w);
  const changed = teachers.filter((t) => t.workload && maxChanged(textOf(t.workload), t.workload));
  const atCeiling = teachers.length > 0 && teachers.every((t) => t.workload && t.workload.maxWeeklyPeriods >= t.workload.hardMaxWeeklyPeriods);
  const setRow = (id: string, patch: Partial<RowState>) => setRows((r) => ({ ...r, [id]: { ...{ text: "", error: null }, ...r[id], ...patch } }));

  function review() {
    let valid = true;
    const lowered: string[] = [];
    for (const t of changed) {
      const w = t.workload!;
      const parsed = parseMaxInput(textOf(w), { hardMax: w.hardMaxWeeklyPeriods, assigned: w.assignedPeriods });
      if (!parsed.ok) {
        setRow(t.teacherId, { text: textOf(w), error: parsed.error });
        valid = false;
      } else if ((parsed.value ?? w.defaultMaxWeeklyPeriods) < w.maxWeeklyPeriods) lowered.push(t.name);
    }
    if (!valid) return;
    if (lowered.length > 0) setConfirmLower(lowered);
    else void saveAll();
  }

  async function saveAll() {
    setPending(true);
    onBusy(true);
    let ok = 0;
    for (const t of changed) {
      const w = t.workload!;
      const parsed = parseMaxInput(textOf(w), { hardMax: w.hardMaxWeeklyPeriods, assigned: w.assignedPeriods });
      if (!parsed.ok) continue;
      try {
        await save.mutateAsync({ teacherId: t.teacherId, body: { maxWeeklyPeriods: parsed.value } });
        setRows((r) => {
          const next = { ...r };
          delete next[t.teacherId];
          return next;
        });
        ok++;
      } catch (error) {
        setRow(t.teacherId, { text: textOf(w), error: isApiError(error) ? (error.fieldError("maxWeeklyPeriods") ?? error.message) : "Couldn’t save. Please try again." });
      }
    }
    // ONE refresh after all saves; it waits for the re-run readiness check, so the figures below are the backend's new answer.
    await refresh();
    setPending(false);
    onBusy(false);
    setSaved((n) => n + ok);
    if (ok > 0) notifySuccess(`Maximum weekly periods saved for ${plural(ok, "teacher")}`, "The readiness check was run again.");
  }

  return (
    <div className="grid grid-cols-1 gap-4">
      <DialogHeader>
        <DialogTitle>{initial.title}</DialogTitle>
        <DialogDescription>
          {initial.shared
            ? "These classes share the same teachers: each teacher has one weekly capacity for all of them, so every teacher is listed and counted once."
            : "The teachers eligible for these classes. Raise a maximum to give them more periods a week."}
        </DialogDescription>
      </DialogHeader>

      {resolved ? (
        <div role="status" className="flex items-start gap-2.5 rounded-xl border border-success/30 bg-success/10 px-3.5 py-3 text-sm">
          <CheckCircle2 className="mt-0.5 size-4 shrink-0 text-success" aria-hidden />
          <div className="space-y-1">
            <p className="font-medium text-foreground">Enough capacity now: this issue is resolved.</p>
            {subjectRows.map((r) => (
              <p key={r.subjectId} className="text-muted-foreground" data-testid="combined-capacity">
                {r.subjectName}: {r.unassignedPeriods} periods a week needed, {r.eligibleRemainingCapacity} available ({plural(r.eligibleTeacherCount, "eligible teacher")}, each counted once).
              </p>
            ))}
          </div>
        </div>
      ) : (
        <>
          <CapacityFigures problem={current} />
          {saved > 0 && !feasibility.isFetching ? (
            <p role="status" className="text-sm text-muted-foreground">
              Still short by {current.shortfall} periods a week after the changes.
            </p>
          ) : null}
        </>
      )}
      {feasibility.isFetching ? (
        <p className="flex items-center gap-1.5 text-xs text-muted-foreground" aria-live="polite">
          <Loader2 className="size-3.5 animate-spin" aria-hidden /> Running the readiness check again…
        </p>
      ) : null}

      {initial.scope.length > 0 ? (
        <ul className="flex flex-wrap gap-1.5" aria-label="Classes concerned">
          {initial.scope.map((label) => (
            <li key={label} className="rounded-md border bg-muted/40 px-1.5 py-0.5 text-xs">
              {label}
            </li>
          ))}
        </ul>
      ) : null}

      {workloads.isError && !workloads.data ? (
        <ErrorState compact error={workloads.error} title="Couldn’t load the teachers’ workload" onRetry={() => void workloads.refetch()} />
      ) : (
        <div className="rounded-xl border">
          <Table aria-label="Eligible teachers">
            <TableHeader>
              <TableRow>
                <TableHead>Teacher</TableHead>
                <TableHead className="w-36">Maximum per week</TableHead>
                <TableHead className="hidden text-right sm:table-cell">Assigned</TableHead>
                <TableHead className="hidden text-right sm:table-cell">Available</TableHead>
              </TableRow>
            </TableHeader>
            <TableBody>
              {teachers.map((t) => {
                const w = t.workload;
                const row = rows[t.teacherId];
                return (
                  <TableRow key={t.teacherId}>
                    <TableCell className="align-top whitespace-normal">
                      <Link href={`${basePath}/teachers/${t.teacherId}`} className="font-medium text-foreground hover:text-primary hover:underline">
                        {t.name}
                      </Link>
                      {w ? (
                        <span className="mt-0.5 block text-xs text-muted-foreground sm:hidden">
                          Assigned {w.assignedPeriods ?? "–"} · Available {w.availableCapacity ?? "–"}
                        </span>
                      ) : null}
                      {row?.error ? (
                        <p role="alert" className="mt-1 text-xs text-destructive">
                          {row.error}
                        </p>
                      ) : null}
                    </TableCell>
                    <TableCell className="align-top">
                      {w ? (
                        <Input
                          inputMode="numeric"
                          className={cn("h-8 w-24 tabular", w && maxChanged(textOf(w), w) && "border-primary")}
                          value={textOf(w)}
                          placeholder={`${w.defaultMaxWeeklyPeriods} (default)`}
                          aria-label={`Maximum weekly periods for ${t.name}`}
                          aria-invalid={row?.error ? true : undefined}
                          disabled={pending}
                          onChange={(e) => setRow(t.teacherId, { text: e.target.value, error: null })}
                        />
                      ) : (
                        <span className="text-muted-foreground">{workloads.isPending ? "Loading…" : "–"}</span>
                      )}
                    </TableCell>
                    <TableCell className="hidden text-right align-top tabular sm:table-cell">{w?.assignedPeriods ?? "–"}</TableCell>
                    <TableCell className={cn("hidden text-right align-top tabular sm:table-cell", w?.availableCapacity === 0 && "font-medium text-warning-foreground")}>
                      {w?.availableCapacity ?? "–"}
                    </TableCell>
                  </TableRow>
                );
              })}
            </TableBody>
          </Table>
        </div>
      )}

      {atCeiling && !resolved ? (
        <p className="flex items-start gap-2 rounded-lg bg-muted/50 px-3 py-2 text-sm text-muted-foreground">
          <Info className="mt-0.5 size-4 shrink-0" aria-hidden />
          <span>
            These teachers are already at the most the timetable allows ({teachers[0]?.workload?.hardMaxWeeklyPeriods} periods a week). To close the gap, make more teachers
            eligible on the{" "}
            <Link href={`${basePath}/teachers`} className="underline">
              Teachers
            </Link>{" "}
            page, or reduce the periods needed in the curriculum.
          </span>
        </p>
      ) : null}
      <p className="text-xs text-muted-foreground">Changing a maximum doesn’t assign any class or change any timetable; it only lets the generator use more (or fewer) of the teacher’s periods.</p>

      <DialogFooter>
        <Button variant="outline" onClick={onClose} disabled={pending}>
          {resolved || saved > 0 ? "Done" : "Cancel"}
        </Button>
        <PendingButton onClick={review} pending={pending} disabled={changed.length === 0}>
          Save {changed.length > 0 ? plural(changed.length, "change") : "changes"}
        </PendingButton>
      </DialogFooter>

      <ConfirmDialog
        open={confirmLower !== null}
        onOpenChange={(o) => (!o ? setConfirmLower(null) : undefined)}
        title="Lower the maximum?"
        description={`You are lowering the maximum for ${confirmLower?.join(", ") ?? ""}. This gives the generator fewer of their periods, which can make the shortage bigger.`}
        confirmLabel="Lower and save"
        onConfirm={async () => {
          setConfirmLower(null);
          await saveAll();
        }}
      />
    </div>
  );
}
