import { describe, expect, it } from "vitest";
import { ApiError, networkError } from "@/lib/api/errors";
import { canRetry, initialRun, missingSteps, rowOutcome, runImport, summariseRun, type ImportApi, type PlannedLink, type PlannedRow } from "./execute";
import { classifyFailure } from "./failures";
import { id } from "./fixtures.test-helpers";

const apiError = (status: number, message: string, extra: Partial<ConstructorParameters<typeof ApiError>[0]> = {}) =>
  new ApiError({ status, code: null, message, fieldErrors: {}, details: {}, retryAfterMs: null, uncertain: status >= 500 && status !== 501, ...extra });
const GENERIC = "The server could not complete the request. Please try again in a moment.";

/**
 * An in-memory backend with the real rules: atomic idempotent bulk create; unique links, grades and streams (409); an inactive teacher
 * cannot get a link (400); a stream row is refused while its grade is covered (409). `failures` can refuse a call BEFORE it is applied,
 * and `afterApply` can lose the answer AFTER it was applied (the 500/no-response cases).
 */
function fakeBackend() {
  const teachers = new Map<string, { name: string; code: string | null; active: boolean }>();
  const links = new Map<string, { teacherId: string; subjectId: string; grades: Set<string>; streams: Set<string> }>();
  const keys = new Map<string, { body: string; ids: string[] }>();
  const calls: string[] = [];
  const failures: ((call: string) => unknown)[] = [];
  const afterApply: ((call: string) => unknown)[] = [];
  let n = 0;
  const before = (call: string) => {
    calls.push(call);
    for (const f of failures) {
      const error = f(call);
      if (error) throw error;
    }
  };
  const after = (call: string) => {
    for (const f of afterApply) {
      const error = f(call);
      if (error) throw error;
    }
  };
  const streamGrade = (streamId: string) => streamId.replace("stream-", "grade-").replace(/-[a-z]+$/, "");
  const api: ImportApi = {
    async createTeachers(body, key) {
      before(`create:${key}`);
      const stored = keys.get(key);
      if (stored) {
        if (stored.body !== JSON.stringify(body)) throw apiError(409, "Idempotency-Key reused with a different body");
        return { teachers: stored.ids.map((tid) => ({ id: tid })), replayed: true };
      }
      const ids = body.map((t) => {
        const tid = id(5000 + ++n);
        teachers.set(tid, { name: t.name, code: t.employeeCode, active: true });
        return tid;
      });
      keys.set(key, { body: JSON.stringify(body), ids });
      after(`create:${key}`);
      return { teachers: ids.map((tid) => ({ id: tid })), replayed: false };
    },
    async linkSubject(teacherId, body) {
      before(`link:${teacherId}:${body.subjectId}`);
      if (!teachers.get(teacherId)!.active) throw apiError(400, "Cannot add a subject to an inactive teacher. Reactivate the teacher first.");
      if ([...links.values()].some((l) => l.teacherId === teacherId && l.subjectId === body.subjectId)) throw apiError(409, "This subject is already assigned to this teacher");
      const linkId = id(7000 + ++n);
      links.set(linkId, { teacherId, subjectId: body.subjectId, grades: new Set(), streams: new Set() });
      after(`link:${teacherId}:${body.subjectId}`);
      return { id: linkId };
    },
    async listLinks(teacherId) {
      calls.push(`list-links:${teacherId}`);
      return [...links.entries()].filter(([, l]) => l.teacherId === teacherId).map(([lid, l]) => ({ id: lid, subjectId: l.subjectId }));
    },
    async addGrade(linkId, gradeId) {
      before(`grade:${linkId}:${gradeId}`);
      const link = links.get(linkId)!;
      if (link.grades.has(gradeId)) throw apiError(409, "This teacher subject is already eligible for this grade");
      link.grades.add(gradeId);
      for (const s of [...link.streams]) if (streamGrade(s) === gradeId) link.streams.delete(s); // the entire grade replaces its streams
      after(`grade:${linkId}:${gradeId}`);
    },
    async listGrades(linkId) {
      calls.push(`list-grades:${linkId}`);
      return [...links.get(linkId)!.grades].map((gradeId) => ({ gradeId }));
    },
    async addStream(linkId, streamId) {
      before(`stream:${linkId}:${streamId}`);
      const link = links.get(linkId)!;
      if (link.streams.has(streamId)) throw apiError(409, "This teacher subject is already eligible for this stream");
      if (link.grades.has(streamGrade(streamId))) throw apiError(409, "This teacher subject is already eligible for the whole grade (all its streams), so a stream eligibility would be redundant.");
      link.streams.add(streamId);
      after(`stream:${linkId}:${streamId}`);
    },
    async listStreams(linkId) {
      calls.push(`list-streams:${linkId}`);
      return [...links.get(linkId)!.streams].map((streamId) => ({ streamId }));
    },
    async deactivate(teacherId) {
      before(`deactivate:${teacherId}`);
      teachers.get(teacherId)!.active = false;
      after(`deactivate:${teacherId}`);
    },
    async isActive(teacherId) {
      return teachers.get(teacherId)!.active;
    },
  };
  return { api, teachers, links, keys, calls, failures, afterApply };
}

const YEAR = id(900);
const MATH = id(101);
const PHY = id(106);
const ACC = id(105);
const G6 = "grade-6";
const G7 = "grade-7";
const G11 = "grade-11";
const COM11 = "stream-11-com";
const SCI11 = "stream-11-sci";

const link = (subjectId: string, grades: string[], streams: string[] = [], extra: Partial<PlannedLink> = {}): PlannedLink => ({
  subjectId,
  subjectLabel: subjectId === ACC ? "Account (ACC)" : subjectId === PHY ? "Physics (PHY)" : "Mathematics (MATH)",
  type: "PRIMARY",
  gradeScope: "SELECTED_GRADES",
  academicYearId: YEAR,
  grades: grades.map((g) => ({ gradeId: g, label: g.replace("grade-", "Grade ") })),
  streams: streams.map((s) => ({ streamId: s, gradeId: G11, label: s === COM11 ? "Grade 11 Commerce" : "Grade 11 Science" })),
  ...extra,
});
const plan = (n: number, links: PlannedLink[], extra: Partial<PlannedRow> = {}): PlannedRow => ({ rowId: `r${n}`, line: n + 1, name: `Teacher ${n}`, employeeCode: `T${n}`, deactivate: false, warnings: [], links, ...extra });
const noop = () => undefined;
const own = (backend: ReturnType<typeof fakeBackend>, teacherId: string | null) => [...backend.links.values()].filter((l) => l.teacherId === teacherId);

describe("failure classification (never 'connection failed' for everything)", () => {
  it("tells the cases apart, without server internals", () => {
    expect(classifyFailure(networkError("POST", false))).toMatchObject({ kind: "network", uncertain: true, serverSide: true });
    expect(classifyFailure(networkError("POST", true))).toMatchObject({ kind: "timeout", uncertain: true });
    const server = classifyFailure(apiError(500, GENERIC));
    expect(server).toMatchObject({ kind: "server", uncertain: true, serverSide: true });
    expect(server.message).toBe("The server reported an internal error (HTTP 500). The details are in the server log; nothing was confirmed.");
    expect(server.message).not.toMatch(/connection/);
    expect(classifyFailure(apiError(401, "Invalid or expired session"))).toMatchObject({ kind: "auth", fatal: true });
    expect(classifyFailure(apiError(403, "You do not have access to this grade"))).toMatchObject({ kind: "forbidden" });
    expect(classifyFailure(apiError(400, "Teacher grade eligibility can only be modified while the academic year is in DRAFT status")).kind).toBe("not-draft");
    expect(classifyFailure(apiError(400, "Invalid grade ID format")).kind).toBe("validation");
    expect(classifyFailure(apiError(409, "This teacher subject is already eligible for this grade")).kind).toBe("duplicate");
    expect(classifyFailure(apiError(404, "Grade not found")).kind).toBe("missing-grade");
    expect(classifyFailure(apiError(404, "Stream not found")).kind).toBe("missing-stream");
    expect(classifyFailure(apiError(404, "Subject not found")).kind).toBe("missing-subject");
    expect(classifyFailure(apiError(404, "Teacher-subject relationship not found")).kind).toBe("missing-teacher");
    expect(classifyFailure(apiError(429, "Too many requests.", { retryAfterMs: 30_000 })).message).toBe("Too many requests. Try again in about 30 seconds.");
  });
});

describe("import execution", () => {
  it("one teacher, one unstreamed grade (1); several unstreamed grades (2); Commerce only (3); Science only (4); both streams (5)", async () => {
    const backend = fakeBackend();
    const rows = [
      plan(1, [link(MATH, [G6])]),
      plan(2, [link(MATH, [G6, G7])]),
      plan(3, [link(ACC, [], [COM11])]),
      plan(4, [link(PHY, [], [SCI11])]),
      plan(5, [link(MATH, [], [COM11, SCI11])], { deactivate: true }),
    ];
    const state = await runImport(initialRun(rows), backend.api, noop);
    expect(summariseRun(state)).toMatchObject({ total: 5, imported: 5, incomplete: 0, failed: 0, pending: 0 });
    expect(backend.calls.filter((c) => c.startsWith("create:"))).toHaveLength(1);
    const view = (n: number) => own(backend, state.rows[n]!.teacherId).map((l) => [[...l.grades].sort(), [...l.streams].sort()]);
    expect(view(0)).toEqual([[[G6], []]]);
    expect(view(1)).toEqual([[[G6, G7], []]]);
    expect(view(2)).toEqual([[[], [COM11]]]); // never Science
    expect(view(3)).toEqual([[[], [SCI11]]]);
    expect(view(4)).toEqual([[[], [COM11, SCI11]]]);
    expect(backend.teachers.get(state.rows[4]!.teacherId!)!.active).toBe(false);
  });

  it("the reported bug: a server error (500) on every grade is reported as a server error, verified as not saved, and the run stops (6)", async () => {
    const backend = fakeBackend();
    backend.failures.push((call) => (call.startsWith("grade:") ? apiError(500, GENERIC) : undefined));
    const rows = Array.from({ length: 8 }, (_, i) => plan(i + 1, [link(MATH, [G6])]));
    const state = await runImport(initialRun(rows), backend.api, noop);
    const first = state.rows.find((r) => r.links[0]!.grades[0]!.state === "failed")!;
    const step = first.links[0]!.grades[0]!;
    expect(step.kind).toBe("server");
    expect(step.error).toBe("Server error: The server reported an internal error (HTTP 500). The details are in the server log. Checked on the server: not saved.");
    expect(step.error).not.toMatch(/connection/);
    expect(backend.calls.filter((c) => c.startsWith("list-grades:")).length).toBeGreaterThan(0); // verified, not assumed
    // Stopped after 3 server failures in a row instead of failing all 8 the same way.
    expect(state.stopped?.kind).toBe("server");
    expect(state.stopped?.message).toMatch(/3 times in a row, so the import stopped/);
    expect(backend.calls.filter((c) => c.startsWith("grade:")).length).toBeLessThan(8);
    const summary = summariseRun(state);
    expect(summary.imported).toBe(0);
    expect(summary.incomplete).toBe(8); // every teacher exists; each is missing its grade (failed or not attempted)
    expect(missingSteps(state.rows.at(-1)!)).toEqual(["Mathematics (MATH): not attempted (the import stopped)"]); // nothing more was sent
    expect(canRetry(state)).toBe(true);

    // The server is fixed: Retry completes only what is missing; nothing is created twice.
    backend.failures.length = 0;
    const teachersBefore = backend.teachers.size;
    await runImport(state, backend.api, noop);
    expect(summariseRun(state)).toMatchObject({ imported: 8, incomplete: 0 });
    expect(state.stopped).toBeNull();
    expect(backend.teachers.size).toBe(teachersBefore);
    expect(backend.links.size).toBe(8);
    expect(backend.calls.filter((c) => c.startsWith("create:"))).toHaveLength(1);
    expect(backend.calls.filter((c) => c.startsWith("link:"))).toHaveLength(8);
  });

  it("a 500 or lost answer AFTER the backend applied the write is verified and counted as saved, not failed", async () => {
    const backend = fakeBackend();
    let lose = 2;
    backend.afterApply.push((call) => (lose > 0 && (call.startsWith("grade:") || call.startsWith("stream:")) ? (lose--, apiError(500, GENERIC)) : undefined));
    const state = await runImport(initialRun([plan(1, [link(ACC, [G6], [COM11])])]), backend.api, noop);
    expect(rowOutcome(state.rows[0]!)).toBe("imported");
    expect(state.rows[0]!.links[0]!.grades[0]!.note).toBe("Saved (the answer was lost; checked on the server)");
    expect(state.rows[0]!.links[0]!.streams[0]!.note).toBe("Saved (the answer was lost; checked on the server)");
    expect(own(backend, state.rows[0]!.teacherId).map((l) => [[...l.grades], [...l.streams]])).toEqual([[[G6], [COM11]]]);
  });

  it("a network failure while saving eligibility: retry checks first and completes it, without duplicates (6, 8)", async () => {
    const backend = fakeBackend();
    let fail = true;
    backend.failures.push((call) => {
      if (call.startsWith("stream:") && fail) {
        fail = false;
        return networkError("POST", false);
      }
      return undefined;
    });
    const state = await runImport(initialRun([plan(1, [link(ACC, [G6], [COM11])], { deactivate: true })]), backend.api, noop);
    expect(rowOutcome(state.rows[0]!)).toBe("incomplete");
    expect(missingSteps(state.rows[0]!)).toEqual([
      "Account (ACC) in Grade 11 Commerce: Connection failed: No answer from the server (the connection failed). Checked on the server: not saved.",
      "Still active: it is deactivated once the steps above succeed",
    ]);
    expect(backend.teachers.get(state.rows[0]!.teacherId!)!.active).toBe(true); // not deactivated while incomplete
    await runImport(state, backend.api, noop);
    expect(rowOutcome(state.rows[0]!)).toBe("imported");
    expect(backend.links.size).toBe(1);
    expect(backend.calls.filter((c) => c.startsWith("grade:"))).toHaveLength(1); // the saved grade was not re-sent
    expect(backend.teachers.get(state.rows[0]!.teacherId!)!.active).toBe(false);
  });

  it("an ended session stops the run at once with a clear reason", async () => {
    const backend = fakeBackend();
    backend.failures.push((call) => (call.startsWith("link:") ? apiError(401, "Invalid or expired session") : undefined));
    const rows = [1, 2, 3, 4, 5, 6, 7, 8].map((n) => plan(n, [link(MATH, [G6])]));
    const state = await runImport(initialRun(rows), backend.api, noop);
    expect(state.stopped).toMatchObject({ kind: "auth" });
    expect(backend.calls.filter((c) => c.startsWith("link:")).length).toBeLessThanOrEqual(4); // only calls already in flight
  });

  it("validation and missing records keep their real reason and do not stop the run", async () => {
    const backend = fakeBackend();
    backend.failures.push((call) =>
      call.startsWith("grade:") ? apiError(404, "Grade not found") : call.startsWith("stream:") ? apiError(400, "Teacher grade eligibility can only be modified while the academic year is in DRAFT status") : undefined,
    );
    const state = await runImport(initialRun([plan(1, [link(ACC, [G6], [COM11])])]), backend.api, noop);
    expect(missingSteps(state.rows[0]!)).toEqual([
      "Account (ACC) in Grade 6: Grade not found: Grade not found",
      "Account (ACC) in Grade 11 Commerce: Year is not a draft: Teacher grade eligibility can only be modified while the academic year is in DRAFT status",
    ]);
    expect(state.stopped).toBeNull();
  });

  it("uncertain teacher creation: retry re-sends the same key and body; the server replays it; no duplicates (7)", async () => {
    const backend = fakeBackend();
    let lose = true;
    backend.afterApply.push((call) => {
      if (call.startsWith("create:") && lose) {
        lose = false;
        return networkError("POST", false);
      }
      return undefined;
    });
    const state = await runImport(initialRun([plan(1, [link(MATH, [G6])]), plan(2, [link(MATH, [G6])])]), backend.api, noop);
    expect(summariseRun(state)).toMatchObject({ failed: 2, imported: 0 });
    expect(state.rows[0]!.create.error).toMatch(/^Connection failed: .*Retry re-sends the same request/);
    expect(backend.teachers.size).toBe(2); // created on the server despite the lost answer
    await runImport(state, backend.api, noop);
    expect(summariseRun(state)).toMatchObject({ imported: 2, failed: 0 });
    expect(backend.teachers.size).toBe(2);
    const keys = backend.calls.filter((c) => c.startsWith("create:"));
    expect(keys).toHaveLength(2);
    expect(keys[0]).toBe(keys[1]);
    expect(state.rows[0]!.create.note).toBe("Created by an earlier attempt (confirmed by the server)");
  });

  it("a row refused inside the atomic batch fails alone; the others are created in a new batch", async () => {
    const backend = fakeBackend();
    let refused = false;
    const api: ImportApi = {
      ...backend.api,
      async createTeachers(body, key) {
        if (!refused && body.length === 3) {
          refused = true;
          throw apiError(409, "Some teachers could not be created", { fieldErrors: { "teachers.1.employeeCode": ['Teacher with employee code "T2" already exists in this school'] } });
        }
        return backend.api.createTeachers(body, key);
      },
    };
    const state = await runImport(initialRun([1, 2, 3].map((n) => plan(n, [link(MATH, [G6])]))), api, noop);
    expect(state.rows.map((r) => rowOutcome(r))).toEqual(["imported", "failed", "imported"]);
    expect(state.rows[1]!.create).toMatchObject({ permanent: true, error: 'Teacher with employee code "T2" already exists in this school' });
    expect(canRetry(state)).toBe(false);
  });

  it("a rate limit on teacher creation leaves the rows retryable", async () => {
    const backend = fakeBackend();
    backend.failures.push((call) => (call.startsWith("create:") ? apiError(429, "Too many requests. Please try again later.") : undefined));
    const state = await runImport(initialRun([plan(1, [link(MATH, [G6])])]), backend.api, noop);
    expect(state.rows[0]!.create).toMatchObject({ state: "failed", permanent: false, kind: "rate-limit" });
    expect(canRetry(state)).toBe(true);
    backend.failures.length = 0;
    expect(summariseRun(await runImport(state, backend.api, noop)).imported).toBe(1);
    expect(backend.teachers.size).toBe(1);
  });

  it("re-uploading a partially imported roster completes the existing teacher: no new teacher, existing link reused, only missing eligibility added (9)", async () => {
    const backend = fakeBackend();
    backend.failures.push((call) => (call.startsWith("grade:") ? apiError(400, "Simulated refusal") : undefined));
    const first = await runImport(initialRun([plan(1, [link(MATH, [G6, G7], [COM11])])]), backend.api, noop);
    expect(rowOutcome(first.rows[0]!)).toBe("incomplete");
    backend.failures.length = 0;
    const teacherId = first.rows[0]!.teacherId!;
    const createsBefore = backend.calls.filter((c) => c.startsWith("create:")).length;

    // A NEW run from the re-uploaded file: the row is matched to the existing teacher.
    const second = await runImport(initialRun([plan(1, [link(MATH, [G6, G7], [COM11])], { existingTeacherId: teacherId, deactivate: true })]), backend.api, noop);
    expect(rowOutcome(second.rows[0]!)).toBe("imported");
    expect(backend.calls.filter((c) => c.startsWith("create:")).length).toBe(createsBefore); // not created again
    expect(backend.teachers.size).toBe(1);
    expect(own(backend, teacherId)).toHaveLength(1); // the link was reused
    expect(second.rows[0]!.links[0]!.note).toMatch(/^Already linked/);
    expect(second.rows[0]!.links[0]!.streams[0]!.note).toBe("Already eligible (this stream, or the entire grade)");
    expect(own(backend, teacherId).map((l) => [[...l.grades].sort(), [...l.streams]])).toEqual([[[G6, G7], [COM11]]]);
    expect(second.rows[0]!.deactivate).toBeNull(); // an existing teacher is never deactivated by an import
    expect(backend.teachers.get(teacherId)!.active).toBe(true);
  });

  it("a stream refused as redundant because its grade is already covered counts as eligible; nothing is narrowed", async () => {
    const backend = fakeBackend();
    const state = await runImport(initialRun([plan(1, [link(MATH, [G11], [])])]), backend.api, noop);
    const teacherId = state.rows[0]!.teacherId!;
    const again = await runImport(initialRun([plan(1, [link(MATH, [], [COM11])], { existingTeacherId: teacherId })]), backend.api, noop);
    expect(rowOutcome(again.rows[0]!)).toBe("imported");
    expect(own(backend, teacherId).map((l) => [[...l.grades], [...l.streams]])).toEqual([[[G11], []]]);
  });
});
