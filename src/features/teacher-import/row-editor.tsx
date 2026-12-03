"use client";

import { useId } from "react";
import { AlertTriangle, CheckCircle2, Info, Plus, Trash2, XCircle } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { RadioGroup, RadioGroupItem } from "@/components/ui/radio-group";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { Sheet, SheetContent, SheetDescription, SheetFooter, SheetHeader, SheetTitle } from "@/components/ui/sheet";
import { cn } from "@/lib/utils";
import { FIELD_LABEL, type Field } from "./extract";
import { entriesFromSelection, entryKey, selectionFromEntries, type DraftRow, type GradeEntry, type ImportContext, type LinkType, type SubjectEntry } from "./mapping";
import { EligibilityPicker } from "@/features/teachers/eligibility-editor";
import { sortGrades } from "@/features/teachers/eligibility";
import type { Issue } from "./validate";

const without = (fields: Field[], ...drop: Field[]) => fields.filter((f) => !drop.includes(f));

export function RowEditor({ row, issues, context, onChange, onClose }: { row: DraftRow | null; issues: Issue[]; context: ImportContext; onChange: (row: DraftRow) => void; onClose: () => void }) {
  return (
    <Sheet open={row !== null} onOpenChange={(open) => (!open ? onClose() : undefined)}>
      <SheetContent className="gap-0 overflow-y-auto p-0 data-[side=right]:w-full data-[side=right]:sm:max-w-xl">
        {row ? <EditorBody row={row} issues={issues} context={context} onChange={onChange} onClose={onClose} /> : null}
      </SheetContent>
    </Sheet>
  );
}

function EditorBody({ row, issues, context, onChange, onClose }: { row: DraftRow; issues: Issue[]; context: ImportContext; onChange: (row: DraftRow) => void; onClose: () => void }) {
  const id = useId();
  const set = (patch: Partial<DraftRow>, edited: Field[] = []) => onChange({ ...row, ...patch, uncertain: without(row.uncertain, ...edited) });
  const grades = sortGrades(context.grades);
  const unresolvedGrades = row.grades.filter((g) => !g.gradeId || g.problem);
  const mode = row.mode ?? (row.grades.length > 0 ? "SELECTED_GRADES" : null);
  const fieldIssues = (field: Field) => issues.filter((i) => i.field === field);

  const setSubject = (key: string, patch: Partial<SubjectEntry>) =>
    set({ subjects: row.subjects.map((s) => (s.key === key ? { ...s, ...patch } : s)) }, ["primarySubject", "additionalSubjects"]);
  const setGrades = (next: GradeEntry[]) => set({ grades: next }, ["grades", "streams"]);

  return (
    <>
      <SheetHeader className="border-b px-4 py-4 pr-12 sm:px-6">
        <SheetTitle>Row {row.line}{row.name ? ` · ${row.name}` : ""}</SheetTitle>
        <SheetDescription>
          {row.source === "ocr" ? "Read by text recognition. Compare every value with the document." : "Correct anything that was read or matched wrongly."}
        </SheetDescription>
      </SheetHeader>

      <div className="space-y-6 px-4 py-5 sm:px-6">
        <IssueList issues={issues.filter((i) => i.field === "row")} />

        <section className="space-y-4" aria-labelledby={`${id}-teacher`}>
          <h3 id={`${id}-teacher`} className="text-sm font-semibold text-foreground">
            Teacher
          </h3>
          <div className="space-y-1.5">
            <Label htmlFor={`${id}-name`}>
              {FIELD_LABEL.name} <ConfidenceHint row={row} field="name" />
            </Label>
            <Input id={`${id}-name`} value={row.name} maxLength={250} onChange={(e) => set({ name: e.target.value }, ["name"])} aria-invalid={fieldIssues("name").some((i) => i.level === "error") || undefined} className={cn(isUncertain(row, "name") && "border-warning bg-warning-muted/50")} />
            <IssueList issues={fieldIssues("name")} />
          </div>
          <div className="grid gap-4 sm:grid-cols-2">
            <div className="space-y-1.5">
              <Label htmlFor={`${id}-code`}>
                {FIELD_LABEL.employeeCode} <ConfidenceHint row={row} field="employeeCode" />
              </Label>
              <Input id={`${id}-code`} value={row.employeeCode} maxLength={60} onChange={(e) => set({ employeeCode: e.target.value }, ["employeeCode"])} className={cn("font-mono", isUncertain(row, "employeeCode") && "border-warning bg-warning-muted/50")} />
            </div>
            <div className="space-y-1.5">
              <Label htmlFor={`${id}-status`}>Status</Label>
              <Select value={row.active ? "active" : "inactive"} onValueChange={(v) => set({ active: v === "active", statusInvalid: false }, ["status"])}>
                <SelectTrigger id={`${id}-status`} className="w-full">
                  <SelectValue />
                </SelectTrigger>
                <SelectContent>
                  <SelectItem value="active">Active</SelectItem>
                  <SelectItem value="inactive">Inactive</SelectItem>
                </SelectContent>
              </Select>
            </div>
          </div>
          <IssueList issues={[...fieldIssues("employeeCode"), ...fieldIssues("status")]} />
        </section>

        <section className="space-y-3 border-t pt-5" aria-labelledby={`${id}-subjects`}>
          <div>
            <h3 id={`${id}-subjects`} className="text-sm font-semibold text-foreground">
              Subjects <ConfidenceHint row={row} field="primarySubject" /> <ConfidenceHint row={row} field="additionalSubjects" />
            </h3>
            <p className="text-xs text-muted-foreground">What the teacher is qualified to teach. Grade eligibility is set below.</p>
          </div>
          {row.subjects.length === 0 ? <p className="text-sm text-muted-foreground">No subjects.</p> : null}
          <ul className="space-y-2.5">
            {row.subjects.map((entry, index) => {
              const candidates = new Set(entry.candidates);
              const options = [...context.subjects].sort((a, b) => Number(candidates.has(b.id)) - Number(candidates.has(a.id)) || a.name.localeCompare(b.name));
              return (
                <li key={entry.key} className="rounded-lg border p-3">
                  {entry.raw && entry.match !== "manual" ? (
                    <p className="mb-2 text-xs text-muted-foreground">
                      In the file: <span className="font-medium text-foreground">“{entry.raw}”</span>
                      {entry.match === "inferred" ? " · matched automatically, check it" : entry.match === "ambiguous" ? " · several subjects match" : entry.match === "unmatched" ? " · no subject matches" : ""}
                    </p>
                  ) : null}
                  <div className="flex flex-wrap items-center gap-2">
                    <Select value={entry.subjectId ?? ""} onValueChange={(v) => setSubject(entry.key, { subjectId: v, match: "manual", candidates: [] })}>
                      <SelectTrigger className={cn("w-full sm:w-auto sm:min-w-0 sm:flex-1", !entry.subjectId && "border-destructive/60")} aria-label={`Subject ${index + 1}`}>
                        <SelectValue placeholder="Choose the subject" />
                      </SelectTrigger>
                      <SelectContent>
                        {options.map((s) => (
                          <SelectItem key={s.id} value={s.id}>
                            {s.name} ({s.code}){candidates.has(s.id) ? " · possible match" : ""}
                          </SelectItem>
                        ))}
                      </SelectContent>
                    </Select>
                    <Select value={entry.type} onValueChange={(v) => setSubject(entry.key, { type: v as LinkType })}>
                      <SelectTrigger className="flex-1 sm:w-36 sm:flex-none" aria-label={`Subject ${index + 1} type`}>
                        <SelectValue />
                      </SelectTrigger>
                      <SelectContent>
                        <SelectItem value="PRIMARY">Primary</SelectItem>
                        <SelectItem value="SECONDARY">Additional</SelectItem>
                      </SelectContent>
                    </Select>
                    <Button variant="ghost" size="icon-sm" aria-label={`Remove subject ${index + 1}`} onClick={() => set({ subjects: row.subjects.filter((s) => s.key !== entry.key) }, ["primarySubject", "additionalSubjects"])}>
                      <Trash2 />
                    </Button>
                  </div>
                </li>
              );
            })}
          </ul>
          <Button
            variant="outline"
            size="sm"
            onClick={() =>
              set({ subjects: [...row.subjects, { key: entryKey(), raw: "", type: row.subjects.some((s) => s.type === "PRIMARY") ? "SECONDARY" : "PRIMARY", subjectId: null, match: "unmatched", candidates: [] }] })
            }
          >
            <Plus /> Add subject
          </Button>
          <IssueList issues={[...fieldIssues("primarySubject"), ...fieldIssues("additionalSubjects")]} />
        </section>

        <section className="space-y-3 border-t pt-5" aria-labelledby={`${id}-eligibility`}>
          <div>
            <h3 id={`${id}-eligibility`} className="text-sm font-semibold text-foreground">
              Grade eligibility in {context.yearName}
            </h3>
            <p className="text-xs text-muted-foreground">Applies to every subject of this teacher. Not needed when there are no subjects.</p>
          </div>
          <RadioGroup
            value={mode ?? ""}
            onValueChange={(v) => set({ mode: v as DraftRow["mode"], modeInvalid: false }, ["eligibilityMode"])}
            className="grid gap-2 sm:grid-cols-2"
            aria-label="Eligibility mode"
          >
            {(
              [
                ["ALL_GRADES", "All grades", "Every grade, now and later."],
                ["SELECTED_GRADES", "Selected grades", "Only the grades ticked below."],
              ] as const
            ).map(([value, title, hint]) => (
              <Label key={value} htmlFor={`${id}-${value}`} className="flex cursor-pointer items-start gap-3 rounded-lg border p-3 font-normal has-[[data-state=checked]]:border-primary/50 has-[[data-state=checked]]:bg-accent/40">
                <RadioGroupItem id={`${id}-${value}`} value={value} className="mt-0.5" />
                <span className="space-y-0.5">
                  <span className="block text-sm font-medium">{title}</span>
                  <span className="block text-xs text-muted-foreground">{hint}</span>
                </span>
              </Label>
            ))}
          </RadioGroup>
          <IssueList issues={fieldIssues("eligibilityMode")} />

          {mode !== "ALL_GRADES" ? (
            <div className="space-y-2">
              <p className="text-sm font-medium text-foreground">
                Eligible grades and streams <ConfidenceHint row={row} field="grades" />
              </p>
              <EligibilityPicker
                grades={grades}
                value={selectionFromEntries(row.grades)}
                onChange={(next) => setGrades(entriesFromSelection(next, context.grades, row.grades))}
                label={row.name || `Row ${row.line}`}
              />
              {unresolvedGrades.length > 0 ? (
                <ul className="space-y-2" aria-label="Grades that could not be matched">
                  {unresolvedGrades.map((entry) => (
                    <li key={entry.key} className="flex flex-wrap items-center gap-2 rounded-lg border border-destructive/30 bg-destructive/5 px-3 py-2 text-sm">
                      <span className="min-w-0 flex-1">
                        In the file: <span className="font-medium">“{entry.raw}”</span>
                        <span className="block text-xs text-destructive">{entry.problem ?? "No grade of this year matches. Choose the grade or streams above, then remove this line."}</span>
                      </span>
                      <Button variant="ghost" size="icon-sm" aria-label={`Remove “${entry.raw}”`} onClick={() => setGrades(row.grades.filter((e) => e.key !== entry.key))}>
                        <Trash2 />
                      </Button>
                    </li>
                  ))}
                </ul>
              ) : null}
            </div>
          ) : null}
          <IssueList issues={[...fieldIssues("grades"), ...fieldIssues("streams")]} />
        </section>
      </div>

      <SheetFooter className="sticky bottom-0 flex-row justify-end gap-2 border-t bg-background px-4 py-3 sm:px-6">
        {row.source === "ocr" && !row.verified ? (
          <>
            <Button variant="outline" onClick={onClose}>
              Close
            </Button>
            <Button
              onClick={() => {
                onChange({ ...row, verified: true, uncertain: [] });
                onClose();
              }}
            >
              <CheckCircle2 /> Confirm row
            </Button>
          </>
        ) : (
          <Button onClick={onClose}>Done</Button>
        )}
      </SheetFooter>
    </>
  );
}

const isUncertain = (row: DraftRow, field: Field) => row.uncertain.includes(field) && !row.verified;

function ConfidenceHint({ row, field }: { row: DraftRow; field: Field }) {
  if (!isUncertain(row, field)) return null;
  const confidence = row.confidence[field];
  return <span className="ms-1 rounded bg-warning-muted px-1 text-[0.7rem] font-medium text-warning-foreground">Low confidence{confidence != null ? ` ${confidence}%` : ""}</span>;
}

function IssueList({ issues }: { issues: Issue[] }) {
  if (issues.length === 0) return null;
  return (
    <ul className="space-y-1.5">
      {issues.map((issue, i) => {
        const Icon = issue.level === "error" ? XCircle : issue.level === "warning" ? AlertTriangle : Info;
        return (
          <li
            key={i}
            className={cn(
              "flex items-start gap-2 rounded-md px-2.5 py-1.5 text-xs",
              issue.level === "error" && "bg-destructive/5 text-destructive",
              issue.level === "warning" && "bg-warning-muted text-warning-foreground",
              issue.level === "review" && "bg-primary-soft/70 text-secondary-foreground",
              issue.level === "info" && "bg-muted/50 text-muted-foreground",
            )}
          >
            <Icon className="mt-px size-3.5 shrink-0" aria-hidden />
            <span>
              <span className="sr-only">{issue.level === "error" ? "Error: " : issue.level === "warning" ? "Warning: " : issue.level === "review" ? "Needs review: " : "Note: "}</span>
              {issue.message}
            </span>
          </li>
        );
      })}
    </ul>
  );
}
