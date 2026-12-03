"use client";

import { useMemo, useState } from "react";
import { BookOpen, ChevronDown, Plus, Trash2 } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { ConfirmDialog } from "@/components/shared/confirm-dialog";
import { Section } from "@/components/shared/page-header";
import { EmptyState, ErrorState, ReadOnlyNotice, StaleDataNotice, TableSkeleton } from "@/components/shared/states";
import { StatusBadge } from "@/components/shared/status-badge";
import { useYear } from "@/features/academic-years/year-context";
import { isApiError } from "@/lib/api/errors";
import { notifyError, notifyInfo, notifySuccess } from "@/lib/notify";
import { cn } from "@/lib/utils";
import type { GradeScope, LinkEligibilityResponse, Teacher, TeacherSubjectLink, TeacherSubjectType } from "@/lib/api/types";
import { AddSubjectDialog } from "./add-subject-dialog";
import { describeSelection, normalizeSelection, selectionForYear, type EligibilityGrade } from "./eligibility";
import { TeacherEligibilityEditor } from "./eligibility-editor";
import { useEligibilityGrades, useLinkEligibility, useRemoveLink, useSubjects, useTeacherLinks, useUpdateLink } from "./hooks";
import { GRADE_SCOPE_LABEL } from "./rules";

export function SubjectEligibilitySection({ teacher }: { teacher: Pick<Teacher, "id" | "name" | "isActive"> }) {
  const { year, capabilities } = useYear();
  const links = useTeacherLinks(teacher.id);
  const eligibility = useLinkEligibility(links.data);
  const grades = useEligibilityGrades(year.id);
  const subjects = useSubjects();
  const updateLink = useUpdateLink(year.id, teacher.id);
  const [addOpen, setAddOpen] = useState(false);
  const [removing, setRemoving] = useState<TeacherSubjectLink | null>(null);
  const [expanded, setExpanded] = useState<ReadonlySet<string>>(new Set());
  const removeLink = useRemoveLink(year.id, teacher.id);
  const [pendingLinks, setPendingLinks] = useState<ReadonlySet<string>>(new Set());

  const linkedSubjectIds = useMemo(() => new Set((links.data ?? []).map((l) => l.subjectId)), [links.data]);
  const sortedLinks = useMemo(() => [...(links.data ?? [])].sort((a, b) => a.subject.name.localeCompare(b.subject.name)), [links.data]);
  const canEditEligibility = capabilities.canEditSetup;
  const toggle = (id: string, open?: boolean) =>
    setExpanded((s) => {
      const next = new Set(s);
      if (open ?? !next.has(id)) next.add(id);
      else next.delete(id);
      return next;
    });

  async function changeLink(link: TeacherSubjectLink, body: { type?: TeacherSubjectType; gradeScope?: GradeScope }) {
    if (pendingLinks.has(link.id)) return;
    setPendingLinks((s) => new Set(s).add(link.id));
    try {
      await updateLink.mutateAsync({ linkId: link.id, body });
      if (body.gradeScope === "SELECTED_GRADES") {
        notifyInfo(`${link.subject.name}: selected grades only`, `Choose the grades and streams for ${year.name} below.`);
        toggle(link.id, true);
      } else {
        notifySuccess(`${link.subject.name} updated`);
      }
    } catch (error) {
      notifyError(error, isApiError(error) && error.isConflict ? "Can’t restrict to selected grades" : "Couldn’t update the subject");
    } finally {
      setPendingLinks((s) => {
        const next = new Set(s);
        next.delete(link.id);
        return next;
      });
    }
  }

  const addButton = (
    <Button size="sm" onClick={() => setAddOpen(true)} disabled={!teacher.isActive || subjects.isPending}>
      <Plus /> Add subject
    </Button>
  );

  return (
    <Section
      id="subjects"
      title="Subjects and eligibility"
      description={
        <>
          Eligibility decides which teachers the generator may choose; it does not assign them to a class. Grades and streams are for{" "}
          <span className="font-medium text-foreground">{year.name}</span>.
        </>
      }
      actions={addButton}
    >
      {!teacher.isActive ? <ReadOnlyNotice>This teacher is inactive, so new subjects can’t be added. Existing subjects and eligibility can still be changed.</ReadOnlyNotice> : null}
      {!canEditEligibility && capabilities.setupLockedReason ? (
        <ReadOnlyNotice>
          {capabilities.setupLockedReason} Grade and stream eligibility for {year.name} can’t be changed. Subjects and grade scope apply to every year and can still be edited.
        </ReadOnlyNotice>
      ) : null}

      {links.isPending || grades.isPending ? (
        <TableSkeleton rows={3} columns={3} />
      ) : (links.isError && !links.data) || (grades.isError && !grades.data) ? (
        <ErrorState
          compact
          error={links.error ?? grades.error}
          title="Couldn’t load subjects and grades"
          onRetry={() => {
            void links.refetch();
            void grades.refetch();
          }}
        />
      ) : sortedLinks.length === 0 ? (
        <EmptyState
          compact
          icon={<BookOpen className="size-5" />}
          title="No subjects yet"
          description="Add the subjects this teacher is qualified to teach. Without a subject, the teacher can’t be chosen or pinned to any class."
          action={teacher.isActive ? addButton : null}
        />
      ) : (
        <div className="flex flex-col gap-3">
          {links.isError || grades.isError ? (
            <StaleDataNotice
              onRetry={() => {
                void links.refetch();
                void grades.refetch();
              }}
            />
          ) : null}
          <ul className="flex flex-col gap-3" aria-label={`Subjects of ${teacher.name}`}>
            {sortedLinks.map((link) => (
              <LinkCard
                key={link.id}
                teacherId={teacher.id}
                link={link}
                eligibility={eligibility.byLink.get(link.id)}
                eligibilityError={eligibility.errorByLink.get(link.id) ?? null}
                onRetry={() => void eligibility.refetch()}
                grades={grades.data ?? []}
                year={year}
                canEdit={canEditEligibility}
                busy={pendingLinks.has(link.id)}
                open={expanded.has(link.id)}
                onToggle={() => toggle(link.id)}
                onChange={(body) => void changeLink(link, body)}
                onRemove={() => setRemoving(link)}
              />
            ))}
          </ul>
          <p className="text-xs text-muted-foreground">
            “Selected grades” needs choices for each academic year: an entire grade, or single streams of a streamed grade. With nothing chosen the teacher is not
            eligible. “All grades” covers every grade and stream automatically. The type (primary or secondary) is used only to rank substitutes.
          </p>
        </div>
      )}

      <AddSubjectDialog
        open={addOpen}
        onOpenChange={setAddOpen}
        yearId={year.id}
        teacherId={teacher.id}
        teacherName={teacher.name}
        subjects={subjects.data ?? []}
        linkedSubjectIds={linkedSubjectIds}
        onAdded={(linkId) => toggle(linkId, true)}
      />
      <ConfirmDialog
        open={removing !== null}
        onOpenChange={(open) => (!open ? setRemoving(null) : undefined)}
        title={`Remove ${removing?.subject.name ?? "subject"}?`}
        description={`${teacher.name} will no longer be qualified for ${removing?.subject.name ?? "this subject"}, and its grade and stream eligibility in every year is removed.`}
        confirmLabel="Remove subject"
        destructive
        onConfirm={async () => {
          if (!removing) return;
          try {
            await removeLink.mutateAsync(removing.id);
            notifySuccess("Subject removed", removing.subject.name);
          } catch (error) {
            if (isApiError(error) && error.uncertain) {
              notifyError(error, "Couldn’t confirm the removal");
              return;
            }
            throw error;
          }
        }}
      >
        <p className="text-muted-foreground">If the teacher is pinned to classes for this subject, the server refuses: unpin them on the Assignments page first.</p>
      </ConfirmDialog>
    </Section>
  );
}

function LinkCard({
  teacherId,
  link,
  eligibility,
  eligibilityError,
  onRetry,
  grades,
  year,
  canEdit,
  busy,
  open,
  onToggle,
  onChange,
  onRemove,
}: {
  teacherId: string;
  link: TeacherSubjectLink;
  eligibility: LinkEligibilityResponse | undefined;
  eligibilityError: unknown;
  onRetry: () => void;
  grades: readonly EligibilityGrade[];
  year: { id: string; name: string };
  canEdit: boolean;
  busy: boolean;
  open: boolean;
  onToggle: () => void;
  onChange: (body: { type?: TeacherSubjectType; gradeScope?: GradeScope }) => void;
  onRemove: () => void;
}) {
  const lines = useMemo(() => describeSelection(normalizeSelection(selectionForYear(eligibility, year.id), grades), grades), [eligibility, year.id, grades]);
  const editorId = `eligibility-${link.id}`;
  const selected = link.gradeScope === "SELECTED_GRADES";

  return (
    <li className="rounded-xl border bg-surface shadow-card" data-testid={`link-row-${link.subject.code}`}>
      <div className="flex flex-wrap items-start justify-between gap-3 px-4 py-3">
        <div className="min-w-0 space-y-1">
          <h3 className="text-sm font-semibold text-foreground">
            {link.subject.name} <span className="font-mono text-xs font-normal text-muted-foreground">{link.subject.code}</span>
          </h3>
          <EligibilitySummary scope={link.gradeScope} lines={lines} loading={selected && !eligibility && !eligibilityError} yearName={year.name} subject={link.subject.name} />
          {eligibilityError ? (
            <p className="text-xs text-destructive">
              Couldn’t load the eligibility.{" "}
              <button type="button" className="underline" onClick={onRetry}>
                Try again
              </button>
            </p>
          ) : null}
        </div>
        <div className="flex flex-wrap items-center gap-2">
          <Select value={link.type} onValueChange={(v) => onChange({ type: v as TeacherSubjectType })} disabled={busy}>
            <SelectTrigger size="sm" className="w-32" aria-label={`${link.subject.name} type`}>
              <SelectValue />
            </SelectTrigger>
            <SelectContent>
              <SelectItem value="PRIMARY">Primary</SelectItem>
              <SelectItem value="SECONDARY">Secondary</SelectItem>
            </SelectContent>
          </Select>
          <Select value={link.gradeScope} onValueChange={(v) => onChange({ gradeScope: v as GradeScope })} disabled={busy}>
            <SelectTrigger size="sm" className="w-40" aria-label={`${link.subject.name} grade scope`}>
              <SelectValue>{GRADE_SCOPE_LABEL[link.gradeScope]}</SelectValue>
            </SelectTrigger>
            <SelectContent>
              <SelectItem value="SELECTED_GRADES">Selected grades</SelectItem>
              <SelectItem value="ALL_GRADES">All grades</SelectItem>
            </SelectContent>
          </Select>
          <Button variant="ghost" size="icon-sm" aria-label={`Remove ${link.subject.name}`} onClick={onRemove} disabled={busy}>
            <Trash2 />
          </Button>
        </div>
      </div>
      {selected ? (
        <div className="border-t px-4 py-2.5">
          <Button type="button" variant="ghost" size="sm" className="-ms-2 h-8 gap-1.5" aria-expanded={open} aria-controls={editorId} onClick={onToggle} disabled={!eligibility}>
            <ChevronDown className={cn("transition-transform", open && "rotate-180")} />
            {canEdit ? "Change grades and streams" : "Show grades and streams"}
          </Button>
          {open && eligibility ? (
            <div id={editorId} className="pt-2 pb-1.5">
              <TeacherEligibilityEditor teacherId={teacherId} link={link} eligibility={eligibility} grades={grades} year={year} canEdit={canEdit} />
            </div>
          ) : null}
        </div>
      ) : null}
    </li>
  );
}

function EligibilitySummary({ scope, lines, loading, yearName, subject }: { scope: GradeScope; lines: ReturnType<typeof describeSelection>; loading: boolean; yearName: string; subject: string }) {
  if (scope === "ALL_GRADES") return <p className="text-xs text-muted-foreground">All grades and streams</p>;
  if (loading) return <p className="text-xs text-muted-foreground">Loading eligibility…</p>;
  if (lines.length === 0) return <StatusBadge tone="warning">Not eligible for any grade in {yearName} yet</StatusBadge>;
  return (
    <ul className="flex flex-wrap gap-1.5" aria-label={`${subject}: eligible in ${yearName}`}>
      {lines.map((line) => (
        <li key={line.gradeId} className={cn("inline-flex items-center gap-1 rounded-md border px-1.5 py-0.5 text-xs", line.whole ? "bg-muted/40" : "border-primary/30 bg-primary-soft/50")}>
          <span className="font-medium text-foreground">{line.gradeName}</span>
          <span className="text-muted-foreground">· {line.detail}</span>
        </li>
      ))}
    </ul>
  );
}
