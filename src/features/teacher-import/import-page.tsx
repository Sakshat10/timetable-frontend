"use client";

import Link from "next/link";
import { useState } from "react";
import { ArrowLeft } from "lucide-react";
import { PageBody, PageHeader } from "@/components/shared/page-header";
import { ErrorState, TableSkeleton } from "@/components/shared/states";
import { useYear } from "@/features/academic-years/year-context";
import { buildRows, type DraftRow } from "./mapping";
import type { Extraction } from "./extract";
import type { RunState } from "./execute";
import type { FileKind } from "./spreadsheet";
import { useImportContext } from "./use-import";
import { UploadStep } from "./upload-step";
import { ReviewStep } from "./review-step";
import { RunStep } from "./run-step";

export interface LoadedFile {
  name: string;
  kind: FileKind;
  extraction: Extraction;
}

type Step = { name: "upload" } | { name: "review"; file: LoadedFile } | { name: "run"; file: LoadedFile; run: RunState };

/**
 * Bulk teacher import: upload → review and correct → import → summary. Nothing is written before the administrator
 * confirms the reviewed rows; files are read in the browser and never uploaded.
 */
export function TeacherImportPage() {
  const { year, basePath } = useYear();
  const { context, isLoading, error, retry } = useImportContext(year);
  const [step, setStep] = useState<Step>({ name: "upload" });
  const [rows, setRows] = useState<DraftRow[]>([]);

  const restart = () => {
    setRows([]);
    setStep({ name: "upload" });
  };

  return (
    <PageBody>
      <div>
        <Link href={`${basePath}/teachers`} className="inline-flex items-center gap-1 text-sm text-muted-foreground hover:text-foreground">
          <ArrowLeft className="size-4" aria-hidden /> Teachers
        </Link>
      </div>
      <PageHeader
        eyebrow={year.name}
        title="Import teachers"
        description="Create teachers from a spreadsheet, PDF or photo of your staff list, with the subjects they can teach and the grades they are eligible for. You review every row before anything is saved."
      />
      <Stepper current={step.name} />
      {error ? (
        <ErrorState error={error} title="Couldn’t load your school’s subjects, grades and teachers" onRetry={retry} />
      ) : isLoading || !context ? (
        <TableSkeleton rows={4} columns={3} />
      ) : step.name === "upload" ? (
        <UploadStep
          context={context}
          onLoaded={(file) => {
            setRows(buildRows(file.extraction, context));
            setStep({ name: "review", file });
          }}
        />
      ) : step.name === "review" ? (
        <ReviewStep file={step.file} rows={rows} setRows={setRows} context={context} onBack={restart} onStart={(run) => setStep({ name: "run", file: step.file, run })} />
      ) : (
        <RunStep file={step.file} rows={rows} initial={step.run} context={context} onRestart={restart} />
      )}
    </PageBody>
  );
}

const STEPS = [
  { name: "upload", label: "Upload" },
  { name: "review", label: "Review and correct" },
  { name: "run", label: "Import" },
] as const;

function Stepper({ current }: { current: Step["name"] }) {
  const index = STEPS.findIndex((s) => s.name === current);
  return (
    <ol className="flex flex-wrap items-center gap-x-3 gap-y-2 text-sm" aria-label="Import steps">
      {STEPS.map((s, i) => (
        <li key={s.name} className="flex items-center gap-3" aria-current={i === index ? "step" : undefined}>
          <span className="flex items-center gap-2">
            <span
              className={
                i < index
                  ? "flex size-6 items-center justify-center rounded-full bg-primary/15 text-xs font-semibold text-primary"
                  : i === index
                    ? "flex size-6 items-center justify-center rounded-full bg-primary text-xs font-semibold text-primary-foreground"
                    : "flex size-6 items-center justify-center rounded-full border text-xs font-medium text-muted-foreground"
              }
            >
              {i + 1}
            </span>
            <span className={i === index ? "font-medium text-foreground" : "text-muted-foreground"}>{s.label}</span>
          </span>
          {i < STEPS.length - 1 ? <span className="hidden h-px w-8 bg-border sm:block" aria-hidden /> : null}
        </li>
      ))}
    </ol>
  );
}
