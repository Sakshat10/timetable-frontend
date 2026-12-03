"use client";

import { useId, useRef, useState, type DragEvent } from "react";
import { FileSpreadsheet, FileText, Image as ImageIcon, ShieldCheck, Upload, XCircle } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Progress } from "@/components/ui/progress";
import { Panel } from "@/components/shared/stat-card";
import { cn } from "@/lib/utils";
import type { ReadProgress } from "./documents";
import type { ImportContext } from "./mapping";
import { ImportFileError, readTeacherFile } from "./read-file";
import { downloadTemplate } from "./template";
import { PendingButton } from "@/components/shared/confirm-dialog";
import { ACCEPT, MAX_FILE_BYTES } from "./spreadsheet";
import type { LoadedFile } from "./import-page";

const STAGE_LABEL: Record<ReadProgress["stage"], string> = {
  reading: "Reading the file",
  "ocr-loading": "Preparing text recognition",
  ocr: "Recognising text",
  matching: "Matching subjects and grades",
};

export function UploadStep({ context, onLoaded }: { context: ImportContext; onLoaded: (file: LoadedFile) => void }) {
  const inputId = useId();
  const input = useRef<HTMLInputElement>(null);
  const [dragging, setDragging] = useState(false);
  const [busy, setBusy] = useState<{ name: string; progress: ReadProgress } | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [templateBusy, setTemplateBusy] = useState(false);

  async function accept(file: File | undefined) {
    if (!file || busy) return;
    setError(null);
    setBusy({ name: file.name, progress: { stage: "reading", progress: 0 } });
    try {
      const { kind, extraction } = await readTeacherFile(file, (progress) => setBusy({ name: file.name, progress }));
      if (extraction.missing.length > 0 || extraction.records.length === 0) {
        setError(
          extraction.missing.length > 0
            ? "No “Teacher name” column was found. The first rows of the file must contain column headings such as Teacher name, Employee code, Primary subject and Eligible grades. Download the template to see the expected layout."
            : "The file has column headings but no teacher rows below them.",
        );
        return;
      }
      onLoaded({ name: file.name, kind, extraction });
    } catch (e) {
      setError(e instanceof ImportFileError ? e.message : "The file could not be read. Please try again.");
    } finally {
      setBusy(null);
      if (input.current) input.current.value = "";
    }
  }

  function onDrop(event: DragEvent<HTMLDivElement>) {
    event.preventDefault();
    setDragging(false);
    if (event.dataTransfer.files.length > 1) {
      setError("Drop one file at a time.");
      return;
    }
    void accept(event.dataTransfer.files[0]);
  }

  const percent = busy ? Math.round(Math.min(1, Math.max(0, busy.progress.progress)) * 100) : 0;

  return (
    <div className="grid gap-6 lg:grid-cols-[minmax(0,1fr)_20rem]">
      <Panel className="space-y-5">
        <div
          onDragOver={(e) => {
            e.preventDefault();
            if (!busy) setDragging(true);
          }}
          onDragLeave={() => setDragging(false)}
          onDrop={onDrop}
          className={cn(
            "flex flex-col items-center justify-center gap-3 rounded-xl border-2 border-dashed px-6 py-12 text-center transition-colors",
            dragging ? "border-primary bg-primary-soft/60" : "border-border bg-muted/30",
            busy && "opacity-90",
          )}
          data-testid="import-dropzone"
        >
          {busy ? (
            <div className="w-full max-w-sm space-y-3" role="status" aria-live="polite">
              <p className="truncate text-sm font-medium text-foreground">{busy.name}</p>
              <Progress value={percent} aria-label={STAGE_LABEL[busy.progress.stage]} />
              <p className="text-sm text-muted-foreground">
                {busy.progress.detail ?? STAGE_LABEL[busy.progress.stage]}
                {busy.progress.stage === "ocr" ? ` · ${percent}%` : ""}
              </p>
              {busy.progress.stage === "ocr" || busy.progress.stage === "ocr-loading" ? (
                <p className="text-xs text-muted-foreground">Scanned documents take a little longer: the text is recognised on this device.</p>
              ) : null}
            </div>
          ) : (
            <>
              <span className="flex size-12 items-center justify-center rounded-full bg-primary-soft text-primary">
                <Upload className="size-5" aria-hidden />
              </span>
              <div className="space-y-1">
                <p className="text-base font-medium text-foreground">Drag and drop your teacher list here</p>
                <p className="text-sm text-muted-foreground">or choose it from your computer</p>
              </div>
              <Button onClick={() => input.current?.click()}>Browse files</Button>
              <input
                ref={input}
                id={inputId}
                type="file"
                accept={ACCEPT}
                className="sr-only"
                aria-label="Teacher list file"
                tabIndex={-1}
                onChange={(e) => void accept(e.target.files?.[0])}
              />
              <p className="text-xs text-muted-foreground">Excel (.xlsx, .xls), CSV, PDF, JPG or PNG · up to {MAX_FILE_BYTES / 1024 / 1024} MB · PDFs up to 10 pages</p>
            </>
          )}
        </div>

        {error ? (
          <div role="alert" className="flex items-start gap-2.5 rounded-xl border border-destructive/30 bg-destructive/5 px-3.5 py-3 text-sm text-destructive">
            <XCircle className="mt-0.5 size-4 shrink-0" aria-hidden />
            <span>{error}</span>
          </div>
        ) : null}

        <div className="grid gap-3 sm:grid-cols-3">
          <FormatCard icon={FileSpreadsheet} title="Spreadsheets" body="Excel and CSV are read exactly as they are." />
          <FormatCard icon={FileText} title="PDF" body="Text is read directly; scanned pages are read by text recognition." />
          <FormatCard icon={ImageIcon} title="Photos and scans" body="JPG or PNG. Recognised text is checked by you before import." />
        </div>
      </Panel>

      <div className="space-y-4">
        <Panel className="space-y-3">
          <h2 className="text-sm font-semibold text-foreground">Start from the template</h2>
          <p className="text-sm text-muted-foreground">
            An Excel file with the expected columns and example teachers, plus your school’s subjects and the grades of {context.yearName} for reference.
          </p>
          <PendingButton
            variant="outline"
            className="w-full"
            pending={templateBusy}
            onClick={async () => {
              setTemplateBusy(true);
              try {
                await downloadTemplate(context);
              } catch {
                setError("The template could not be created. Please try again.");
              } finally {
                setTemplateBusy(false);
              }
            }}
          >
            <FileSpreadsheet /> Download template
          </PendingButton>
        </Panel>
        <Panel className="space-y-2.5 text-sm text-muted-foreground">
          <h2 className="text-sm font-semibold text-foreground">What is imported</h2>
          <ul className="list-disc space-y-1.5 pl-4">
            <li>Teacher name (required), employee code and status.</li>
            <li>Subjects the teacher can teach (primary and additional).</li>
            <li>Grade eligibility: all grades, or selected grades of {context.yearName}.</li>
            <li>Not imported: email addresses (not stored) and class assignments (made in Assignments or at generation).</li>
          </ul>
          <p className="flex items-start gap-2 border-t pt-3 text-xs">
            <ShieldCheck className="mt-0.5 size-4 shrink-0 text-success" aria-hidden />
            Your file stays on this device: it is read in the browser and never uploaded. Only the teachers you confirm are saved.
          </p>
        </Panel>
      </div>
    </div>
  );
}

function FormatCard({ icon: Icon, title, body }: { icon: typeof Upload; title: string; body: string }) {
  return (
    <div className="flex items-start gap-3 rounded-lg border p-3">
      <Icon className="mt-0.5 size-4 shrink-0 text-primary" aria-hidden />
      <div className="space-y-0.5">
        <p className="text-sm font-medium text-foreground">{title}</p>
        <p className="text-xs text-muted-foreground">{body}</p>
      </div>
    </div>
  );
}
