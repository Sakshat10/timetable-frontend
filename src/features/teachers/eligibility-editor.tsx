"use client";

import { useId, useMemo, useState } from "react";
import { AlertTriangle, Info } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Checkbox } from "@/components/ui/checkbox";
import { Label } from "@/components/ui/label";
import { ConfirmDialog, PendingButton } from "@/components/shared/confirm-dialog";
import { StatusBadge } from "@/components/shared/status-badge";
import { isApiError } from "@/lib/api/errors";
import { notifySuccess } from "@/lib/notify";
import { cn } from "@/lib/utils";
import type { LinkEligibilityResponse, TeacherSubjectLink } from "@/lib/api/types";
import {
  EligibilitySaveError,
  everyStreamSelected,
  gradeState,
  normalizeSelection,
  planIsEmpty,
  planSave,
  selectionForYear,
  setStream,
  setWholeGrade,
  type EligibilityGrade,
  type Selection,
} from "./eligibility";
import { useSaveEligibility } from "./hooks";

// ------------------------------------------------------------------ picker (controlled; also used by the teacher import)

interface PendingWhole {
  grade: EligibilityGrade;
  next: Selection;
  replaced: string[];
}

/**
 * Grade and stream checkboxes for SELECTED_GRADES eligibility. An unstreamed grade has one checkbox (the whole grade). A streamed grade has
 * "Entire grade (all streams)" and a checkbox per stream: ticking a stream never selects the whole grade, and choosing the whole grade when
 * streams are ticked asks first, because it replaces them.
 */
export function EligibilityPicker({
  grades,
  value,
  onChange,
  disabled = false,
  label,
}: {
  grades: readonly EligibilityGrade[];
  value: Selection;
  onChange: (next: Selection) => void;
  disabled?: boolean;
  /** Prefix of every checkbox's accessible name, e.g. the subject ("Accountancy"). */
  label: string;
}) {
  const id = useId();
  const [pending, setPending] = useState<PendingWhole | null>(null);

  function chooseWhole(grade: EligibilityGrade, on: boolean) {
    const { next, replacedStreams } = setWholeGrade(value, grade, on);
    if (on && replacedStreams.length > 0) setPending({ grade, next, replaced: replacedStreams.map((s) => s.name) });
    else onChange(next);
  }

  if (grades.length === 0) return <p className="text-sm text-muted-foreground">This academic year has no grades yet. Add classes first.</p>;

  return (
    <>
      <ul className="grid gap-2.5 sm:grid-cols-2 xl:grid-cols-3" aria-label={`${label}: grades and streams`}>
        {grades.map((grade) => {
          const state = gradeState(grade, value);
          const wholeId = `${id}-${grade.id}`;
          if (grade.streams.length === 0) {
            return (
              <li key={grade.id}>
                <Label
                  htmlFor={wholeId}
                  className={cn(
                    "flex h-full cursor-pointer items-center gap-2.5 rounded-lg border px-3 py-2.5 font-normal",
                    state.kind === "whole" && "border-primary/40 bg-accent/40",
                    disabled && "cursor-default",
                  )}
                >
                  <Checkbox id={wholeId} checked={state.kind === "whole"} disabled={disabled} onCheckedChange={(v) => chooseWhole(grade, v === true)} aria-label={`${label}: ${grade.name}, entire grade`} />
                  <span className="min-w-0 flex-1 text-sm font-medium text-foreground">{grade.name}</span>
                  <span className="text-xs text-muted-foreground">{state.kind === "whole" ? "All sections" : "Not eligible"}</span>
                </Label>
              </li>
            );
          }
          const allIndividually = everyStreamSelected(grade, value);
          return (
            <li key={grade.id}>
              <fieldset className={cn("h-full rounded-lg border px-3 py-2.5", state.kind !== "none" && "border-primary/40", state.kind === "whole" && "bg-accent/40")}>
                <legend className="sr-only">{grade.name}</legend>
                <div className="flex items-center justify-between gap-2" aria-hidden>
                  <span className="text-sm font-medium text-foreground">{grade.name}</span>
                  <StatusBadge tone={state.kind === "whole" ? "success" : state.kind === "streams" ? "info" : "neutral"} dot={false}>
                    {state.kind === "whole" ? "Entire grade" : state.kind === "streams" ? `${state.streamIds.length} of ${grade.streams.length} streams` : "Not eligible"}
                  </StatusBadge>
                </div>
                <div className="mt-2 flex items-center gap-2.5">
                  <Checkbox id={wholeId} checked={state.kind === "whole"} disabled={disabled} onCheckedChange={(v) => chooseWhole(grade, v === true)} aria-label={`${label}: ${grade.name}, entire grade (all streams)`} />
                  <Label htmlFor={wholeId} className="cursor-pointer text-sm font-normal">
                    Entire grade <span className="text-muted-foreground">(all streams)</span>
                  </Label>
                </div>
                <ul className="mt-1.5 space-y-1.5 border-l-2 border-border/70 pl-3.5 ms-2" aria-label={`${grade.name} streams`}>
                  {grade.streams.map((stream) => {
                    const streamId = `${id}-${stream.id}`;
                    const included = state.kind === "whole";
                    const checked = included || (state.kind === "streams" && state.streamIds.includes(stream.id));
                    return (
                      <li key={stream.id} className="flex items-center gap-2.5">
                        <Checkbox
                          id={streamId}
                          checked={checked}
                          disabled={disabled || included}
                          onCheckedChange={(v) => onChange(setStream(value, grade, stream.id, v === true))}
                          aria-label={`${label}: ${grade.name} ${stream.name}${included ? " (included in the entire grade)" : ""}`}
                        />
                        <Label htmlFor={streamId} className={cn("text-sm font-normal", included ? "text-muted-foreground" : "cursor-pointer")}>
                          {stream.name}
                          {included ? <span className="text-xs"> · included</span> : null}
                        </Label>
                      </li>
                    );
                  })}
                </ul>
                {allIndividually && !disabled ? (
                  <div className="mt-2.5 space-y-1.5 rounded-md bg-muted/50 px-2.5 py-2 text-xs text-muted-foreground">
                    <p>Every stream is ticked one by one. A stream added to {grade.name} later would not be included.</p>
                    <Button type="button" variant="outline" size="sm" className="h-7" onClick={() => onChange(setWholeGrade(value, grade, true).next)}>
                      Use entire grade instead
                    </Button>
                  </div>
                ) : null}
              </fieldset>
            </li>
          );
        })}
      </ul>
      <ConfirmDialog
        open={pending !== null}
        onOpenChange={(open) => (!open ? setPending(null) : undefined)}
        title={`Make the entire ${pending?.grade.name ?? "grade"} eligible?`}
        description={
          pending
            ? `Entire-grade eligibility covers every stream of ${pending.grade.name}, including streams added later. Your stream choice (${pending.replaced.join(", ")}) is replaced by the entire grade.`
            : undefined
        }
        confirmLabel="Use entire grade"
        onConfirm={async () => {
          if (pending) onChange(pending.next);
        }}
      />
    </>
  );
}

// ------------------------------------------------------------------ editor (one teacher-subject link, saves through the API)

/**
 * Grade and stream eligibility of ONE teacher-subject link for ONE academic year. Changes are drafted, then saved together (Save), with
 * the calls in the order the backend accepts. Success is reported only when every call succeeded; after a failure the editor shows what
 * was saved before the error and the server's current state, and keeps the draft so the rest can be retried.
 */
export function TeacherEligibilityEditor({
  teacherId,
  link,
  eligibility,
  grades,
  year,
  canEdit,
}: {
  teacherId: string;
  link: Pick<TeacherSubjectLink, "id" | "gradeScope" | "subject">;
  eligibility: LinkEligibilityResponse | undefined;
  grades: readonly EligibilityGrade[];
  year: { id: string; name: string };
  canEdit: boolean;
}) {
  const save = useSaveEligibility(year.id, teacherId);
  const current = useMemo(() => normalizeSelection(selectionForYear(eligibility, year.id), grades), [eligibility, year.id, grades]);
  const [draft, setDraft] = useState<Selection | null>(null);
  const [failure, setFailure] = useState<{ message: string; saved: string[]; step: string } | null>(null);
  // A draft that matches the server (saved, or changed elsewhere to the same) is no draft: the editor follows the server again.
  const plan = useMemo(() => (draft ? planSave(current, draft, grades) : null), [current, draft, grades]);
  const dirty = plan !== null && !planIsEmpty(plan);
  const value = dirty && draft ? draft : current;

  if (link.gradeScope === "ALL_GRADES") {
    return (
      <p className="flex items-start gap-2 rounded-lg bg-muted/50 px-3 py-2.5 text-sm text-muted-foreground">
        <Info className="mt-0.5 size-4 shrink-0" aria-hidden />
        All grades: every current and future grade, every stream, in every academic year. No grade or stream needs to be ticked.
      </p>
    );
  }

  async function onSave() {
    setFailure(null);
    try {
      if (!plan) return;
      await save.mutateAsync({ linkId: link.id, plan, grades });
      setDraft(null);
      notifySuccess(`${link.subject.name}: eligibility saved`, `For ${year.name}.`);
    } catch (error) {
      const inner = error instanceof EligibilitySaveError ? error.error : error;
      setFailure({
        message: isApiError(inner) ? inner.message : "Something went wrong. Please try again.",
        saved: error instanceof EligibilitySaveError ? error.saved : [],
        step: error instanceof EligibilitySaveError ? error.failedStep : "Saving",
      });
    }
  }

  return (
    <div className="space-y-3">
      <EligibilityPicker grades={grades} value={value} onChange={(next) => setDraft(next)} disabled={!canEdit || save.isPending} label={link.subject.name} />
      {failure ? (
        <div role="alert" className="space-y-1 rounded-lg border border-destructive/30 bg-destructive/5 px-3 py-2.5 text-sm text-destructive">
          <p className="flex items-start gap-2 font-medium">
            <AlertTriangle className="mt-0.5 size-4 shrink-0" aria-hidden />
            {failure.step} failed: {failure.message}
          </p>
          <p className="text-xs">
            {failure.saved.length > 0 ? `Saved before the error: ${failure.saved.join("; ")}. ` : "Nothing was saved. "}
            The ticks show your unsaved choice; the server’s current eligibility is shown above the editor.
          </p>
        </div>
      ) : null}
      {canEdit ? (
        <div className="flex flex-wrap items-center justify-end gap-2">
          {dirty ? <span className="me-auto text-xs text-muted-foreground">Unsaved changes for {year.name}</span> : null}
          <Button
            type="button"
            variant="outline"
            size="sm"
            disabled={!dirty || save.isPending}
            onClick={() => {
              setDraft(null);
              setFailure(null);
            }}
          >
            Discard
          </Button>
          <PendingButton type="button" size="sm" pending={save.isPending} disabled={!dirty} onClick={() => void onSave()}>
            Save eligibility
          </PendingButton>
        </div>
      ) : null}
    </div>
  );
}
