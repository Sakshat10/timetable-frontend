import { describe, expect, it } from "vitest";
import * as XLSX from "xlsx";
import { extractRecords, type Cell } from "./extract";
import { wordsToTable, type Word } from "./layout";
import { buildRows, entriesFromSelection, matchGradeEntry, matchSubject, selectionFromEntries, type DraftRow } from "./mapping";
import { detectKind, readSpreadsheet } from "./spreadsheet";
import { rowStatus, summarise, validateRows } from "./validate";
import { planImport } from "./plan";
import { context, GRADES, SUBJECTS } from "./fixtures.test-helpers";

const ctx = context();
const encoder = new TextEncoder();
const csvBuffer = (text: string) => encoder.encode(text).buffer as ArrayBuffer;

function rowsFromCsv(csv: string) {
  const extraction = extractRecords(readSpreadsheet(csvBuffer(csv), "csv"));
  return { extraction, rows: buildRows(extraction, ctx) };
}

const HEADER = "Teacher name,Employee code,Email,Primary subject,Additional subjects,Eligibility mode,Eligible grades,Status";

describe("spreadsheets (read directly, never OCR)", () => {
  it("valid CSV: maps every column, keeps subject and grade eligibility apart", () => {
    const { extraction, rows } = rowsFromCsv(
      `${HEADER}\nAsha Rao,t-101,asha@school.example,Maths,"Physics, CS",Selected grades,"6, 7, 11 Commerce",Active\nVikram Das,T102,,English,,All grades,,Inactive\n`,
    );
    expect(extraction.missing).toEqual([]);
    expect(extraction.columns.email).toBe("Email");
    expect(rows).toHaveLength(2);
    expect(rows.map((r) => r.line)).toEqual([2, 3]);
    const [asha, vikram] = rows as [DraftRow, DraftRow];
    expect(asha.name).toBe("Asha Rao");
    expect(asha.subjects.map((s) => [s.subjectId, s.type, s.match])).toEqual([
      [SUBJECTS.maths.id, "PRIMARY", "inferred"],
      [SUBJECTS.physics.id, "SECONDARY", "exact"],
      [SUBJECTS.cs.id, "SECONDARY", "exact"],
    ]);
    expect(asha.mode).toBe("SELECTED_GRADES");
    expect(asha.grades.map((g) => [g.gradeId, g.whole, g.streamIds])).toEqual([
      [GRADES.g6.id, true, []],
      [GRADES.g7.id, true, []],
      [GRADES.g11.id, false, [GRADES.g11.streams[0]!.id]], // Class 11 Commerce only
    ]);
    expect(vikram.mode).toBe("ALL_GRADES");
    expect(vikram.active).toBe(false);
    expect(asha.verified).toBe(true);

    const issues = validateRows(rows, ctx);
    const ashaIssues = issues.get(asha.id)!;
    expect(ashaIssues.filter((i) => i.level === "error")).toEqual([]);
    expect(ashaIssues.some((i) => i.level === "warning" && /matched to Mathematics/.test(i.message))).toBe(true);
    expect(ashaIssues.some((i) => /per grade, not per stream/.test(i.message))).toBe(false); // the old warning is gone: streams are stored

    const plan = planImport(rows, issues, ctx);
    expect(plan[0]).toMatchObject({ name: "Asha Rao", employeeCode: "T-101", deactivate: false });
    const commerce11 = GRADES.g11.streams[0]!.id;
    expect(plan[0]!.links.map((l) => [l.subjectId, l.type, l.gradeScope, l.grades.map((g) => g.gradeId), l.streams.map((x) => x.streamId)])).toEqual([
      [SUBJECTS.maths.id, "PRIMARY", "SELECTED_GRADES", [GRADES.g6.id, GRADES.g7.id], [commerce11]],
      [SUBJECTS.physics.id, "SECONDARY", "SELECTED_GRADES", [GRADES.g6.id, GRADES.g7.id], [commerce11]],
      [SUBJECTS.cs.id, "SECONDARY", "SELECTED_GRADES", [GRADES.g6.id, GRADES.g7.id], [commerce11]],
    ]);
    expect(plan[0]!.links[0]!.academicYearId).toBe(ctx.yearId);
    expect(plan[1]).toMatchObject({ name: "Vikram Das", deactivate: true });
    expect(plan[1]!.links[0]).toMatchObject({ gradeScope: "ALL_GRADES", grades: [] });
  });

  it("valid XLSX: finds the teacher sheet and a header below a title row", () => {
    const book = XLSX.utils.book_new();
    XLSX.utils.book_append_sheet(book, XLSX.utils.aoa_to_sheet([["Notes"], ["nothing here"]]), "Read me");
    XLSX.utils.book_append_sheet(
      book,
      XLSX.utils.aoa_to_sheet([["Staff list 2027"], [], ["Name", "Emp ID", "Subject", "Classes"], ["Ravi Kumar", "T200", "ACC", "11 Commerce, 12 Commerce"]]),
      "Staff",
    );
    const data = XLSX.write(book, { type: "array", bookType: "xlsx" }) as ArrayBuffer;
    const table = readSpreadsheet(data);
    expect(table.label).toBe("Sheet “Staff”");
    const rows = buildRows(extractRecords(table), ctx);
    expect(rows).toHaveLength(1);
    expect(rows[0]!.line).toBe(4); // the worksheet's own row number (title, blank row, header, teacher)
    expect(rows[0]!.employeeCode).toBe("T200");
    expect(rows[0]!.subjects[0]).toMatchObject({ subjectId: SUBJECTS.acc.id, match: "exact" }); // ACC → Account (ACC)
    expect(rows[0]!.grades.map((g) => [g.gradeId, g.whole, g.streams])).toEqual([
      [GRADES.g11.id, false, ["Commerce"]],
      [GRADES.g12.id, false, ["Commerce"]],
    ]);
  });

  it("CSV keeps codes as typed (leading zeros) and reads Windows-1252 accents", () => {
    const latin1 = new Uint8Array([...encoder.encode("Teacher name,Employee code\nZo"), 0xeb, ...encoder.encode(" Fern,007\n")]);
    const rows = buildRows(extractRecords(readSpreadsheet(latin1.buffer as ArrayBuffer, "csv")), ctx);
    expect(rows[0]).toMatchObject({ name: "Zoë Fern", employeeCode: "007" });
  });

  it("missing required column: reported, nothing extracted as a teacher", () => {
    const { extraction } = rowsFromCsv("Employee code,Subject,Grades\nT1,Maths,6\n");
    expect(extraction.missing).toEqual(["name"]);
  });

  it("refuses a file whose content does not match its extension, and oversize files", () => {
    expect(detectKind("list.xlsx", 100, encoder.encode("Teacher name,Code\n"))).toEqual({ error: expect.stringMatching(/not a Excel workbook|content is not/) });
    expect(detectKind("list.pdf", 100, new Uint8Array([0x4d, 0x5a, 0x90, 0]))).toHaveProperty("error"); // an executable renamed .pdf
    expect(detectKind("list.exe", 100, new Uint8Array([0x4d, 0x5a]))).toHaveProperty("error");
    expect(detectKind("big.csv", 11 * 1024 * 1024, encoder.encode("a"))).toHaveProperty("error");
    expect(detectKind("list.csv", 100, encoder.encode("Teacher name,Code\n"))).toEqual({ kind: "csv" });
    expect(detectKind("scan.JPG", 100, new Uint8Array([0xff, 0xd8, 0xff, 0xe0]))).toEqual({ kind: "jpeg" });
  });
});

describe("subject and grade matching", () => {
  it("matches only when unambiguous, and says how", () => {
    expect(matchSubject("MATH", ctx.subjects)).toMatchObject({ subjectId: SUBJECTS.maths.id, match: "exact" });
    expect(matchSubject("Maths", ctx.subjects)).toMatchObject({ subjectId: SUBJECTS.maths.id, match: "inferred" });
    expect(matchSubject("Account (ACC)", ctx.subjects)).toMatchObject({ subjectId: SUBJECTS.acc.id, match: "exact" });
    // "Science" is a word of both General Science and Computer Science: ambiguous, never guessed.
    expect(matchSubject("Science", ctx.subjects)).toMatchObject({ subjectId: null, match: "ambiguous", candidates: [SUBJECTS.science.id, SUBJECTS.cs.id] });
    // With only General Science, it is unambiguous (inferred, still flagged).
    expect(matchSubject("Science", [SUBJECTS.science, SUBJECTS.maths])).toMatchObject({ subjectId: SUBJECTS.science.id, match: "inferred" });
    expect(matchSubject("Sanskrit", ctx.subjects)).toMatchObject({ subjectId: null, match: "unmatched" });
  });

  it("resolves grade values against the real grades and streams", () => {
    const one = (raw: string) => matchGradeEntry(raw, ctx.grades);
    expect(one("6")[0]).toMatchObject({ gradeId: GRADES.g6.id, match: "exact" });
    expect(one("Grade 9")[0]).toMatchObject({ gradeId: GRADES.g9.id, match: "exact" });
    expect(one("XI")[0]).toMatchObject({ gradeId: GRADES.g11.id, match: "exact" });
    expect(one("12 Science")[0]).toMatchObject({ gradeId: GRADES.g12.id, whole: false, streamIds: [GRADES.g12.streams[1]!.id], streams: ["Science"], match: "exact" });
    expect(one("11 all streams")[0]).toMatchObject({ gradeId: GRADES.g11.id, whole: true, streamIds: [], problem: null });
    // A streamed grade without a stream is never read as every stream.
    expect(one("11")[0]).toMatchObject({ gradeId: GRADES.g11.id, whole: false, streamIds: [], problem: expect.stringMatching(/Class 11 has streams \(Commerce, Science\): say which one/) });
    expect(one("6")[0]).toMatchObject({ gradeId: GRADES.g6.id, whole: true }); // unstreamed: the entire grade
    expect(one("11 Arts")[0]).toMatchObject({ gradeId: GRADES.g11.id, match: "unmatched", problem: expect.stringMatching(/no stream called “Arts”/) });
    expect(one("8 Commerce")[0]!.problem).toMatch(/Grade 8 has no streams/);
    expect(one("6-8").map((e) => e.gradeId)).toEqual([GRADES.g6.id, GRADES.g7.id, GRADES.g8.id]);
    expect(one("11-12").every((e) => e.problem !== null)).toBe(true); // a range over streamed grades still needs streams
    expect(one("15")[0]).toMatchObject({ gradeId: null, match: "unmatched" });
    expect(matchGradeEntry("6", [GRADES.g6, { ...GRADES.g7, id: "x", name: "Class VI" }])[0]).toMatchObject({ match: "ambiguous" });
  });
});

describe("stream eligibility in the import", () => {
  it("Commerce only (Ritu Malhotra): stream rows for Class 11 and 12 Commerce, nothing for Science (12)", () => {
    const { rows } = rowsFromCsv(`${HEADER}\nRitu Malhotra,T-RM,,ACC,,Selected grades,"11 Commerce, 12 Commerce",\n`);
    const issues = validateRows(rows, ctx);
    expect(rowStatus(rows[0]!, issues.get(rows[0]!.id))).toBe("ready");
    const link = planImport(rows, issues, ctx)[0]!.links[0]!;
    expect(link.grades).toEqual([]);
    expect(link.streams.map((s) => s.label)).toEqual(["Class 11 Commerce", "Class 12 Commerce"]);
    expect(link.streams.map((s) => s.streamId)).not.toContain(GRADES.g11.streams[1]!.id);
  });

  it("Grade 9, 10 and the Science streams (Anjali Gupta): entire grades + single streams", () => {
    const { rows } = rowsFromCsv(`${HEADER}\nAnjali Gupta,T-AG,,PHY,,,"9, 10, 11 Science, 12 Science",\n`);
    const link = planImport(rows, validateRows(rows, ctx), ctx)[0]!.links[0]!;
    expect(link.grades.map((g) => g.label)).toEqual(["Grade 9", "Grade 10"]);
    expect(link.streams.map((s) => s.label)).toEqual(["Class 11 Science", "Class 12 Science"]);
  });

  it("rejects unknown streams and bare streamed grades as errors to resolve (13)", () => {
    const { rows } = rowsFromCsv(`${HEADER}\nA,,,ACC,,,"11 Arts",\nB,,,ACC,,,11,\n`);
    const issues = validateRows(rows, ctx);
    expect(issues.get(rows[0]!.id)!.filter((i) => i.level === "error").map((i) => i.message)).toEqual([expect.stringMatching(/no stream called “Arts”/)]);
    expect(issues.get(rows[1]!.id)!.filter((i) => i.level === "error").map((i) => i.message)).toEqual([expect.stringMatching(/Class 11 has streams/)]);
    expect(planImport(rows, issues, ctx)).toEqual([]);
  });

  it("a separate streams column completes a bare streamed grade; the entire grade wins over its streams", () => {
    const { rows } = rowsFromCsv(`Teacher name,Primary subject,Eligible grades,Eligible streams\nA,ACC,"11, 12",Commerce\nB,ACC,"11 Commerce, 11 all streams",\n`);
    expect(rows[0]!.grades.map((g) => [g.gradeId, g.whole, g.streams, g.problem])).toEqual([
      [GRADES.g11.id, false, ["Commerce"], null],
      [GRADES.g12.id, false, ["Commerce"], null],
    ]);
    expect(rows[1]!.grades.map((g) => [g.gradeId, g.whole, g.streamIds])).toEqual([[GRADES.g11.id, true, []]]);
  });

  it("row editor round trip: a choice for a grade resolves its unresolved entry; other errors stay", () => {
    const { rows } = rowsFromCsv(`${HEADER}\nA,,,ACC,,,"11, 15",\n`);
    const entries = rows[0]!.grades;
    expect(selectionFromEntries(entries)).toEqual({ wholeGradeIds: [], streamIds: [] });
    const next = entriesFromSelection({ wholeGradeIds: [], streamIds: [GRADES.g11.streams[0]!.id] }, ctx.grades, entries);
    expect(next.map((e) => [e.gradeId, e.whole, e.streams, e.problem === null, e.match])).toEqual([
      [GRADES.g11.id, false, ["Commerce"], true, "manual"],
      [null, false, [], true, "unmatched"], // "15" still has to be removed
    ]);
  });
});

describe("validation", () => {
  const validate = (csv: string) => {
    const { rows } = rowsFromCsv(csv);
    return { rows, issues: validateRows(rows, ctx) };
  };
  const errors = (issues: ReturnType<typeof validateRows>, row: DraftRow) => issues.get(row.id)!.filter((i) => i.level === "error").map((i) => i.message);

  it("invalid subjects and grades are errors to resolve", () => {
    const { rows, issues } = validate(`${HEADER}\nA,,,Sanskrit,Science,,"6, 15, 11 Arts",\n`);
    const list = errors(issues, rows[0]!);
    expect(list).toEqual(
      expect.arrayContaining([
        expect.stringMatching(/“Sanskrit” does not match any subject/),
        expect.stringMatching(/“Science” could be General Science or Computer Science/),
        expect.stringMatching(/“15” does not match a grade of 2027-28/),
        expect.stringMatching(/no stream called “Arts”/),
      ]),
    );
    expect(rowStatus(rows[0]!, issues.get(rows[0]!.id))).toBe("error");
  });

  it("duplicate employee codes in the file and codes that already exist are errors", () => {
    const { rows, issues } = validate(`${HEADER}\nA,t-5,,,,,,\nB, T-5 ,,,,,,\nC,t001,,,,,,\n`);
    expect(errors(issues, rows[0]!)).toEqual([expect.stringMatching(/T-5 is used by more than one row/)]);
    expect(errors(issues, rows[1]!)).toEqual([expect.stringMatching(/T-5 is used by more than one row/)]);
    expect(errors(issues, rows[2]!)).toEqual([expect.stringMatching(/T001 already belongs to Existing Teacher/)]);
    // Skipping one duplicate clears the other.
    rows[1]!.skipped = true;
    expect(errors(validateRows(rows, ctx), rows[0]!)).toEqual([]);
  });

  it("a re-uploaded row of an existing teacher (same code and name) completes it; a different name is still a conflict (9)", () => {
    const same = validate(`${HEADER}\nExisting Teacher,t001,,English,,,8,\n`);
    expect(errors(same.issues, same.rows[0]!)).toEqual([]);
    expect(same.issues.get(same.rows[0]!.id)!.some((i) => i.level === "warning" && /already exists in this school .* only the subjects and eligibility that are missing are added/.test(i.message))).toBe(true);
    const planned = planImport(same.rows, same.issues, ctx);
    expect(planned[0]!.existingTeacherId).toBe(ctx.existing[0]!.id);

    const other = validate(`${HEADER}\nSomeone Else,T001,,English,,,8,\n`);
    expect(errors(other.issues, other.rows[0]!)).toEqual([expect.stringMatching(/T001 already belongs to Existing Teacher/)]);
    expect(planImport(other.rows, other.issues, ctx)).toEqual([]);
  });

  it("missing eligibility is never read as All grades", () => {
    const { rows, issues } = validate(`${HEADER}\nA,,,Maths,,,,\nB,,,Maths,,Selected grades,,\nC,,,Maths,,,6,\n`);
    expect(errors(issues, rows[0]!)).toEqual([expect.stringMatching(/Grade eligibility is missing/)]);
    expect(errors(issues, rows[1]!)).toEqual([expect.stringMatching(/Selected grades is chosen but no grades are listed/)]);
    expect(errors(issues, rows[2]!)).toEqual([]);
    expect(rows[0]!.mode).toBeNull();
  });

  it("selected grades need a draft year; All grades does not", () => {
    const { rows } = rowsFromCsv(`${HEADER}\nA,,,Maths,,,6,\nB,,,Maths,,All grades,,\n`);
    const issues = validateRows(rows, context({ yearIsDraft: false, yearName: "2026-27" }));
    expect(errors(issues, rows[0]!)).toEqual([expect.stringMatching(/only be recorded while 2026-27 is a draft year/)]);
    expect(errors(issues, rows[1]!)).toEqual([]);
  });

  it("missing name, invalid status and invalid mode are errors; same name as an existing teacher is a warning", () => {
    const { rows, issues } = validate(`${HEADER}\n,T9,,,,,,\nExisting Teacher,,,English,,Some,6,Maybe\n`);
    expect(errors(issues, rows[0]!)).toEqual(["Teacher name is required"]);
    expect(errors(issues, rows[1]!)).toEqual(expect.arrayContaining([expect.stringMatching(/Status “Maybe”/), expect.stringMatching(/Eligibility mode “Some”/)]));
    expect(issues.get(rows[1]!.id)!.some((i) => i.level === "warning" && /already exists in this school/.test(i.message))).toBe(true);
  });
});

describe("OCR layout and confidence", () => {
  const word = (text: string, x: number, y: number, confidence = 95): Word => ({ text, confidence, x0: x, y0: y, x1: x + text.length * 9, y1: y + 14 });
  const header = [word("Teacher", 10, 10), word("name", 80, 10), word("Code", 250, 10), word("Subject", 400, 10), word("Grades", 600, 10)];

  it("rebuilds rows and columns from word positions; low confidence is kept per field and needs review", () => {
    const words = [...header, word("Asha", 10, 40), word("Rao", 60, 41), word("T7", 250, 39), word("Maths", 400, 40), word("6,", 600, 40), word("7", 625, 40, 41)];
    const table = wordsToTable(words);
    expect(table[1]!.map((c: Cell) => c.text)).toEqual(["Asha Rao", "T7", "Maths", "6, 7"]);
    expect(table[1]![3]!.confidence).toBe(41);
    const rows = buildRows(extractRecords({ kind: "ocr", rows: table, label: "test" }), ctx);
    expect(rows[0]!.uncertain).toEqual(["grades"]);
    expect(rows[0]!.verified).toBe(false);
    const issues = validateRows(rows, ctx);
    expect(rowStatus(rows[0]!, issues.get(rows[0]!.id))).toBe("review");
    expect(issues.get(rows[0]!.id)!.find((i) => i.level === "review")!.message).toMatch(/low confidence: Eligible grades/);
    expect(planImport(rows, issues, ctx)).toEqual([]); // never imported unconfirmed
    rows[0]!.verified = true;
    const after = validateRows(rows, ctx);
    expect(rowStatus(rows[0]!, after.get(rows[0]!.id))).not.toBe("review");
    expect(summarise(rows, after).importable).toBe(1);
  });

  it("a header whose cells touch (one PDF text run) is split by the column names", () => {
    // Measured from a real Chromium PDF of a table without cell padding: the header is ONE text item.
    const line = (text: string, x: number, y: number, width: number): Word[] => {
      const perChar = width / text.length;
      return [...text.matchAll(/\S+/g)].map((m) => ({ text: m[0], confidence: null, x0: x + m.index * perChar, y0: y, x1: x + (m.index + m[0].length) * perChar, y1: y + 12 }));
    };
    const words = [
      ...line("Teacher name Employee code Primary subject Eligible grades", 9.7, 58, 321.5),
      ...line("Text Pdf", 9.7, 76, 40.8),
      ...line("T-9", 85.9, 76, 16.2),
      ...line("English", 167.4, 76, 36.7),
      ...line("8", 254.9, 76, 6),
    ];
    const rows = buildRows(extractRecords({ kind: "pdf-text", rows: wordsToTable(words), label: "t" }), ctx);
    expect(rows).toHaveLength(1);
    expect(rows[0]).toMatchObject({ name: "Text Pdf", employeeCode: "T-9", verified: true });
    expect(rows[0]!.subjects[0]).toMatchObject({ subjectId: SUBJECTS.english.id });
    expect(rows[0]!.grades[0]).toMatchObject({ gradeId: GRADES.g8.id });
  });

  it("a wrapped cell continues the previous teacher", () => {
    const words = [...header, word("Asha", 10, 40), word("T7", 250, 40), word("Maths,", 400, 40), word("6", 600, 40), word("Physics", 400, 58)];
    const rows = buildRows(extractRecords({ kind: "ocr", rows: wordsToTable(words), label: "t" }), ctx);
    expect(rows).toHaveLength(1);
    expect(rows[0]!.subjects.map((s) => s.subjectId)).toEqual([SUBJECTS.maths.id, SUBJECTS.physics.id]);
  });
});
