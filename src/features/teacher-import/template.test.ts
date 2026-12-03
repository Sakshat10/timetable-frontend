// @vitest-environment node
import { describe, expect, it } from "vitest";
import writeXlsxFile from "write-excel-file/node";
import { strFromU8, unzipSync } from "fflate";
import { extractRecords } from "./extract";
import { buildRows } from "./mapping";
import { readSpreadsheet } from "./spreadsheet";
import { validateRows } from "./validate";
import { TEMPLATE_EXAMPLES, TEMPLATE_HEADERS, templateSheets } from "./template";
import type { ImportContext } from "./mapping";

const id = (n: number) => `00000000-0000-4000-8000-${String(n).padStart(12, "0")}`;
const streams = (g: number) => [
  { id: id(g * 10 + 1), name: "Commerce", code: "COM" },
  { id: id(g * 10 + 2), name: "Science", code: "SCI" },
];
const ctx: ImportContext = {
  yearId: id(1),
  yearName: "2027-28",
  subjects: [
    { id: id(101), name: "Biology", code: "BIO" },
    { id: id(102), name: "Chemistry", code: "CHEM" },
    { id: id(103), name: "Mathematics", code: "MATH" },
    { id: id(104), name: "English", code: "ENG" },
    { id: id(105), name: "Accountancy", code: "ACC" },
  ],
  grades: [6, 7, 8, 9, 10, 11, 12].map((g) => ({ id: id(200 + g), name: `Grade ${g}`, displayOrder: g, streams: g >= 11 ? streams(g) : [] })),
  existing: [],
  yearIsDraft: true,
};

async function build() {
  const buffer = await writeXlsxFile(templateSheets<Buffer>(ctx)).toBuffer();
  return new Uint8Array(buffer);
}

describe("teacher import template", () => {
  it("is styled like the reference: navy merged title, italic note, blue header, striped examples", async () => {
    const files = unzipSync(await build());
    const styles = strFromU8(files["xl/styles.xml"]!);
    const sheet = strFromU8(files["xl/worksheets/sheet1.xml"]!);
    expect(styles).toMatch(/1F2A44/i); // title fill
    expect(styles).toMatch(/4472C4/i); // header fill
    expect(styles).toMatch(/E9EEF7/i); // example stripe
    expect(styles).toMatch(/<i\/>|<i /); // italic note
    expect(sheet).toMatch(/<mergeCell ref="A1:G1"\/>/); // the title spans every column
    expect(Object.keys(files)).toContain("xl/worksheets/sheet2.xml"); // Instructions
  });

  it("is read back by the importer: header found below the title, every example teacher extracted", async () => {
    const table = readSpreadsheet((await build()).buffer as ArrayBuffer, "xlsx");
    const extraction = extractRecords(table);
    expect(extraction.missing).toEqual([]);
    expect(extraction.columns).toMatchObject({ name: "Teacher Name", grades: "Eligible Grades / Streams", additionalSubjects: "Eligible Subjects", eligibilityMode: "Eligibility Mode" });
    const rows = buildRows(extraction, ctx);
    expect(rows.map((r) => r.name)).toEqual(TEMPLATE_EXAMPLES.map((e) => e[0]));
    expect(rows[0]!.line).toBe(6); // title, blank, note, blank, header, then the first teacher on row 6

    const byName = Object.fromEntries(rows.map((r) => [r.name, r]));
    const aarav = byName["Aarav Malhotra"]!;
    expect(aarav.grades.map((g) => [g.gradeId, g.whole, g.streams])).toEqual([
      [id(209), true, []],
      [id(210), true, []],
      [id(211), false, ["Science"]],
      [id(212), false, ["Science"]],
    ]);
    expect(byName["Rohan Gupta"]!.grades.map((g) => g.streams)).toEqual([["Commerce"], ["Commerce"]]);
    expect(byName["Ishita Mehta"]!.mode).toBe("ALL_GRADES");

    const issues = validateRows(rows, ctx);
    const errors = (name: string) => issues.get(byName[name]!.id)!.filter((i) => i.level === "error").map((i) => i.message);
    for (const name of ["Aarav Malhotra", "Diya Sharma", "Kabir Verma", "Rohan Gupta", "Ishita Mehta"]) expect(errors(name), name).toEqual([]);
    // "11;12" without a stream, in a school where 11 and 12 have streams: never read as every stream (stream-eligibility rule).
    expect(errors("Meera Kapoor")).toEqual([expect.stringMatching(/Grade 11 has streams/), expect.stringMatching(/Grade 12 has streams/)]);
  });

  it("keeps the documented column headers", () => {
    expect(TEMPLATE_HEADERS).toEqual(["Teacher Name", "Employee Code", "Primary Subject", "Eligible Subjects", "Eligibility Mode", "Eligible Grades / Streams", "Status"]);
  });
});
