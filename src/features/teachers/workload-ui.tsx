"use client";

import { useId, useState } from "react";
import { Info } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { PendingButton } from "@/components/shared/confirm-dialog";
import { Section } from "@/components/shared/page-header";
import { ErrorState } from "@/components/shared/states";
import { StatusBadge } from "@/components/shared/status-badge";
import { Skeleton } from "@/components/ui/skeleton";
import { isApiError } from "@/lib/api/errors";
import { notifySuccess } from "@/lib/notify";
import { cn } from "@/lib/utils";
import type { TeacherWorkload } from "@/lib/api/types";
import { useSetMaxWeeklyPeriods, useTeacherWorkload } from "./hooks";
import { maxChanged, maxInputValue, parseMaxInput, weekLimitNote } from "./workload";

/** Maximum, assigned and available weekly periods, as three clearly separated values (all from the backend). */
export function WorkloadMetrics({ workload, yearName, className }: { workload: TeacherWorkload; yearName: string; className?: string }) {
  const items = [
    {
      label: "Maximum weekly periods",
      value: workload.maxWeeklyPeriods,
      hint: workload.isDefault ? "School default" : "Set for this teacher",
      badge: workload.isDefault ? <StatusBadge tone="neutral" dot={false}>Default</StatusBadge> : null,
    },
    { label: "Assigned periods", value: workload.assignedPeriods, hint: `Classes this teacher is pinned to in ${yearName}` },
    { label: "Available capacity", value: workload.availableCapacity, hint: "Periods a week the generator can still give them", tone: workload.availableCapacity === 0 ? "text-warning-foreground" : "text-success" },
  ];
  return (
    <dl className={cn("grid gap-3 sm:grid-cols-3", className)} aria-label={`Weekly workload of ${workload.name}`}>
      {items.map((item) => (
        <div key={item.label} className="rounded-xl border bg-surface px-4 py-3">
          <dt className="flex items-center justify-between gap-2 text-xs font-medium text-muted-foreground">
            {item.label} {item.badge}
          </dt>
          <dd className={cn("mt-1 text-2xl font-semibold tabular", item.tone ?? "text-foreground")}>{item.value ?? "–"}</dd>
          <dd className="text-xs text-muted-foreground">{item.hint}</dd>
        </div>
      ))}
    </dl>
  );
}

/**
 * Inline editor for the maximum weekly periods. Blank, or "Use default", means the school default. The server refuses a maximum below
 * the periods already assigned (409); its message is shown as it is. Saving never changes any assignment or timetable.
 */
export function MaxPeriodsEditor({ workload, yearId, onSaved }: { workload: TeacherWorkload; yearId: string; onSaved?: (next: TeacherWorkload) => void }) {
  const id = useId();
  const save = useSetMaxWeeklyPeriods(yearId);
  const [text, setText] = useState(maxInputValue(workload));
  const [error, setError] = useState<string | null>(null);
  const dirty = maxChanged(text, workload);

  async function submit(value: number | null) {
    setError(null);
    try {
      const next = await save.mutateAsync({ teacherId: workload.teacherId, body: { maxWeeklyPeriods: value } });
      setText(maxInputValue(next));
      notifySuccess(`${workload.name}: maximum saved`, value === null ? `Back to the school default (${next.maxWeeklyPeriods} periods a week).` : `${next.maxWeeklyPeriods} periods a week.`);
      onSaved?.(next);
    } catch (e) {
      setError(isApiError(e) ? (e.fieldError("maxWeeklyPeriods") ?? e.message) : "Couldn’t save. Please try again.");
    }
  }

  function onSubmit(event: React.FormEvent) {
    event.preventDefault();
    const parsed = parseMaxInput(text, { hardMax: workload.hardMaxWeeklyPeriods, assigned: workload.assignedPeriods });
    if (!parsed.ok) {
      setError(parsed.error);
      return;
    }
    void submit(parsed.value);
  }

  const note = weekLimitNote(workload);
  return (
    <form onSubmit={onSubmit} noValidate className="space-y-2">
      <Label htmlFor={`${id}-max`}>Maximum weekly periods</Label>
      <div className="flex flex-wrap items-center gap-2">
        <Input
          id={`${id}-max`}
          inputMode="numeric"
          className="w-28 tabular"
          value={text}
          placeholder={`${workload.defaultMaxWeeklyPeriods} (default)`}
          onChange={(e) => {
            setText(e.target.value);
            setError(null);
          }}
          aria-invalid={error ? true : undefined}
          aria-describedby={`${id}-help${error ? ` ${id}-error` : ""}`}
          disabled={save.isPending}
        />
        <PendingButton type="submit" size="sm" pending={save.isPending} disabled={!dirty}>
          Save maximum
        </PendingButton>
        {!workload.isDefault ? (
          <Button type="button" variant="ghost" size="sm" disabled={save.isPending} onClick={() => void submit(null)}>
            Use default ({workload.defaultMaxWeeklyPeriods})
          </Button>
        ) : null}
      </div>
      <p id={`${id}-help`} className="text-xs text-muted-foreground">
        1 to {workload.hardMaxWeeklyPeriods} periods a week. Leave blank for the school default. Changing it only affects future timetable generation.
      </p>
      {note ? (
        <p className="flex items-start gap-1.5 text-xs text-muted-foreground">
          <Info className="mt-px size-3.5 shrink-0" aria-hidden />
          {note}
        </p>
      ) : null}
      {error ? (
        <p id={`${id}-error`} role="alert" className="text-sm text-destructive">
          {error}
        </p>
      ) : null}
    </form>
  );
}

/** Teacher page: the workload figures for the selected year and the maximum editor. */
export function TeacherWorkloadSection({ teacherId, year }: { teacherId: string; year: { id: string; name: string } }) {
  const workload = useTeacherWorkload(year.id, teacherId);
  return (
    <Section
      id="workload"
      title="Weekly workload"
      description={<>How many periods a week this teacher may teach, how many are already assigned in {year.name}, and what is left for the generator.</>}
    >
      {workload.isPending ? (
        <div className="grid gap-3 sm:grid-cols-3" aria-busy="true" aria-label="Loading workload">
          {[0, 1, 2].map((i) => (
            <Skeleton key={i} className="h-24 rounded-xl" />
          ))}
        </div>
      ) : workload.isError ? (
        <ErrorState compact error={workload.error} title="Couldn’t load the workload" onRetry={() => void workload.refetch()} />
      ) : (
        <div className="space-y-4">
          <WorkloadMetrics workload={workload.data} yearName={year.name} />
          {workload.data.scheduledPeriods ? (
            <p className="text-xs text-muted-foreground">Lessons in the published timetable of {year.name}: {workload.data.scheduledPeriods} a week.</p>
          ) : null}
          <div className="rounded-xl border bg-surface p-4">
            <MaxPeriodsEditor key={`${workload.data.configuredMaxWeeklyPeriods}`} workload={workload.data} yearId={year.id} />
          </div>
        </div>
      )}
    </Section>
  );
}
