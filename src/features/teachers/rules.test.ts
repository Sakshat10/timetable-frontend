import { describe, expect, it } from "vitest";
import { ApiError } from "@/lib/api/errors";
import {
  bulkPayload,
  bulkServerErrors,
  filledRows,
  matchesStatus,
  normaliseEmployeeCode,
  teacherPatch,
  validateBulkRows,
} from "./rules";

const apiError = (status: number, fieldErrors: Record<string, string[]> = {}, message = "Refused") =>
  new ApiError({ status, code: null, message, fieldErrors, details: {}, retryAfterMs: null, uncertain: false });

describe("employee code normalisation and edit patch", () => {
  it("trims, upper-cases and turns empty into null", () => {
    expect(normaliseEmployeeCode(" t-001 ")).toBe("T-001");
    expect(normaliseEmployeeCode("   ")).toBeNull();
    expect(normaliseEmployeeCode(null)).toBeNull();
  });

  it("sends only changed fields", () => {
    expect(teacherPatch({ name: "Asha", employeeCode: "T1" }, { name: " Asha ", employeeCode: "t1" })).toEqual({});
    expect(teacherPatch({ name: "Asha", employeeCode: "T1" }, { name: "Asha Rao", employeeCode: "T1" })).toEqual({ name: "Asha Rao" });
  });

  it("clears the code with null when emptied", () => {
    expect(teacherPatch({ name: "Asha", employeeCode: "T1" }, { name: "Asha", employeeCode: "" })).toEqual({ employeeCode: null });
    expect(teacherPatch({ name: "Asha", employeeCode: null }, { name: "Asha", employeeCode: "" })).toEqual({});
  });
});

describe("bulk teachers", () => {
  const rows = [
    { name: "A One", employeeCode: "qat-1" },
    { name: "", employeeCode: "" },
    { name: "B Two", employeeCode: "" },
  ];

  it("ignores blank rows and omits blank codes", () => {
    expect(filledRows(rows)).toHaveLength(2);
    expect(bulkPayload(rows)).toEqual([{ name: "A One", employeeCode: "QAT-1" }, { name: "B Two" }]);
  });

  it("flags missing names and in-request duplicate codes (case-insensitive) by filled-row index", () => {
    const errors = validateBulkRows([
      { name: "A", employeeCode: "x1" },
      { name: "", employeeCode: "" },
      { name: "", employeeCode: "y" },
      { name: "C", employeeCode: "X1" },
    ]);
    expect(errors[1]?.name).toBe("Enter a name");
    expect(errors[2]?.employeeCode).toBe("Also used in row 1");
    expect(errors[0]).toBeUndefined();
  });

  it("maps row-keyed server errors to row indexes", () => {
    const mapped = bulkServerErrors(apiError(409, { "teachers.1.employeeCode": ["Teacher with employee code \"X\" already exists in this school"] }));
    expect(mapped.rows[1]?.employeeCode).toMatch(/already exists/);
    expect(mapped.general).toEqual([]);
  });

  it("falls back to the message when nothing is row-keyed", () => {
    expect(bulkServerErrors(apiError(409, {}, "Key reused")).general).toEqual(["Key reused"]);
  });
});

describe("status filter", () => {
  it("filters by status", () => {
    expect(matchesStatus({ isActive: false }, "active")).toBe(false);
    expect(matchesStatus({ isActive: false }, "inactive")).toBe(true);
    expect(matchesStatus({ isActive: true }, "all")).toBe(true);
  });
});
