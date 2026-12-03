import { describe, expect, it } from "vitest";
import type { Feasibility, FeasibilityIssue } from "@/lib/api/types";
import { capacityProblemFor, findProblem } from "./capacity";
import { maxChanged, parseMaxInput, weekLimitNote } from "@/features/teachers/workload";

const BIO = "subj-bio";
const grades = ["g9", "g10", "g11", "g12"];
const anjali = { teacherId: "t-anjali", name: "Anjali Gupta", currentLoad: 8, remainingCapacity: 20 };
const ravi = { teacherId: "t-ravi", name: "Ravi Kumar", currentLoad: 20, remainingCapacity: 12 };

/** Shaped like the backend's ELIGIBLE_TEACHER_CAPACITY_INSUFFICIENT (kind GROUP) for one grade of a subject taught in four grades. */
const bioIssue = (gradeId: string, eligible: (typeof anjali)[]): FeasibilityIssue => ({
  code: "ELIGIBLE_TEACHER_CAPACITY_INSUFFICIENT",
  severity: "ERROR",
  message: `Grade ${gradeId.slice(1)} · Biology needs 14 more period(s) …`,
  hint: "Make more teachers eligible …",
  entity: { type: "SUBJECT_GROUP", id: `${gradeId}|${BIO}`, label: `Grade ${gradeId.slice(1)} · Biology` },
  details: {
    kind: "GROUP",
    unassignedPeriods: 14,
    remainingCapacity: 32,
    shortfall: 0,
    subjectGroups: 4,
    subjectUnassignedPeriods: 56,
    subjectRemainingCapacity: 32,
    subjectShortfall: 24,
    eligibleTeachers: eligible,
  },
} as unknown as FeasibilityIssue);

const noEligible: FeasibilityIssue = {
  code: "NO_ELIGIBLE_TEACHER",
  severity: "ERROR",
  message: "Grade 9 · Chemistry has 6 unassigned period(s) … but no active teacher is eligible",
  hint: "Make at least one active teacher eligible …",
  entity: { type: "SUBJECT_GROUP", id: "g9|subj-chem", label: "Grade 9 · Chemistry" },
  details: { unassignedPeriods: 6, sections: 1 },
} as unknown as FeasibilityIssue;

const report = (errors: FeasibilityIssue[], subjectCapacity: unknown[] = [{ subjectId: BIO, subjectName: "Biology", groupCount: 4, sectionCount: 8, unassignedPeriods: 56, eligibleTeacherCount: 2, eligibleRemainingCapacity: 32, shortfall: 24 }]) =>
  ({ errors, breakdown: { sections: [], teachers: [], subjectGroups: [], subjectCapacity } }) as unknown as Feasibility;

describe("capacity problems (backend figures only)", () => {
  const issues = grades.map((g) => bioIssue(g, g === "g9" || g === "g10" ? [anjali] : [anjali, ravi]));
  const rep = report([...issues, noEligible]);

  it("Biology across grades 9–12: the subject-wide figures, every teacher listed ONCE", () => {
    const problem = capacityProblemFor(issues[2]!, rep)!;
    expect(problem).toMatchObject({ key: `G:${BIO}`, title: "Insufficient Biology teacher capacity", required: 56, available: 32, shortfall: 24, shared: true });
    expect(problem.teachers).toEqual([
      { teacherId: "t-anjali", name: "Anjali Gupta" },
      { teacherId: "t-ravi", name: "Ravi Kumar" },
    ]);
    expect(problem.scope).toEqual(["Grade 9 · Biology", "Grade 10 · Biology", "Grade 11 · Biology", "Grade 12 · Biology"]);
    // Any of the four issues opens the same problem.
    expect(capacityProblemFor(issues[0]!, rep)!.key).toBe(problem.key);
  });

  it("a single-grade problem uses the group's own figures", () => {
    const single = { ...bioIssue("g9", [anjali]), details: { kind: "GROUP", unassignedPeriods: 30, remainingCapacity: 20, shortfall: 10, eligibleTeachers: [anjali] } } as unknown as FeasibilityIssue;
    expect(capacityProblemFor(single, report([single]))).toMatchObject({ required: 30, available: 20, shortfall: 10, shared: false });
  });

  it("pooled shortfall across subjects that share teachers", () => {
    const pooled = {
      code: "ELIGIBLE_TEACHER_CAPACITY_INSUFFICIENT",
      severity: "ERROR",
      message: "2 subject group(s) compete for the same teachers …",
      hint: "",
      entity: { type: "SUBJECT_GROUPS", id: null, label: "Grade 9 · Physics, Grade 9 · Chemistry" },
      details: {
        kind: "POOLED",
        unassignedPeriods: 40,
        remainingCapacity: 30,
        shortfall: 10,
        groups: [
          { grade: "Grade 9", gradeId: "g9", subjectId: "phy", subject: "Physics", unassignedPeriods: 20 },
          { grade: "Grade 9", gradeId: "g9", subjectId: "chem", subject: "Chemistry", unassignedPeriods: 20 },
        ],
        teachers: [ravi],
      },
    } as unknown as FeasibilityIssue;
    expect(capacityProblemFor(pooled, report([pooled]))).toMatchObject({ key: "P:chem,phy", title: "Insufficient teacher capacity: Physics, Chemistry", shortfall: 10, teachers: [{ teacherId: "t-ravi", name: "Ravi Kumar" }] });
  });

  it("no eligible teacher is NOT a capacity problem (it keeps its own workflow)", () => {
    expect(capacityProblemFor(noEligible, rep)).toBeNull();
  });

  it("after a refresh: the same problem with new figures, or null when the backend no longer reports it (resolved)", () => {
    const previous = { key: `G:${BIO}`, subjectIds: [BIO] };
    expect(findProblem(rep, previous)?.shortfall).toBe(24);
    expect(findProblem(report([noEligible]), previous)).toBeNull();
  });

  it("a shortage that changes shape (per-grade → pooled) is NOT reported as resolved", () => {
    // After raising one teacher, every grade fits alone but they still compete for the same teachers: the backend reports one POOLED issue.
    const pooled = {
      code: "ELIGIBLE_TEACHER_CAPACITY_INSUFFICIENT",
      severity: "ERROR",
      message: "",
      hint: "",
      entity: { type: "SUBJECT_GROUPS", id: null, label: "Grade 9 · Biology, Grade 10 · Biology" },
      details: { kind: "POOLED", unassignedPeriods: 56, remainingCapacity: 48, shortfall: 8, groups: [{ grade: "Grade 9", subjectId: BIO, subject: "Biology" }, { grade: "Grade 10", subjectId: BIO, subject: "Biology" }], teachers: [anjali, ravi] },
    } as unknown as FeasibilityIssue;
    expect(findProblem(report([pooled]), { key: `G:${BIO}`, subjectIds: [BIO] })).toMatchObject({ key: `P:${BIO}`, shortfall: 8 });
  });
});

describe("maximum weekly periods input", () => {
  const limits = { hardMax: 32, assigned: 15 };
  it("blank is the school default; whole numbers 1..hardMax; never below the assigned periods", () => {
    expect(parseMaxInput("", limits)).toEqual({ ok: true, value: null });
    expect(parseMaxInput(" 28 ", limits)).toEqual({ ok: true, value: 28 });
    expect(parseMaxInput("0", limits)).toMatchObject({ ok: false });
    expect(parseMaxInput("33", limits)).toMatchObject({ ok: false, error: expect.stringMatching(/1 to 32/) });
    expect(parseMaxInput("12.5", limits)).toMatchObject({ ok: false, error: expect.stringMatching(/whole number/) });
    expect(parseMaxInput("abc", limits)).toMatchObject({ ok: false });
    expect(parseMaxInput("14", limits)).toMatchObject({ ok: false, error: expect.stringMatching(/already has 15 assigned periods/) });
  });

  it("knows when the value changed, and when the week is the real limit", () => {
    expect(maxChanged("", { configuredMaxWeeklyPeriods: null })).toBe(false);
    expect(maxChanged("32", { configuredMaxWeeklyPeriods: null })).toBe(true);
    expect(maxChanged("28", { configuredMaxWeeklyPeriods: 28 })).toBe(false);
    expect(maxChanged("", { configuredMaxWeeklyPeriods: 28 })).toBe(true);
    expect(weekLimitNote({ maxWeeklyPeriods: 32, weeklySlots: 30 })).toMatch(/at most 30 of the 32/);
    expect(weekLimitNote({ maxWeeklyPeriods: 28, weeklySlots: 40 })).toBeNull();
  });
});
