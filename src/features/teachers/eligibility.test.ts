import { describe, expect, it, vi } from "vitest";
import { ApiError } from "@/lib/api/errors";
import type { GradeEligibility, LinkEligibilityResponse } from "@/lib/api/types";
import {
  describeSelection,
  EligibilitySaveError,
  eligibilitySummaryText,
  everyStreamSelected,
  gradeState,
  isEligibleForSection,
  normalizeSelection,
  planIsEmpty,
  planSave,
  runSave,
  selectionForYear,
  setStream,
  setWholeGrade,
  type EligibilityGrade,
  type Selection,
} from "./eligibility";

const Y = "year-draft";
const OTHER = "year-old";
const G6: EligibilityGrade = { id: "g6", name: "Grade 6", displayOrder: 6, streams: [] };
const G11: EligibilityGrade = { id: "g11", name: "Grade 11", displayOrder: 11, streams: [{ id: "c11", name: "Commerce", code: "COM" }, { id: "s11", name: "Science", code: "SCI" }] };
const G12: EligibilityGrade = { id: "g12", name: "Grade 12", displayOrder: 12, streams: [{ id: "c12", name: "Commerce", code: "COM" }, { id: "s12", name: "Science", code: "SCI" }] };
const GRADES = [G12, G6, G11];
const sel = (wholeGradeIds: string[], streamIds: string[]): Selection => ({ wholeGradeIds, streamIds });

const response = (whole: [string, string][], streams: [string, string, string][]): LinkEligibilityResponse => ({
  teacherSubjectId: "link",
  gradeScope: "SELECTED_GRADES",
  wholeGrades: whole.map(([gradeId, year]) => ({ eligibilityId: `w-${gradeId}`, gradeId, gradeName: gradeId, displayOrder: 1, academicYearId: year })),
  streams: streams.map(([streamId, gradeId, year]) => ({ eligibilityId: `s-${streamId}`, streamId, streamName: streamId, streamCode: streamId, gradeId, gradeName: gradeId, displayOrder: 1, academicYearId: year })),
});
const gradeRow = (gradeId: string, academicYearId: string): GradeEligibility => ({
  id: `row-${gradeId}`,
  teacherSubjectId: "link",
  gradeId,
  grade: { id: gradeId, name: gradeId, displayOrder: 1, academicYearId },
  createdAt: "",
});
const streamRef = (streamId: string, gradeId: string, academicYearId = Y) => ({ streamId, streamName: streamId, streamCode: streamId, gradeId, gradeName: gradeId, academicYearId });

describe("reading the backend's eligibility", () => {
  it("keeps the selected year only (whole grades and streams)", () => {
    const s = selectionForYear(response([["g6", Y], ["g6-old", OTHER]], [["c11", "g11", Y], ["c-old", "gx", OTHER]]), Y);
    expect(s).toEqual({ wholeGradeIds: ["g6"], streamIds: ["c11"] });
  });

  it("existing grade-level records stay whole grades (8); a streamed grade with a grade row is the ENTIRE grade", () => {
    const s = normalizeSelection(selectionForYear(response([["g11", Y]], []), Y), GRADES);
    expect(gradeState(G11, s)).toEqual({ kind: "whole" });
    expect(describeSelection(s, GRADES)).toEqual([{ gradeId: "g11", gradeName: "Grade 11", detail: "All streams", whole: true }]);
  });

  it("describes each case without misleading grade-wide wording (1, 2, 3, 5, 6)", () => {
    const text = (s: Selection) => eligibilitySummaryText("SELECTED_GRADES", s, GRADES);
    expect(text(sel([], ["c11"]))).toBe("Grade 11: Commerce");
    expect(text(sel([], ["s11"]))).toBe("Grade 11: Science");
    expect(text(sel([], ["c11", "s11"]))).toBe("Grade 11: Commerce, Science");
    expect(text(sel([], ["c11", "s12"]))).toBe("Grade 11: Commerce; Grade 12: Science");
    expect(text(sel(["g6"], []))).toBe("Grade 6: All sections");
    expect(text(sel([], []))).toBe("Not eligible for any grade yet");
    expect(eligibilitySummaryText("ALL_GRADES", sel([], []), GRADES)).toBe("All grades"); // (7)
  });
});

describe("editing rules", () => {
  it("ticking one stream selects only that stream, never the whole grade", () => {
    const s = setStream(sel([], []), G11, "c11", true);
    expect(s).toEqual({ wholeGradeIds: [], streamIds: ["c11"] });
    expect(gradeState(G11, s)).toEqual({ kind: "streams", streamIds: ["c11"] });
    expect(gradeState(G11, s).kind).not.toBe("whole");
  });

  it("every stream ticked one by one is still NOT the entire grade (future streams are not included)", () => {
    const s = setStream(setStream(sel([], []), G11, "c11", true), G11, "s11", true);
    expect(everyStreamSelected(G11, s)).toBe(true);
    expect(gradeState(G11, s).kind).toBe("streams");
  });

  it("choosing the entire grade replaces that grade's streams and reports them for confirmation (9)", () => {
    const { next, replacedStreams } = setWholeGrade(sel([], ["c11", "c12"]), G11, true);
    expect(next).toEqual({ wholeGradeIds: ["g11"], streamIds: ["c12"] }); // Grade 12 is untouched
    expect(replacedStreams).toEqual([{ id: "c11", name: "Commerce" }]);
    expect(setWholeGrade(sel([], []), G11, true).replacedStreams).toEqual([]); // nothing to confirm
  });

  it("a stream cannot be toggled while its whole grade is selected", () => {
    const whole = sel(["g11"], []);
    expect(setStream(whole, G11, "s11", false)).toBe(whole);
  });

  it("normalisation drops redundant and foreign ids", () => {
    expect(normalizeSelection(sel(["g11", "gx"], ["c11", "c12", "zz"]), GRADES)).toEqual({ wholeGradeIds: ["g11"], streamIds: ["c12"] });
  });
});

describe("save plan (the order the backend accepts)", () => {
  it("new stream choice: one PUT with the year's full stream set", () => {
    expect(planSave(sel([], []), sel([], ["c11", "s12"]), GRADES)).toEqual({ addWholeGrades: [], removeWholeGrades: [], replaceStreams: ["c11", "s12"] });
  });

  it("streams → entire grade: POST the grade only (the backend removes its streams); no PUT needed", () => {
    expect(planSave(sel([], ["c11"]), sel(["g11"], []), GRADES)).toEqual({ addWholeGrades: ["g11"], removeWholeGrades: [], replaceStreams: null });
  });

  it("entire grade → one stream: DELETE the grade, then PUT the streams", () => {
    expect(planSave(sel(["g11"], []), sel([], ["c11"]), GRADES)).toEqual({ addWholeGrades: [], removeWholeGrades: ["g11"], replaceStreams: ["c11"] });
  });

  it("unchanged selection: nothing to send", () => {
    expect(planIsEmpty(planSave(sel(["g6"], ["c11"]), sel(["g6"], ["c11"]), GRADES))).toBe(true);
  });

  it("runs the steps in order and stops at the first failure, reporting what was saved (11)", async () => {
    const calls: string[] = [];
    const api = {
      addGrade: vi.fn(async (_l: string, g: string) => void calls.push(`add ${g}`)),
      removeGrade: vi.fn(async (_l: string, g: string) => {
        calls.push(`remove ${g}`);
        throw new ApiError({ status: 409, code: null, message: "Cannot remove this grade eligibility because teacher assignments depend on it.", fieldErrors: {}, details: {}, retryAfterMs: null, uncertain: false });
      }),
      replaceStreams: vi.fn(async () => void calls.push("put")),
    };
    const plan = planSave(sel(["g12"], []), sel(["g6"], ["c12"]), GRADES);
    const failure = await runSave(api, "link", Y, plan, GRADES).catch((e: unknown) => e);
    expect(calls).toEqual(["add g6", "remove g12"]); // the PUT never ran
    expect(failure).toBeInstanceOf(EligibilitySaveError);
    expect((failure as EligibilitySaveError).saved).toEqual(["all of Grade 6 added"]);
    expect((failure as EligibilitySaveError).failedStep).toBe("Removing all of Grade 12");
  });

  it("sends stream ids and the academic year, never names", async () => {
    const replaceStreams = vi.fn(async () => undefined);
    await runSave({ addGrade: vi.fn(), removeGrade: vi.fn(), replaceStreams }, "link", Y, planSave(sel([], []), sel([], ["c11"]), GRADES), GRADES);
    expect(replaceStreams).toHaveBeenCalledWith("link", { academicYearId: Y, streamIds: ["c11"] });
  });
});

describe("eligibility for a section (pin candidates)", () => {
  const selected = { gradeScope: "SELECTED_GRADES" as const };
  it("one stream only: Commerce yes, Science no (1, 14)", () => {
    const link = { ...selected, streamEligibility: [streamRef("c11", "g11")] };
    expect(isEligibleForSection(link, [], Y, "g11", "c11")).toBe(true);
    expect(isEligibleForSection(link, [], Y, "g11", "s11")).toBe(false);
  });
  it("entire grade covers every stream; an unstreamed grade is whole (4, 6)", () => {
    expect(isEligibleForSection(selected, [gradeRow("g11", Y)], Y, "g11", "s11")).toBe(true);
    expect(isEligibleForSection(selected, [gradeRow("g6", Y)], Y, "g6", null)).toBe(true);
  });
  it("ALL_GRADES is eligible everywhere (7)", () => {
    expect(isEligibleForSection({ gradeScope: "ALL_GRADES" }, undefined, Y, "g12", "s12")).toBe(true);
  });
  it("nothing by omission, and other years never count", () => {
    expect(isEligibleForSection(selected, [], Y, "g6", null)).toBe(false);
    expect(isEligibleForSection(selected, [gradeRow("g11", OTHER)], Y, "g11", "c11")).toBe(false);
    expect(isEligibleForSection({ ...selected, streamEligibility: [streamRef("c11", "g11", OTHER)] }, [], Y, "g11", "c11")).toBe(false);
    expect(isEligibleForSection({ ...selected }, [], Y, "g11", "c11")).toBe(false); // an older server without streamEligibility
  });
});
