"use client";

import { useId, useState } from "react";
import { AlertTriangle, ArrowRight } from "lucide-react";
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { Button } from "@/components/ui/button";
import { Checkbox } from "@/components/ui/checkbox";
import { Label } from "@/components/ui/label";
import { RadioGroup, RadioGroupItem } from "@/components/ui/radio-group";
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table";
import { FormAlert } from "@/components/shared/form-fields";
import { PendingButton } from "@/components/shared/confirm-dialog";
import { StatusBadge } from "@/components/shared/status-badge";
import { curriculumApi } from "@/lib/api/endpoints";
import { isApiError } from "@/lib/api/errors";
import type { CurriculumOverview } from "@/lib/api/schemas";
import { notifyError, notifySuccess } from "@/lib/notify";
import { plural } from "@/lib/format";
import { copyPlan, copySources, findGroup, type CopyPlan, type CopyPlanRow, type GroupOption, type GroupRef } from "./rules";

export interface CopyTarget extends GroupRef {
  label: string;
}

/**
 * "Copy from…" for one destination grade/stream (POST /curriculum/copy). Two steps:
 *  1. choose a source and preview, subject by subject, what will happen (computed from the overview: copyPlan);
 *  2. confirm what was reviewed (a snapshot, so the numbers cannot change under the button). A destination that
 *     already has a curriculum needs an explicit acknowledgement: the copy only ADDS missing subjects and never
 *     replaces or changes existing ones (backend rule).
 * Only subjects, weekly periods and the optional flag are copied; the source is never changed.
 */
export function CopyCurriculumDialog({
  target,
  overview,
  onClose,
  invalidate,
}: {
  target: CopyTarget | null;
  overview: CurriculumOverview | undefined;
  onClose: () => void;
  invalidate: () => Promise<void>;
}) {
  const [pending, setPending] = useState(false);
  return (
    <Dialog open={target !== null} onOpenChange={(open) => (!open && !pending ? onClose() : undefined)}>
      <DialogContent className="max-h-[90dvh] overflow-y-auto sm:max-w-2xl">
        {target && overview ? <CopyBody target={target} overview={overview} onClose={onClose} invalidate={invalidate} pending={pending} setPending={setPending} /> : null}
      </DialogContent>
    </Dialog>
  );
}

function CopyBody({
  target,
  overview,
  onClose,
  invalidate,
  pending,
  setPending,
}: {
  target: CopyTarget;
  overview: CurriculumOverview;
  onClose: () => void;
  invalidate: () => Promise<void>;
  pending: boolean;
  setPending: (p: boolean) => void;
}) {
  const sources = copySources(overview, target);
  const destination = findGroup(overview, target)?.group;
  const [sourceId, setSourceId] = useState("");
  const [review, setReview] = useState<{ source: GroupOption; plan: CopyPlan } | null>(null);
  const [acknowledged, setAcknowledged] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const ackId = useId();

  const source = sources.find((s) => s.id === sourceId);
  const plan = source ? copyPlan(overview, source, target) : null;
  const existingCount = destination?.requirements.length ?? 0;
  const populated = existingCount > 0;

  async function copy() {
    if (!review || pending) return;
    const { source: from, plan: reviewed } = review;
    setError(null);
    setPending(true);
    try {
      const result = await curriculumApi.copy({
        fromGradeId: from.gradeId,
        ...(from.streamId ? { fromStreamId: from.streamId } : {}),
        toGradeId: target.gradeId,
        ...(target.streamId ? { toStreamId: target.streamId } : {}),
        dryRun: false,
      });
      await invalidate();
      setPending(false);
      const kept = result.skipped.filter((s) => s.reason === "ALREADY_REQUIRED").length;
      const changed = result.created.length !== reviewed.toCopy.length;
      notifySuccess(
        `Copied ${plural(result.created.length, "subject")} into ${target.label}`,
        [
          `From ${from.label}.`,
          kept > 0 ? `${plural(kept, "subject")} ${target.label} already had ${kept === 1 ? "was" : "were"} kept as ${kept === 1 ? "it was" : "they were"}.` : null,
          changed ? "The curriculum had changed since the preview; this is what was actually copied." : null,
        ]
          .filter(Boolean)
          .join(" "),
      );
      onClose();
    } catch (e) {
      setPending(false);
      if (isApiError(e) && e.uncertain) {
        // The outcome is unknown: never re-send; show the current state instead.
        await invalidate();
        notifyError(e, "Couldn’t confirm the copy");
        onClose();
        return;
      }
      // Validation errors and conflicts: nothing was saved. Refresh (the curriculum may have changed) and let the
      // administrator review again from the up-to-date preview.
      setError(isApiError(e) ? e.message : "Something went wrong. Please try again.");
      setReview(null);
      setAcknowledged(false);
      void invalidate();
    }
  }

  if (review) {
    const { source: from, plan: reviewed } = review;
    return (
      <div className="grid grid-cols-1 gap-5">
        <DialogHeader>
          <DialogTitle>Copy {plural(reviewed.toCopy.length, "subject")} into {target.label}?</DialogTitle>
          <DialogDescription>Check the summary, then confirm.</DialogDescription>
        </DialogHeader>

        <FromTo from={from.label} to={target.label} />

        <ul className="space-y-1.5 text-sm" aria-label="What the copy does">
          <li>
            <span className="font-medium text-foreground">{plural(reviewed.toCopy.length, "subject requirement")}</span> ({plural(reviewed.copyPeriods, "period")} a week) will be
            added to {target.label}, with their weekly periods and compulsory/optional setting.
          </li>
          {reviewed.alreadyRequired > 0 ? (
            <li className="text-muted-foreground">
              {plural(reviewed.alreadyRequired, "subject")} {target.label} already has will be kept exactly as {reviewed.alreadyRequired === 1 ? "it is" : "they are"}.
            </li>
          ) : null}
          {reviewed.sectionSpecific > 0 ? (
            <li className="text-muted-foreground">
              {plural(reviewed.sectionSpecific, "subject")} limited to selected sections of {from.label} will not be copied.
            </li>
          ) : null}
          <li className="text-muted-foreground">{from.label} is not changed. Teachers, assignments and sections are not copied.</li>
          <li className="text-muted-foreground">Existing timetable drafts of this year will be out of date until they are generated again.</li>
        </ul>

        {populated ? (
          <div className="space-y-3 rounded-xl border border-warning/30 bg-warning-muted px-3.5 py-3 text-sm text-warning-foreground">
            <p className="flex items-start gap-2">
              <AlertTriangle className="mt-0.5 size-4 shrink-0" aria-hidden />
              <span>
                <span className="font-semibold">{target.label} already has a curriculum ({plural(existingCount, "subject")}).</span> The copy adds subjects to it; it does not replace it.
              </span>
            </p>
            <div className="flex items-start gap-2.5">
              <Checkbox id={ackId} checked={acknowledged} onCheckedChange={(v) => setAcknowledged(v === true)} disabled={pending} className="mt-0.5 bg-surface" />
              <Label htmlFor={ackId} className="font-normal leading-snug text-foreground">
                I understand that {plural(reviewed.toCopy.length, "subject")} will be added to the existing curriculum of {target.label}.
              </Label>
            </div>
          </div>
        ) : null}

        <FormAlert>{error}</FormAlert>
        <DialogFooter>
          <Button variant="outline" onClick={() => setReview(null)} disabled={pending}>
            Back
          </Button>
          <PendingButton onClick={() => void copy()} pending={pending} disabled={populated && !acknowledged}>
            Copy {plural(reviewed.toCopy.length, "subject")}
          </PendingButton>
        </DialogFooter>
      </div>
    );
  }

  return (
    <div className="grid grid-cols-1 gap-5">
      <DialogHeader>
        <DialogTitle>Copy curriculum into {target.label}</DialogTitle>
        <DialogDescription>
          Copies subjects with their weekly periods and compulsory/optional setting from another grade. The source grade is not changed, and teachers and assignments are not copied.
        </DialogDescription>
      </DialogHeader>

      <div className="flex flex-wrap items-center justify-between gap-2 rounded-lg border bg-muted/40 px-3.5 py-2.5 text-sm" aria-label="Destination">
        <span>
          <span className="text-muted-foreground">Destination: </span>
          <span className="font-semibold text-foreground">{target.label}</span>
        </span>
        <span className="text-muted-foreground tabular">
          {populated ? `${plural(existingCount, "subject")} · ${plural(destination?.totalPeriods ?? 0, "period")} a week` : "No curriculum yet"}
        </span>
      </div>

      {populated ? (
        <p role="status" className="flex items-start gap-2 rounded-xl border border-warning/30 bg-warning-muted px-3.5 py-2.5 text-sm text-warning-foreground">
          <AlertTriangle className="mt-0.5 size-4 shrink-0" aria-hidden />
          <span>
            {target.label} already has {plural(existingCount, "subject")}. Copying only adds the subjects it doesn’t have yet: existing subjects keep their current periods and settings.
          </span>
        </p>
      ) : null}

      {sources.length === 0 ? (
        <p className="text-sm text-muted-foreground">No other grade or stream in this year has a curriculum to copy yet.</p>
      ) : (
        <div className="space-y-2">
          <p id={`${ackId}-sources`} className="text-sm font-medium text-foreground">
            Copy from
          </p>
          <RadioGroup
            value={sourceId}
            onValueChange={(v) => {
              setSourceId(v);
              setError(null);
            }}
            aria-labelledby={`${ackId}-sources`}
            className="grid max-h-56 gap-2 overflow-y-auto sm:grid-cols-2"
          >
            {sources.map((s) => (
              <Label
                key={s.id}
                htmlFor={`copy-source-${s.id}`}
                className="flex cursor-pointer items-start gap-3 rounded-lg border p-3 font-normal has-[[data-state=checked]]:border-primary/50 has-[[data-state=checked]]:bg-accent/40"
              >
                <RadioGroupItem id={`copy-source-${s.id}`} value={s.id} className="mt-0.5" />
                <span className="min-w-0 space-y-0.5">
                  <span className="block truncate text-sm font-medium text-foreground">{s.label}</span>
                  <span className="block text-xs text-muted-foreground tabular">
                    {plural(s.subjectCount, "subject")} · {plural(s.totalPeriods, "period")} a week
                  </span>
                </span>
              </Label>
            ))}
          </RadioGroup>
        </div>
      )}

      {source && plan ? <Preview plan={plan} sourceLabel={source.label} targetLabel={target.label} /> : null}

      <FormAlert>{error}</FormAlert>
      <DialogFooter>
        <Button variant="outline" onClick={onClose} disabled={pending}>
          Cancel
        </Button>
        <Button
          onClick={() => {
            if (!source || !plan) return;
            setError(null);
            setAcknowledged(false);
            setReview({ source, plan });
          }}
          disabled={!plan || plan.toCopy.length === 0}
        >
          Review copy
        </Button>
      </DialogFooter>
    </div>
  );
}

function FromTo({ from, to }: { from: string; to: string }) {
  return (
    <div className="flex flex-wrap items-center gap-2 text-sm">
      <span className="rounded-md border bg-muted/40 px-2.5 py-1">
        <span className="text-muted-foreground">From </span>
        <span className="font-medium text-foreground">{from}</span>
      </span>
      <ArrowRight className="size-4 text-muted-foreground" aria-hidden />
      <span className="rounded-md border border-primary/30 bg-accent/40 px-2.5 py-1">
        <span className="text-muted-foreground">Into </span>
        <span className="font-semibold text-foreground">{to}</span>
      </span>
    </div>
  );
}

function Preview({ plan, sourceLabel, targetLabel }: { plan: CopyPlan; sourceLabel: string; targetLabel: string }) {
  return (
    <section className="space-y-2" aria-label={`Curriculum of ${sourceLabel}`}>
      <p className="text-sm" aria-live="polite">
        {plan.toCopy.length > 0 ? (
          <>
            <span className="font-semibold text-foreground">{plural(plan.toCopy.length, "subject requirement")}</span>{" "}
            <span className="text-muted-foreground">
              will be copied ({plural(plan.copyPeriods, "period")} a week)
              {plan.toCopy.length < plan.rows.length ? `, ${plan.rows.length - plan.toCopy.length} of ${plan.rows.length} not` : ""}.
            </span>
          </>
        ) : (
          <span className="text-muted-foreground">Nothing to copy: {targetLabel} already has every subject of {sourceLabel} that can be copied.</span>
        )}
      </p>
      <div className="rounded-lg border">
        <Table>
          <TableHeader>
            <TableRow>
              <TableHead>Subject</TableHead>
              <TableHead className="text-right">
                <span className="sm:hidden" aria-hidden>
                  /wk
                </span>
                <span className="sr-only sm:not-sr-only">Periods / week</span>
              </TableHead>
              <TableHead className="hidden sm:table-cell">Type</TableHead>
              <TableHead>In {targetLabel}</TableHead>
            </TableRow>
          </TableHeader>
          <TableBody>
            {plan.rows.map((row) => (
              <TableRow key={row.requirement.id} className={row.outcome === "COPY" ? undefined : "text-muted-foreground"}>
                <TableCell className="whitespace-normal">
                  <span className="font-medium text-foreground">{row.requirement.subject.name}</span>{" "}
                  <span className="font-mono text-xs text-muted-foreground">{row.requirement.subject.code}</span>
                  <span className="mt-1 block sm:hidden">
                    <SubjectType optional={row.requirement.isOptional} />
                  </span>
                </TableCell>
                <TableCell className="text-right tabular">{row.requirement.periodsPerWeek}</TableCell>
                <TableCell className="hidden sm:table-cell">
                  <SubjectType optional={row.requirement.isOptional} />
                </TableCell>
                <TableCell className="whitespace-normal">
                  <Outcome row={row} />
                </TableCell>
              </TableRow>
            ))}
          </TableBody>
        </Table>
      </div>
    </section>
  );
}

function SubjectType({ optional }: { optional: boolean }) {
  return optional ? <StatusBadge tone="neutral">Optional</StatusBadge> : <span className="text-xs text-muted-foreground sm:text-sm">Compulsory</span>;
}

function Outcome({ row }: { row: CopyPlanRow }) {
  if (row.outcome === "COPY") {
    return (
      <StatusBadge tone="success" dot={false}>
        Will be added
      </StatusBadge>
    );
  }
  if (row.outcome === "ALREADY_REQUIRED") {
    const periods = row.existing?.periodsPerWeek;
    return <span className="text-xs">Already there, kept{periods !== undefined ? ` (${plural(periods, "period")})` : ""}</span>;
  }
  return <span className="text-xs">Not copied: selected sections only</span>;
}
