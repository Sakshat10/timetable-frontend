/**
 * What went wrong with one import step, in words an administrator can act on (pure).
 *
 * The API client marks a WRITE "uncertain" for a network error, a timeout AND a 500/502/504 answer: the request may have been applied.
 * The import used to report all of these as "the connection failed", which hid server errors. Here every case is told apart; the
 * server's own message is used where it is safe (validation, not found, conflicts), never raw internals (5xx text is not exposed).
 */
import { isApiError } from "@/lib/api/errors";

export type FailureKind =
  | "network"
  | "timeout"
  | "server"
  | "auth"
  | "forbidden"
  | "validation"
  | "not-draft"
  | "duplicate"
  | "missing-year"
  | "missing-subject"
  | "missing-grade"
  | "missing-stream"
  | "missing-teacher"
  | "rate-limit"
  | "unknown";

export interface Failure {
  kind: FailureKind;
  message: string;
  /** The write may have been applied: check the backend before calling it failed or sending it again. */
  uncertain: boolean;
  /** Nothing else can succeed (the session ended): the run stops. */
  fatal: boolean;
  /** Counts towards stopping the run when the server keeps failing. */
  serverSide: boolean;
}

export const FAILURE_LABEL: Record<FailureKind, string> = {
  network: "Connection failed",
  timeout: "No answer in time",
  server: "Server error",
  auth: "Session ended",
  forbidden: "Not allowed",
  validation: "Refused by the server",
  "not-draft": "Year is not a draft",
  duplicate: "Already exists",
  "missing-year": "Academic year not found",
  "missing-subject": "Subject not found",
  "missing-grade": "Grade not found",
  "missing-stream": "Stream not found",
  "missing-teacher": "Teacher not found",
  "rate-limit": "Too many requests",
  unknown: "Unexpected error",
};

export function classifyFailure(error: unknown): Failure {
  const base = { uncertain: false, fatal: false, serverSide: false };
  if (!isApiError(error)) return { ...base, kind: "unknown", message: "Something went wrong in the browser. Retry; completed steps are kept." };
  const { status, message } = error;
  if (status === 0) {
    return error.code === "TIMEOUT"
      ? { ...base, kind: "timeout", uncertain: error.uncertain, serverSide: true, message: "The server did not answer in time, so it is not known whether this was saved." }
      : { ...base, kind: "network", uncertain: error.uncertain, serverSide: true, message: "No answer from the server (the connection failed), so it is not known whether this was saved." };
  }
  if (status >= 500) {
    const busy = status === 503 && !error.uncertain;
    return {
      ...base,
      kind: "server",
      uncertain: error.uncertain,
      serverSide: true,
      message: busy ? `${message} (HTTP 503)` : `The server reported an internal error (HTTP ${status}). The details are in the server log; nothing was confirmed.`,
    };
  }
  if (status === 401) return { ...base, kind: "auth", fatal: true, message: "Your session has ended. Sign in again in another tab, then choose Retry: completed steps are kept." };
  if (status === 403) return { ...base, kind: "forbidden", message: "This record belongs to another school or is not accessible with your account." };
  if (status === 429) return { ...base, kind: "rate-limit", serverSide: true, message: `${message}${error.retryAfterMs ? ` Try again in about ${Math.ceil(error.retryAfterMs / 1000)} seconds.` : ""}` };
  if (status === 409) return { ...base, kind: "duplicate", message };
  if (status === 404) {
    const kind: FailureKind = /academic year/i.test(message)
      ? "missing-year"
      : /stream/i.test(message)
        ? "missing-stream"
        : /grade/i.test(message)
          ? "missing-grade"
          : /subject/i.test(message) && !/teacher-subject|teacher subject/i.test(message)
            ? "missing-subject"
            : "missing-teacher";
    return { ...base, kind, message };
  }
  if (status === 400 && /DRAFT/.test(message)) return { ...base, kind: "not-draft", message };
  if (status === 400 && /academic year/i.test(message)) return { ...base, kind: "missing-year", message };
  return { ...base, kind: status >= 400 && status < 500 ? "validation" : "unknown", message };
}

/** Text for a step that was checked on the server after an uncertain or conflicting answer and found NOT saved. */
export const notSaved = (failure: Failure) => `${FAILURE_LABEL[failure.kind]}: ${failure.message.replace(/,? so it is not known whether this was saved\.?|; nothing was confirmed\.?/, ".")} Checked on the server: not saved.`;
