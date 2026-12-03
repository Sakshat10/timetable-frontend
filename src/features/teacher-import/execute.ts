/**
 * Import execution with the EXISTING endpoints only (no bulk import endpoint exists):
 *   1. POST /teachers/bulk (≤100 rows, atomic, Idempotency-Key) creates the NEW teachers, active. Rows that match an existing teacher
 *      (same employee code and name, a re-uploaded roster) are not created again: they are completed.
 *   2. per teacher, per subject: POST /teachers/:id/subjects {subjectId, type, gradeScope}
 *   3. per SELECTED_GRADES link: POST /teacher-subjects/:id/grades {gradeId} for each ENTIRE grade, and
 *      POST /teacher-subjects/:id/streams {streamId} for each single stream. Both only ADD: an import never removes eligibility.
 *   4. rows marked Inactive (new teachers only): PATCH /teachers/:id {isActive:false}, after 2 and 3 (an inactive teacher cannot
 *      receive subjects, so deactivating earlier would block a retry).
 *
 * A step is "done" only when the backend confirmed it, or when it was CHECKED on the backend afterwards. After an uncertain answer
 * (no response, timeout, 500/502/504) or a conflict (409), the backend is read before the step is called failed or sent again:
 *  - teacher batch: re-sent with the SAME key and body, which returns the stored result (`replayed`); never created twice;
 *  - subject link: GET /teachers/:id/subjects, reused when present;
 *  - entire grade: GET /teacher-subjects/:id/grades; single stream: GET /teacher-subjects/:id/streams (or its grade, which covers it);
 *  - deactivation: GET /teachers/:id.
 * The run stops (nothing more is sent) when the session ends, or after repeated server-side failures; finished steps are kept and
 * Retry continues from there. Section-subject-teacher assignments are never created.
 */
import { isApiError } from "@/lib/api/errors";
import { classifyFailure, FAILURE_LABEL, notSaved, type Failure, type FailureKind } from "./failures";
import type { GradeScope, LinkType } from "./mapping";

export const MAX_BATCH = 100;
export const ROW_CONCURRENCY = 4;
/** Consecutive server-side failures (5xx, no answer, timeout, rate limit) after which the run stops instead of repeating them. */
export const STOP_AFTER_SERVER_FAILURES = 3;

export interface PlannedLink {
  subjectId: string;
  subjectLabel: string;
  type: LinkType;
  gradeScope: GradeScope;
  academicYearId: string;
  /** Entire grades (every stream). */
  grades: { gradeId: string; label: string }[];
  /** Single streams of streamed grades (never streams of a grade in `grades`). */
  streams: { streamId: string; gradeId: string; label: string }[];
}
export interface PlannedRow {
  rowId: string;
  line: number;
  name: string;
  employeeCode: string | null;
  deactivate: boolean;
  /** An existing teacher of the school (same employee code and name): completed, never created again, never deactivated. */
  existingTeacherId?: string;
  links: PlannedLink[];
  warnings: string[];
}

export type StepState = "pending" | "done" | "failed";
export interface Step {
  state: StepState;
  error: string | null;
  kind: FailureKind | null;
  /** How "done" was established when it was not a plain success ("already existed", "checked on the server"). */
  note: string | null;
}
const pending = (): Step => ({ state: "pending", error: null, kind: null, note: null });
const done = (note: string | null = null): Step => ({ state: "done", error: null, kind: null, note });
const failed = (failure: Failure, error = failure.message): Step => ({ state: "failed", error, kind: failure.kind, note: null });

export interface GradeRun extends Step {
  gradeId: string;
  label: string;
}
export interface StreamRun extends Step {
  streamId: string;
  gradeId: string;
  label: string;
}
export interface LinkRun extends Omit<PlannedLink, "grades" | "streams">, Step {
  linkId: string | null;
  grades: GradeRun[];
  streams: StreamRun[];
}
export interface RowRun {
  plan: PlannedRow;
  teacherId: string | null;
  create: Step & { /** A definitive refusal (e.g. the code was taken meanwhile): retrying cannot help. */ permanent: boolean };
  links: LinkRun[];
  deactivate: Step | null;
}
export interface Batch {
  key: string;
  rowIds: string[];
  body: { name: string; employeeCode: string | null }[];
  state: "pending" | "done" | "failed" | "uncertain";
}
export interface RunState {
  rows: RowRun[];
  batches: Batch[];
  running: boolean;
  /** Why the run stopped early (session ended, the server keeps failing); null when it ran to the end. */
  stopped: { kind: FailureKind; message: string } | null;
}

export interface ImportApi {
  createTeachers(body: { name: string; employeeCode: string | null }[], key: string): Promise<{ teachers: { id: string }[]; replayed: boolean }>;
  linkSubject(teacherId: string, body: { subjectId: string; type: LinkType; gradeScope: GradeScope }): Promise<{ id: string }>;
  listLinks(teacherId: string): Promise<{ id: string; subjectId: string }[]>;
  addGrade(linkId: string, gradeId: string): Promise<unknown>;
  listGrades(linkId: string): Promise<{ gradeId: string }[]>;
  addStream(linkId: string, streamId: string): Promise<unknown>;
  listStreams(linkId: string): Promise<{ streamId: string }[]>;
  deactivate(teacherId: string): Promise<unknown>;
  isActive(teacherId: string): Promise<boolean>;
}

export function initialRun(plan: PlannedRow[]): RunState {
  return {
    running: false,
    stopped: null,
    batches: [],
    rows: plan.map((p) => ({
      plan: p,
      teacherId: p.existingTeacherId ?? null,
      create: { ...(p.existingTeacherId ? done("Existing teacher: completed, not created again") : pending()), permanent: false },
      links: p.links.map((l) => ({
        ...l,
        ...pending(),
        linkId: null,
        grades: l.grades.map((g) => ({ ...g, ...pending() })),
        streams: l.streams.map((s) => ({ ...s, ...pending() })),
      })),
      deactivate: p.deactivate && !p.existingTeacherId ? pending() : null,
    })),
  };
}

export type RowOutcome = "pending" | "imported" | "incomplete" | "failed";

const rowSteps = (row: RowRun): Step[] => [...row.links.flatMap((l) => [l, ...l.grades, ...l.streams]), ...(row.deactivate ? [row.deactivate] : [])];

/**
 * imported: every step confirmed. incomplete: the teacher exists but something is missing (failed, or not attempted because the run
 * stopped). failed: the teacher was not created. pending: not attempted yet (or still running).
 */
export function rowOutcome(row: RowRun, running = false): RowOutcome {
  if (!row.teacherId) return row.create.state === "failed" ? "failed" : "pending";
  const steps = rowSteps(row);
  if (steps.every((s) => s.state === "done")) return "imported";
  if (steps.some((s) => s.state === "failed")) return "incomplete";
  return running ? "pending" : "incomplete";
}

/** What is still missing for an incomplete row, in words (for the summary and the report). */
export function missingSteps(row: RowRun): string[] {
  const out: string[] = [];
  const why = (step: Step, fallback: string) => step.error ?? fallback;
  for (const link of row.links) {
    if (link.state !== "done") {
      out.push(`${link.subjectLabel}: ${why(link, "not attempted (the import stopped)")}`);
      continue;
    }
    for (const g of link.grades) if (g.state !== "done") out.push(`${link.subjectLabel} in ${g.label}: ${why(g, "not attempted (the import stopped)")}`);
    for (const s of link.streams) if (s.state !== "done") out.push(`${link.subjectLabel} in ${s.label}: ${why(s, "not attempted (the import stopped)")}`);
  }
  if (row.deactivate && row.deactivate.state !== "done") out.push(row.deactivate.error ? `Deactivation: ${row.deactivate.error}` : "Still active: it is deactivated once the steps above succeed");
  return out;
}

interface Context {
  api: ImportApi;
  state: RunState;
  emit: () => void;
  serverFailures: number;
}

/** Records a failure for the stop rule; returns true when the run must stop now. */
function noteFailure(ctx: Context, failure: Failure): boolean {
  if (failure.fatal) ctx.state.stopped ??= { kind: failure.kind, message: failure.message };
  else if (failure.serverSide) {
    ctx.serverFailures++;
    if (ctx.serverFailures >= STOP_AFTER_SERVER_FAILURES)
      ctx.state.stopped ??= {
        kind: failure.kind,
        message: `${FAILURE_LABEL[failure.kind]}: ${failure.message} This happened ${ctx.serverFailures} times in a row, so the import stopped instead of sending more requests. Completed steps are kept; when the server works again, choose Retry.`,
      };
  }
  return ctx.state.stopped !== null;
}
const noteSuccess = (ctx: Context) => {
  ctx.serverFailures = 0;
};

/**
 * Runs (or resumes) the import. Mutates `state` in place and calls `onUpdate` after every step with a fresh copy for
 * rendering. Safe to call again after it returns: only unfinished steps run, and uncertain ones are checked first.
 */
export async function runImport(state: RunState, api: ImportApi, onUpdate: (snapshot: RunState) => void, newKey: () => string = () => crypto.randomUUID()): Promise<RunState> {
  const ctx: Context = { api, state, emit: () => onUpdate(structuredClone(state)), serverFailures: 0 };
  state.running = true;
  state.stopped = null;
  ctx.emit();
  try {
    await createTeachers(ctx, newKey);
    await pool(
      state.rows.filter((r) => r.teacherId),
      ROW_CONCURRENCY,
      (row) => completeRow(ctx, row),
      () => state.stopped !== null,
    );
  } finally {
    state.running = false;
    ctx.emit();
  }
  return state;
}

async function createTeachers(ctx: Context, newKey: () => string) {
  const { state } = ctx;
  const byId = new Map(state.rows.map((r) => [r.plan.rowId, r]));
  // 1. An earlier batch whose outcome is unknown is re-sent EXACTLY (same key, same body): the backend returns its stored result.
  for (const batch of state.batches.filter((b) => b.state === "uncertain")) {
    if (!(await sendBatch(ctx, batch, byId))) return;
  }
  // 2. New batches for rows that still need a teacher. A batch refused because of some rows marks those rows as permanently failed;
  //    the others go again in a new batch (new key, different body).
  for (;;) {
    if (state.stopped) return;
    const waiting = state.rows.filter((r) => !r.teacherId && !r.create.permanent && !state.batches.some((b) => b.state === "uncertain" && b.rowIds.includes(r.plan.rowId)));
    if (waiting.length === 0) return;
    const chunk = waiting.slice(0, MAX_BATCH);
    const batch: Batch = { key: `teacher-import-${newKey()}`, rowIds: chunk.map((r) => r.plan.rowId), body: chunk.map((r) => ({ name: r.plan.name, employeeCode: r.plan.employeeCode })), state: "pending" };
    state.batches.push(batch);
    if (!(await sendBatch(ctx, batch, byId))) return;
  }
}

/** Returns false when the creation phase must stop (uncertain outcome or a refusal that is not about specific rows). */
async function sendBatch(ctx: Context, batch: Batch, byId: Map<string, RowRun>): Promise<boolean> {
  const rows = batch.rowIds.map((id) => byId.get(id)!);
  try {
    const result = await ctx.api.createTeachers(batch.body, batch.key);
    if (result.teachers.length !== rows.length) throw new Error("The server returned a different number of teachers than were sent.");
    rows.forEach((row, i) => {
      row.teacherId = result.teachers[i]!.id;
      row.create = { ...done(result.replayed ? "Created by an earlier attempt (confirmed by the server)" : null), permanent: false };
    });
    batch.state = "done";
    noteSuccess(ctx);
    ctx.emit();
    return true;
  } catch (error) {
    const failure = classifyFailure(error);
    if (failure.uncertain) {
      batch.state = "uncertain";
      for (const row of rows) row.create = { ...failed(failure, `${FAILURE_LABEL[failure.kind]}: ${failure.message} Retry re-sends the same request: the server answers with what it saved, so nothing is created twice.`), permanent: false };
      noteFailure(ctx, failure);
      ctx.emit();
      return false;
    }
    batch.state = "failed";
    const rowErrors = new Map<number, string>();
    if (isApiError(error)) {
      for (const [path, messages] of Object.entries(error.fieldErrors)) {
        const match = /^teachers\.(\d+)\./.exec(path);
        if (match) rowErrors.set(Number(match[1]), messages[0] ?? error.message);
      }
    }
    if (rowErrors.size > 0) {
      rows.forEach((row, i) => {
        const own = rowErrors.get(i);
        row.create = own ? { ...failed({ ...failure, kind: failure.kind === "duplicate" ? "duplicate" : "validation" }, own), permanent: true } : { ...pending(), permanent: false };
      });
      ctx.emit();
      return true; // the others are retried at once in a new batch
    }
    for (const row of rows) row.create = { ...failed(failure, `${FAILURE_LABEL[failure.kind]}: ${failure.message}`), permanent: false };
    noteFailure(ctx, failure);
    ctx.emit();
    return false;
  }
}

/**
 * Sends one write. On success: done. On an uncertain answer or a conflict: `verify` reads the backend; done only if it shows the
 * result, otherwise failed with the real reason. On any other answer: failed with the classified reason.
 */
async function attempt(ctx: Context, write: () => Promise<unknown>, verify: () => Promise<boolean>, already: string): Promise<Step> {
  try {
    await write();
    noteSuccess(ctx);
    return done();
  } catch (error) {
    const failure = classifyFailure(error);
    if (failure.uncertain || failure.kind === "duplicate") {
      try {
        if (await verify()) {
          if (failure.uncertain) noteFailure(ctx, failure);
          return done(failure.kind === "duplicate" ? already : "Saved (the answer was lost; checked on the server)");
        }
      } catch (verifyError) {
        const second = classifyFailure(verifyError);
        noteFailure(ctx, second);
        return failed(second, `${FAILURE_LABEL[failure.kind]}: ${failure.message} It could not be checked (${FAILURE_LABEL[second.kind].toLowerCase()}): Retry checks again before sending anything.`);
      }
      noteFailure(ctx, failure);
      return failed(failure, failure.kind === "duplicate" ? `${FAILURE_LABEL.duplicate}: ${failure.message}` : notSaved(failure));
    }
    noteFailure(ctx, failure);
    return failed(failure, `${FAILURE_LABEL[failure.kind]}: ${failure.message}`);
  }
}

async function completeRow(ctx: Context, row: RowRun) {
  const { api, state } = ctx;
  const teacherId = row.teacherId!;
  for (const link of row.links) {
    if (state.stopped) return;
    if (link.state !== "done") {
      let created: string | null = null;
      const findLink = async () => (await api.listLinks(teacherId)).find((l) => l.subjectId === link.subjectId)?.id ?? null;
      const result = await attempt(
        ctx,
        async () => {
          created = (await api.linkSubject(teacherId, { subjectId: link.subjectId, type: link.type, gradeScope: link.gradeScope })).id;
        },
        async () => {
          created = await findLink();
          return created !== null;
        },
        "Already linked: the existing subject link is used (its type and grade scope are not changed)",
      );
      Object.assign(link, result);
      link.linkId = result.state === "done" ? created : null;
      ctx.emit();
    }
    if (link.state !== "done" || !link.linkId) continue;
    const linkId = link.linkId;
    for (const grade of link.grades) {
      if (state.stopped) return;
      if (grade.state === "done") continue;
      Object.assign(
        grade,
        await attempt(
          ctx,
          () => api.addGrade(linkId, grade.gradeId),
          async () => (await api.listGrades(linkId)).some((g) => g.gradeId === grade.gradeId),
          "Already eligible for the entire grade",
        ),
      );
      ctx.emit();
    }
    for (const stream of link.streams) {
      if (state.stopped) return;
      if (stream.state === "done") continue;
      Object.assign(
        stream,
        await attempt(
          ctx,
          () => api.addStream(linkId, stream.streamId),
          // A 409 is also answered when the stream's grade is already covered as a whole: that teacher IS eligible for the stream.
          async () => (await api.listStreams(linkId)).some((s) => s.streamId === stream.streamId) || (await api.listGrades(linkId)).some((g) => g.gradeId === stream.gradeId),
          "Already eligible (this stream, or the entire grade)",
        ),
      );
      ctx.emit();
    }
  }
  const eligibilityDone = row.links.every((l) => l.state === "done" && l.grades.every((g) => g.state === "done") && l.streams.every((s) => s.state === "done"));
  if (row.deactivate && row.deactivate.state !== "done" && eligibilityDone && !state.stopped) {
    row.deactivate = await attempt(ctx, () => api.deactivate(teacherId), async () => !(await api.isActive(teacherId)), "Already inactive");
    ctx.emit();
  }
}

async function pool<T>(items: T[], size: number, task: (item: T) => Promise<void>, stop: () => boolean) {
  let next = 0;
  const workers = Array.from({ length: Math.min(size, items.length) }, async () => {
    while (next < items.length && !stop()) {
      const item = items[next++]!;
      await task(item);
    }
  });
  await Promise.all(workers);
}

export interface RunSummary {
  total: number;
  imported: number;
  incomplete: number;
  failed: number;
  pending: number;
  /** Rows that were completed (existing teachers) rather than created. */
  existing: number;
}
export function summariseRun(state: RunState): RunSummary {
  const s: RunSummary = { total: state.rows.length, imported: 0, incomplete: 0, failed: 0, pending: 0, existing: 0 };
  for (const row of state.rows) {
    s[rowOutcome(row, state.running)]++;
    if (row.plan.existingTeacherId) s.existing++;
  }
  return s;
}

export function canRetry(state: RunState): boolean {
  return (
    !state.running &&
    state.rows.some((r) => {
      const outcome = rowOutcome(r);
      return outcome === "incomplete" || outcome === "pending" || (outcome === "failed" && !r.create.permanent);
    })
  );
}
