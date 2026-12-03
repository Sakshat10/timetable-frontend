import { expect, request, test, type APIRequestContext, type Locator, type Page } from "@playwright/test";
import * as XLSX from "xlsx";
import { seed } from "./support/seed";
import { scannedPdf, tableImage } from "./support/import-fixtures";

/**
 * [real] Bulk teacher import against the disposable backend (:4010). Every teacher created here carries RUN in its
 * name and employee code, and is deleted in afterAll. Assertions on what was saved read the backend's own API.
 *
 * Import model (FEATURE-API-MATRIX M6): POST /teachers/bulk → POST /teachers/:id/subjects {type, gradeScope} →
 * POST /teacher-subjects/:id/grades (this DRAFT year) → PATCH isActive:false for Inactive rows. Never assignments.
 */
test.describe.configure({ mode: "serial" });

const RUN = Date.now().toString(36).toUpperCase();
const code = (n: number) => `IMP-${RUN}-${n}`;
const YEAR = () => seed().academicYears.future.id;
const importUrl = () => `/years/${YEAR()}/teachers/import`;
const HEADER = "Teacher name,Employee code,Email,Primary subject,Additional subjects,Eligibility mode,Eligible grades,Status";

interface Ref {
  id: string;
  name: string;
  code: string;
}
let subjects: Ref[] = [];
let grades: { id: string; name: string; streams: { id: string; name: string }[] }[] = [];
const subject = (c: string) => subjects.find((s) => s.code === c)!;
const grade = (name: string) => grades.find((g) => g.name === name)!;

/** What the backend stored for the teacher with this code: links with their ENTIRE grades and single streams (this year). */
async function savedTeacher(api: APIRequestContext, employeeCode: string) {
  const all = (await (await api.get("/api/teachers")).json()).data as { id: string; name: string; employeeCode: string | null; isActive: boolean }[];
  const matches = all.filter((t) => t.employeeCode === employeeCode);
  if (matches.length !== 1) return { count: matches.length, teacher: null, links: [] as { code: string; type: string; gradeScope: string; grades: string[]; streams: string[] }[] };
  const teacher = matches[0]!;
  const linkRows = (await (await api.get(`/api/teachers/${teacher.id}/subjects`)).json()).data as { id: string; type: string; gradeScope: string; subject: { code: string } }[];
  const links = [];
  for (const link of linkRows) {
    const e = (await (await api.get(`/api/teacher-subjects/${link.id}/eligibility`)).json()).data as {
      wholeGrades: { gradeName: string; academicYearId: string }[];
      streams: { gradeName: string; streamName: string; academicYearId: string }[];
    };
    links.push({
      code: link.subject.code,
      type: link.type,
      gradeScope: link.gradeScope,
      grades: e.wholeGrades.filter((g) => g.academicYearId === YEAR()).map((g) => g.gradeName).sort(),
      streams: e.streams.filter((x) => x.academicYearId === YEAR()).map((x) => `${x.gradeName} ${x.streamName}`).sort(),
    });
  }
  links.sort((a, b) => a.code.localeCompare(b.code));
  return { count: 1, teacher, links };
}

async function upload(page: Page, name: string, mimeType: string, buffer: Buffer) {
  await page.goto(importUrl());
  await page.getByLabel("Teacher list file").setInputFiles({ name, mimeType, buffer });
}

const previewTable = (page: Page) => page.getByRole("table", { name: "Teachers to import" });
const previewRow = (page: Page, line: number) => previewTable(page).locator(`tr[data-row-line="${line}"]`);

async function importAll(page: Page, expected: number) {
  await page.getByRole("button", { name: "Review and import" }).click();
  const dialog = page.getByRole("dialog");
  await expect(dialog.getByRole("heading", { name: `Import ${expected} teacher${expected === 1 ? "" : "s"}?` })).toBeVisible();
  const ack = dialog.getByRole("checkbox", { name: /I have reviewed the warnings/ });
  if (await ack.isVisible()) await ack.check();
  await dialog.getByRole("button", { name: new RegExp(`^Import ${expected} teachers?$`) }).click();
  await expect(page.getByRole("heading", { name: /^Import (complete|finished with problems)$/ })).toBeVisible({ timeout: 60_000 });
}

const stat = (page: Page, label: string) => page.getByLabel("Import summary").locator("div").filter({ has: page.getByText(label, { exact: true }) }).locator("dd");

/** Opens a row read by OCR, compares and corrects name and code like an administrator would, and confirms it. */
async function correctAndConfirm(page: Page, line: number, name: string, employeeCode: string) {
  await previewTable(page).locator(`tr[data-row-line="${line}"]`).getByRole("button", { name: new RegExp(`^Edit row ${line}`) }).click();
  const editor = page.getByRole("dialog");
  await editor.getByLabel(/^Teacher name/).fill(name);
  await editor.getByLabel(/^Employee code/).fill(employeeCode);
  await editor.getByRole("button", { name: "Confirm row" }).click();
  await expect(editor).toBeHidden();
}

async function chooseOption(scope: Locator, page: Page, trigger: string | RegExp, option: string | RegExp) {
  await scope.getByRole("combobox", { name: trigger, exact: typeof trigger === "string" }).click();
  await page.getByRole("option", { name: option }).click();
}

test.beforeAll(async ({ browser }) => {
  const context = await browser.newContext({ storageState: "e2e/.auth/admin.json" });
  const api = context.request;
  subjects = (await (await api.get("/api/subjects")).json()).data;
  grades = (await (await api.get(`/api/curriculum?academicYearId=${YEAR()}`)).json()).data.grades;
  await context.close();
  for (const c of ["MATH", "PHY", "CS", "ACC", "BST", "ENG", "CHEM"]) expect(subjects.some((s) => s.code === c), `seed subject ${c}`).toBe(true);
  expect(grade("Grade 8"), "seed grade Grade 8 in the future year").toBeTruthy();
  expect(grade("Class 11")?.streams.map((s) => s.name)).toEqual(expect.arrayContaining(["Commerce", "Science"]));
});

test.afterAll(async ({ browser }) => {
  const context = await browser.newContext({ storageState: "e2e/.auth/admin.json" });
  const all = (await (await context.request.get("/api/teachers")).json()).data as { id: string; employeeCode: string | null; name: string }[];
  for (const t of all.filter((t) => t.employeeCode?.startsWith(`IMP-${RUN}`) || t.name.includes(RUN))) await context.request.delete(`/api/teachers/${t.id}`);
  await context.close();
});

test("[real] unauthorised: the import page needs a session and its endpoints refuse anonymous calls", async ({ browser, baseURL }) => {
  const context = await browser.newContext({ storageState: { cookies: [], origins: [] } }); // no session (the project default would sign in)
  const page = await context.newPage();
  await page.goto(importUrl());
  await expect(page).toHaveURL(/\/login\?next=/);
  const api = await request.newContext({ baseURL, storageState: { cookies: [], origins: [] } }); // explicitly anonymous
  expect((await api.post("/api/teachers/bulk", { data: { teachers: [{ name: `Anon ${RUN}` }] }, headers: { "Idempotency-Key": `anon-${RUN}` } })).status()).toBe(401);
  expect((await api.post("/api/teachers/00000000-0000-4000-8000-000000000000/subjects", { data: { subjectId: subjects[0]!.id, type: "PRIMARY" } })).status()).toBe(401);
  await api.dispose();
  await context.close();
});

test("[real] CSV: errors block the import until resolved; teachers are created with separate subject and grade eligibility", async ({ page }) => {
  const csv = [
    HEADER,
    `Imp Asha ${RUN},${code(1).toLowerCase()},asha@example.invalid,Maths,"Physics, CS",,"8, 11 Commerce",Active`,
    `Imp Ravi ${RUN},${code(2)},,ACC,BST,All grades,,Inactive`,
    `Imp Dup ${RUN},${code(1)},,English,,,8,`,
    `Imp Fix ${RUN},${code(4)},,Geography,,,"8, 15",`,
  ].join("\n");
  await upload(page, "teachers.csv", "text/csv", Buffer.from(csv));
  await expect(previewTable(page)).toBeVisible();
  await expect(page.getByText("The “Email” column is not imported")).toBeVisible();
  await expect(page.getByRole("button", { name: /^Errors/ })).toContainText("3");
  await expect(page.getByRole("button", { name: "Review and import" })).toBeDisabled();
  await expect(previewRow(page, 2)).toContainText(`Employee code ${code(1)} is used by more than one row`);
  await expect(previewRow(page, 5)).toContainText("Error");

  // Remove the duplicate row; resolve the unknown subject and grade by hand.
  await page.getByRole("button", { name: "Remove row 4 from the import" }).click();
  await page.getByRole("button", { name: `Edit row 5, Imp Fix ${RUN}` }).click();
  const editor = page.getByRole("dialog");
  await expect(editor.getByText("“Geography” does not match any subject of this school. Choose the subject.")).toBeVisible();
  await chooseOption(editor, page, "Subject 1", "English (ENG)");
  await editor.getByRole("button", { name: "Remove “15”" }).click();
  await editor.getByRole("button", { name: "Done" }).click();
  await expect(previewRow(page, 5)).toContainText("Ready");
  await expect(previewRow(page, 2)).toContainText("Check warnings"); // Maths matched from an abbreviation

  await importAll(page, 3);
  await expect(stat(page, "Records detected")).toHaveText("4");
  await expect(stat(page, "Imported")).toHaveText("3");
  await expect(stat(page, "Skipped")).toHaveText("1");
  await expect(stat(page, "Failed")).toHaveText("0");

  const api = page.request;
  const asha = await savedTeacher(api, code(1));
  expect(asha.count).toBe(1);
  expect(asha.teacher!.isActive).toBe(true);
  // Grade 8 entirely; Class 11 Commerce only (a stream eligibility, not the whole grade).
  expect(asha.links).toEqual([
    { code: "CS", type: "SECONDARY", gradeScope: "SELECTED_GRADES", grades: ["Grade 8"], streams: ["Class 11 Commerce"] },
    { code: "MATH", type: "PRIMARY", gradeScope: "SELECTED_GRADES", grades: ["Grade 8"], streams: ["Class 11 Commerce"] },
    { code: "PHY", type: "SECONDARY", gradeScope: "SELECTED_GRADES", grades: ["Grade 8"], streams: ["Class 11 Commerce"] },
  ]);
  const ravi = await savedTeacher(api, code(2));
  expect(ravi.teacher!.isActive).toBe(false); // created active, given subjects, then deactivated
  expect(ravi.links).toEqual([
    { code: "ACC", type: "PRIMARY", gradeScope: "ALL_GRADES", grades: [], streams: [] },
    { code: "BST", type: "SECONDARY", gradeScope: "ALL_GRADES", grades: [], streams: [] },
  ]);
  expect((await savedTeacher(api, code(4))).links).toEqual([{ code: "ENG", type: "PRIMARY", gradeScope: "SELECTED_GRADES", grades: ["Grade 8"], streams: [] }]);
  // No class assignments are created by an import.
  for (const t of [asha.teacher!, ravi.teacher!]) {
    expect((await (await api.get(`/api/section-subject-teachers?academicYearId=${YEAR()}&teacherId=${t.id}`)).json()).data).toEqual([]);
  }

  await page.getByRole("link", { name: "Go to Teachers" }).click();
  await page.getByLabel("Search teachers").fill(RUN);
  await expect(page.getByRole("link", { name: `Imp Asha ${RUN}` })).toBeVisible();
});

test("[real] XLSX: a workbook with a title row imports directly", async ({ page }) => {
  const book = XLSX.utils.book_new();
  XLSX.utils.book_append_sheet(
    book,
    XLSX.utils.aoa_to_sheet([["Staff list 2027-28"], [], ["Name", "Emp ID", "Subject", "Other subjects", "Classes"], [`Imp Xlsx ${RUN}`, code(10), "PHY", "Chemistry", "11 Science"]]),
    "Staff",
  );
  await upload(page, "staff.xlsx", "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet", Buffer.from(XLSX.write(book, { type: "buffer", bookType: "xlsx" })));
  await expect(previewRow(page, 4)).toContainText("Class 11 (Science)");
  await importAll(page, 1);
  await expect(stat(page, "Imported")).toHaveText("1");
  expect((await savedTeacher(page.request, code(10))).links).toEqual([
    { code: "CHEM", type: "SECONDARY", gradeScope: "SELECTED_GRADES", grades: [], streams: ["Class 11 Science"] },
    { code: "PHY", type: "PRIMARY", gradeScope: "SELECTED_GRADES", grades: [], streams: ["Class 11 Science"] },
  ]);
});

test("[real] the downloaded template is the styled example layout and imports back", async ({ page }) => {
  await page.goto(importUrl());
  const [download] = await Promise.all([page.waitForEvent("download"), page.getByRole("button", { name: "Download template" }).click()]);
  expect(download.suggestedFilename()).toBe("teacher-import-template.xlsx");
  const bytes = await (await import("node:fs/promises")).readFile((await download.path())!);
  const book = XLSX.read(bytes, { type: "buffer" });
  expect(book.SheetNames).toEqual(["Teachers", "Instructions"]);
  const rows = XLSX.utils.sheet_to_json<string[]>(book.Sheets.Teachers!, { header: 1, defval: "", blankrows: true });
  expect(rows[0]![0]).toBe("TEACHER IMPORT EXAMPLE — 6 TEACHERS");
  expect(rows[2]![0]).toMatch(/^Example template: keep the column headers unchanged/);
  expect(rows[4]).toEqual(["Teacher Name", "Employee Code", "Primary Subject", "Eligible Subjects", "Eligibility Mode", "Eligible Grades / Streams", "Status"]);
  expect(rows[5]).toEqual(["Aarav Malhotra", "TCH101", "BIOLOGY", "BIOLOGY", "SELECTED_GRADES", "9;10;11 Science;12 Science", "ACTIVE"]);
  expect(book.Sheets.Teachers!["!merges"]).toEqual(expect.arrayContaining([expect.objectContaining({ s: { r: 0, c: 0 }, e: { r: 0, c: 6 } })]));
  // Uploading it straight back: the header is found below the title, and all six example teachers are read.
  await page.getByLabel("Teacher list file").setInputFiles({ name: "teacher-import-template.xlsx", mimeType: "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet", buffer: bytes });
  await expect(page.getByText(/6 teacher rows found/)).toBeVisible();
});

test("[real] missing columns and wrong file contents are refused before review", async ({ page }) => {
  await upload(page, "codes.csv", "text/csv", Buffer.from("Employee code,Subject,Grades\nT1,Maths,8\n"));
  await expect(page.getByRole("alert").filter({ hasText: "No “Teacher name” column was found" })).toBeVisible();
  await expect(previewTable(page)).toHaveCount(0);
  await page.getByLabel("Teacher list file").setInputFiles({ name: "list.pdf", mimeType: "application/pdf", buffer: Buffer.from("MZ\x90\x00 not really a pdf") });
  await expect(page.getByRole("alert").filter({ hasText: "its content is not a PDF" })).toBeVisible();
});

test("[real] image OCR: every row needs confirmation; confirmed rows are imported", async ({ page, browser }) => {
  const image = await tableImage(browser, ["Teacher name", "Employee code", "Primary subject", "Eligible grades"], [
    [`Meera Nair ${RUN}`, code(20), "English", "8, 11 Commerce"],
    [`Kabir Shah ${RUN}`, code(21), "Chemistry", "11 Science"],
  ]);
  await upload(page, "staff-photo.png", "image/png", image.buffer);
  await expect(previewTable(page)).toBeVisible({ timeout: 90_000 });
  await expect(page.getByText("PNG image · Image read by OCR · 2 teacher rows found")).toBeVisible();
  await expect(page.getByRole("button", { name: /^Needs review/ })).toContainText("2");
  await expect(page.getByRole("button", { name: "Review and import" })).toBeDisabled();
  // What the recogniser read. Plain words and digits come through; random codes such as the run id can be misread
  // (0/O), and are then highlighted with their confidence. The administrator corrects them in the row editor.
  await expect(previewRow(page, 2)).toContainText("Meera Nair");
  await expect(previewRow(page, 2)).toContainText("English");
  await expect(previewRow(page, 2)).toContainText("Grade 8, Class 11 (Commerce)");
  await expect(previewRow(page, 3)).toContainText("Kabir Shah");
  await expect(previewRow(page, 3)).toContainText("Class 11 (Science)");

  for (const [line, name, employeeCode] of [[2, `Meera Nair ${RUN}`, code(20)], [3, `Kabir Shah ${RUN}`, code(21)]] as const) {
    await correctAndConfirm(page, line, name, employeeCode);
  }
  await expect(page.getByRole("button", { name: /^Needs review/ })).toContainText("0");
  await importAll(page, 2);
  await expect(stat(page, "Imported")).toHaveText("2");
  expect((await savedTeacher(page.request, code(20))).links).toEqual([{ code: "ENG", type: "PRIMARY", gradeScope: "SELECTED_GRADES", grades: ["Grade 8"], streams: ["Class 11 Commerce"] }]);
  expect((await savedTeacher(page.request, code(21))).links).toEqual([{ code: "CHEM", type: "PRIMARY", gradeScope: "SELECTED_GRADES", grades: [], streams: ["Class 11 Science"] }]);
});

test("[real] low-confidence OCR is highlighted and never imported without confirmation", async ({ page, browser }) => {
  const image = await tableImage(browser, ["Teacher name", "Employee code", "Primary subject", "Eligible grades"], [[`Tara Bose ${RUN}`, code(30), "English", "8"]], { fontSize: 13, blur: 0.9 });
  await upload(page, "blurry.png", "image/png", image.buffer);
  await expect(previewTable(page)).toBeVisible({ timeout: 90_000 });
  await expect(page.getByRole("button", { name: "Review and import" })).toBeDisabled();
  // A degraded image: values are read with low confidence and highlighted (with their confidence for screen readers).
  await expect(previewTable(page).getByText(/low confidence, \d+%/).first()).toBeAttached();
  // Uncertain values are never matched silently: the row is blocked (an error for an unreadable subject or grade,
  // or "Needs review" until confirmed), and bulk confirmation never includes rows with low-confidence values.
  await expect(previewRow(page, 2).getByText(/^(Error|Needs review)$/)).toBeVisible();
  await expect(page.getByRole("button", { name: /^Confirm \d+ rows?…$/ })).toHaveCount(0);
  await expect(page.getByRole("button", { name: "Review and import" })).toBeDisabled();
});

test("[real] scanned PDF (no text layer) is read by OCR; a text PDF is read directly", async ({ page, browser }) => {
  const jpeg = await tableImage(browser, ["Teacher name", "Employee code", "Primary subject", "Eligibility mode"], [[`Imran Ali ${RUN}`, code(40), "Physics", "All grades"]], { type: "jpeg" });
  await upload(page, "scan.pdf", "application/pdf", scannedPdf(jpeg.buffer, jpeg.width, jpeg.height));
  await expect(previewTable(page)).toBeVisible({ timeout: 90_000 });
  await expect(page.getByText(/Scanned PDF read by OCR \(1 page\)/)).toBeVisible();
  await expect(previewRow(page, 2)).toContainText("Imran Ali");
  await expect(previewRow(page, 2)).toContainText("Physics");
  await expect(previewRow(page, 2)).toContainText("All grades");
  await expect(previewRow(page, 2)).toContainText("Needs review");
  await correctAndConfirm(page, 2, `Imran Ali ${RUN}`, code(40));
  await importAll(page, 1);
  expect((await savedTeacher(page.request, code(40))).links).toEqual([{ code: "PHY", type: "PRIMARY", gradeScope: "ALL_GRADES", grades: [], streams: [] }]);

  // A PDF with real text (printed from a document) needs no OCR and no row confirmation.
  const doc = await browser.newPage();
  await doc.setContent(`<table border="1" cellpadding="6" style="font:14px Arial;border-collapse:collapse"><tr><th>Teacher name</th><th>Employee code</th><th>Primary subject</th><th>Eligible grades</th></tr><tr><td>Text Pdf ${RUN}</td><td>${code(41)}</td><td>English</td><td>8</td></tr></table>`);
  const textPdf = await doc.pdf({ format: "A4" });
  await doc.close();
  await upload(page, "list.pdf", "application/pdf", textPdf);
  await expect(page.getByText(/PDF text \(1 page\)/)).toBeVisible({ timeout: 30_000 });
  await expect(previewRow(page, 2)).toContainText(`Text Pdf ${RUN}`);
  await expect(previewRow(page, 2)).toContainText("Ready");
});

test("[real] partial failure: an incomplete teacher is reported, and retry completes it without creating it twice", async ({ page }) => {
  let failures = 1;
  await page.route(
    (url) => /\/api\/teacher-subjects\/[^/]+\/grades$/.test(url.pathname),
    (route) => {
      if (route.request().method() === "POST" && failures > 0) {
        failures--;
        return route.fulfill({ status: 400, json: { success: false, message: "Simulated failure for the test" } });
      }
      return route.fallback();
    },
  );
  await upload(page, "one.csv", "text/csv", Buffer.from(`${HEADER}\nImp Partial ${RUN},${code(50)},,English,,,"8, 11 Commerce",Inactive\n`));
  await importAll(page, 1);
  await expect(page.getByRole("heading", { name: "Import finished with problems" })).toBeVisible();
  await expect(stat(page, "Incomplete")).toHaveText("1");
  const attention = page.getByRole("list", { name: "Rows that need attention" });
  await expect(attention).toContainText("Simulated failure for the test");
  await expect(attention).toContainText("Still active");
  await expect(attention.getByRole("link", { name: "Open teacher" })).toBeVisible();
  const before = await savedTeacher(page.request, code(50));
  expect(before.count).toBe(1);
  expect(before.teacher!.isActive).toBe(true); // not deactivated while incomplete
  expect(before.links[0]!.grades).toEqual([]); // the Grade 8 step failed…
  expect(before.links[0]!.streams).toEqual(["Class 11 Commerce"]); // …the independent stream step was saved

  await page.getByRole("button", { name: /^Retry 1 row$/ }).click();
  await expect(page.getByRole("heading", { name: "Import complete" })).toBeVisible({ timeout: 30_000 });
  const after = await savedTeacher(page.request, code(50));
  expect(after.count).toBe(1); // still one teacher
  expect(after.links).toEqual([{ code: "ENG", type: "PRIMARY", gradeScope: "SELECTED_GRADES", grades: ["Grade 8"], streams: ["Class 11 Commerce"] }]);
  expect(after.teacher!.isActive).toBe(false);
});

test("[real] uncertain creation: retry re-sends the same request and the server replays it; no duplicate teacher", async ({ page }) => {
  const keys: string[] = [];
  const replayed: boolean[] = [];
  let lose = true;
  await page.route(
    (url) => url.pathname === "/api/teachers/bulk",
    async (route) => {
      keys.push((await route.request().allHeaders())["idempotency-key"] ?? "");
      if (lose) {
        lose = false;
        await route.fetch(); // the server creates the teachers…
        return route.abort("connectionreset"); // …but the answer never arrives
      }
      const response = await route.fetch();
      replayed.push((await response.json()).replayed === true);
      return route.fulfill({ response });
    },
  );
  await upload(page, "retry.csv", "text/csv", Buffer.from(`${HEADER}\nImp Retry ${RUN},${code(60)},,English,,All grades,,\n`));
  await importAll(page, 1);
  await expect(stat(page, "Failed")).toHaveText("1");
  await expect(page.getByText("Retry re-sends the same request")).toBeVisible();
  expect((await savedTeacher(page.request, code(60))).count).toBe(1); // created on the server despite the lost answer

  await page.getByRole("button", { name: /^Retry 1 row$/ }).click();
  await expect(page.getByRole("heading", { name: "Import complete" })).toBeVisible({ timeout: 30_000 });
  expect(keys).toHaveLength(2);
  expect(keys[0]).toBe(keys[1]);
  expect(replayed).toEqual([true]);
  const saved = await savedTeacher(page.request, code(60));
  expect(saved.count).toBe(1);
  expect(saved.links).toEqual([{ code: "ENG", type: "PRIMARY", gradeScope: "ALL_GRADES", grades: [], streams: [] }]);
});

test("[real] stream eligibility: a Commerce-only teacher is imported for Commerce and never for Science (12)", async ({ page }) => {
  await upload(page, "ritu.csv", "text/csv", Buffer.from(`${HEADER}\nRitu Malhotra ${RUN},${code(70)},,ACC,,Selected grades,"11 Commerce",\n`));
  await expect(previewRow(page, 2)).toContainText("Class 11 (Commerce)");
  await expect(previewRow(page, 2)).toContainText("Ready");
  await importAll(page, 1);
  await expect(stat(page, "Imported")).toHaveText("1");
  const saved = await savedTeacher(page.request, code(70));
  expect(saved.links).toEqual([{ code: "ACC", type: "PRIMARY", gradeScope: "SELECTED_GRADES", grades: [], streams: ["Class 11 Commerce"] }]);
  // The backend agrees: pinning her to a Science section of Class 11 is refused with its own message.
  const sections = (await (await page.request.get(`/api/curriculum?academicYearId=${YEAR()}`)).json()).data.grades
    .flatMap((g: { curricula: { stream: { name: string } | null; sections: { id: string; name: string }[]; requirements: { id: string; subject: { code: string } }[] }[] }) => g.curricula)
    .find((c: { stream: { name: string } | null; requirements: { subject: { code: string } }[] }) => c.stream?.name === "Science" && c.requirements.some((r) => r.subject.code === "MATH"));
  const linkMath = await page.request.post(`/api/teachers/${saved.teacher!.id}/subjects`, { data: { subjectId: subject("MATH").id, type: "SECONDARY", gradeScope: "SELECTED_GRADES" } });
  const mathLink = (await linkMath.json()).data as { id: string };
  expect((await page.request.put(`/api/teacher-subjects/${mathLink.id}/streams`, { data: { academicYearId: YEAR(), streamIds: [grade("Class 11").streams.find((s) => s.name === "Commerce")!.id] } })).status()).toBe(200);
  const refused = await page.request.post("/api/section-subject-teachers", {
    data: { sectionId: sections.sections[0].id, subjectRequirementId: sections.requirements.find((r: { subject: { code: string } }) => r.subject.code === "MATH").id, teacherId: saved.teacher!.id },
  });
  expect(refused.status()).toBe(400);
  expect((await refused.json()).message).toBe("The teacher is not eligible to teach this subject for the section's stream");
});

test("[real] stream eligibility: an unknown stream and a bare streamed grade block the import (13)", async ({ page }) => {
  await upload(page, "bad-streams.csv", "text/csv", Buffer.from(`${HEADER}\nImp Arts ${RUN},${code(71)},,ACC,,,"11 Arts",\nImp Bare ${RUN},${code(72)},,ACC,,,11,\n`));
  await expect(previewRow(page, 2)).toContainText("Class 11 has no stream called “Arts”");
  await expect(previewRow(page, 3)).toContainText("Class 11 has streams (Commerce, Science): say which one");
  await expect(page.getByRole("button", { name: "Review and import" })).toBeDisabled();
  // Resolve the bare grade by choosing a stream in the row editor.
  await page.getByRole("button", { name: `Edit row 3, Imp Bare ${RUN}` }).click();
  const editor = page.getByRole("dialog");
  await editor.getByRole("checkbox", { name: `Imp Bare ${RUN}: Class 11 Science` }).check();
  await editor.getByRole("button", { name: "Done" }).click();
  await expect(previewRow(page, 3)).toContainText("Class 11 (Science)");
  await expect(previewRow(page, 3)).toContainText("Ready");
  await expect(previewRow(page, 2)).toContainText("Error");
});

/** How many teachers the backend has for each of these exact employee codes (1 each proves "no duplicates"). */
async function teachersByCode(api: APIRequestContext, codes: string[]) {
  const all = (await (await api.get("/api/teachers")).json()).data as { id: string; employeeCode: string | null }[];
  return new Map(codes.map((c) => [c, all.filter((t) => t.employeeCode === c).length]));
}

test("[real] a server error while saving eligibility is reported as a server error, verified, and retried without duplicates (6)", async ({ page }) => {
  // What a backend without the stream migration answers for every grade: HTTP 500 with the generic envelope.
  let grades500 = true;
  await page.route(
    (url) => /\/api\/teacher-subjects\/[^/]+\/grades$/.test(url.pathname),
    (route) => (route.request().method() === "POST" && grades500 ? route.fulfill({ status: 500, json: { success: false, message: "An unexpected error occurred" } }) : route.fallback()),
  );
  const rows = [1, 2, 3, 4, 5].map((n) => `Imp Srv${n} ${RUN},${code(100 + n)},,English,,,"8, 11 Commerce",`);
  await upload(page, "server-error.csv", "text/csv", Buffer.from([HEADER, ...rows].join("\n")));
  await importAll(page, 5);
  await expect(page.getByRole("heading", { name: "Import finished with problems" })).toBeVisible();
  const stopped = page.getByRole("alert").filter({ hasText: "The import stopped." });
  await expect(stopped).toContainText("Server error: The server reported an internal error (HTTP 500)");
  await expect(stopped).toContainText("3 times in a row");
  const attention = page.getByRole("list", { name: "Rows that need attention" });
  await expect(attention).toContainText("Server error: The server reported an internal error (HTTP 500). The details are in the server log. Checked on the server: not saved.");
  await expect(page.getByText(/the connection failed/i)).toHaveCount(0);
  await expect(stat(page, "Imported")).toHaveText("0");
  await expect(stat(page, "Incomplete")).toHaveText("5");
  // Backend state: every teacher exists exactly once; no grade was saved. Teachers reached before the stop are linked to English; the
  // others were not attempted (nothing more was sent once the server had failed 3 times in a row).
  const srvCodes = [1, 2, 3, 4, 5].map((n) => code(100 + n));
  expect([...(await teachersByCode(page.request, srvCodes)).values()]).toEqual([1, 1, 1, 1, 1]);
  let linked = 0;
  for (let n = 1; n <= 5; n++) {
    const links = (await savedTeacher(page.request, code(100 + n))).links;
    expect(links.every((l) => l.code === "ENG" && l.grades.length === 0)).toBe(true);
    linked += links.length;
  }
  expect(linked).toBeGreaterThanOrEqual(3);
  expect(linked).toBeLessThan(5 + 1);

  // The server works again: Retry completes only what is missing.
  grades500 = false;
  await page.getByRole("button", { name: /^Retry 5 rows$/ }).click();
  await expect(page.getByRole("heading", { name: "Import complete" })).toBeVisible({ timeout: 60_000 });
  await expect(stat(page, "Imported")).toHaveText("5");
  expect([...(await teachersByCode(page.request, srvCodes)).values()]).toEqual([1, 1, 1, 1, 1]);
  for (let n = 1; n <= 5; n++) {
    expect((await savedTeacher(page.request, code(100 + n))).links).toEqual([{ code: "ENG", type: "PRIMARY", gradeScope: "SELECTED_GRADES", grades: ["Grade 8"], streams: ["Class 11 Commerce"] }]);
  }
});

test("[real] a 500 AFTER the backend saved the grade is checked and counted as saved", async ({ page }) => {
  await page.route(
    (url) => /\/api\/teacher-subjects\/[^/]+\/grades$/.test(url.pathname),
    async (route) => {
      if (route.request().method() !== "POST") return route.fallback();
      await route.fetch(); // applied by the backend…
      return route.fulfill({ status: 500, json: { success: false, message: "An unexpected error occurred" } }); // …but the answer is an error
    },
  );
  await upload(page, "lost.csv", "text/csv", Buffer.from(`${HEADER}\nImp Lost ${RUN},${code(110)},,English,,,8,\n`));
  await importAll(page, 1);
  await expect(page.getByRole("heading", { name: "Import complete" })).toBeVisible();
  expect((await savedTeacher(page.request, code(110))).links).toEqual([{ code: "ENG", type: "PRIMARY", gradeScope: "SELECTED_GRADES", grades: ["Grade 8"], streams: [] }]);
});

test("[real] re-uploading a partially imported roster completes the existing teachers without duplicates (7, 8, 9)", async ({ page }) => {
  const csv = Buffer.from([HEADER, `Imp Again1 ${RUN},${code(120)},,ACC,,,"11 Commerce",`, `Imp Again2 ${RUN},${code(121)},,PHY,,,"8, 11 Science",`].join("\n"));
  // First upload: every stream step is refused, so both teachers end up incomplete.
  const streamWrites = (url: URL) => /\/api\/teacher-subjects\/[^/]+\/streams$/.test(url.pathname);
  await page.route(streamWrites, (route) =>
    route.request().method() === "POST" ? route.fulfill({ status: 400, json: { success: false, message: "Simulated refusal for the test" } }) : route.fallback(),
  );
  await upload(page, "again.csv", "text/csv", csv);
  await importAll(page, 2);
  await expect(stat(page, "Incomplete")).toHaveText("2");
  await page.unroute(streamWrites); // the same function that was registered
  expect((await savedTeacher(page.request, code(121))).links).toEqual([{ code: "PHY", type: "PRIMARY", gradeScope: "SELECTED_GRADES", grades: ["Grade 8"], streams: [] }]);

  // The same file again, in a new import: the rows are recognised as the existing teachers and completed.
  await upload(page, "again.csv", "text/csv", csv);
  await expect(previewRow(page, 2)).toContainText("already exists in this school");
  await page.getByRole("button", { name: "Review and import" }).click();
  const dialog = page.getByRole("dialog");
  await expect(dialog).toContainText("2 existing teachers will be completed");
  await dialog.getByRole("checkbox", { name: /I have reviewed the warnings/ }).check();
  await dialog.getByRole("button", { name: /^Import 2 teachers$/ }).click();
  await expect(page.getByRole("heading", { name: "Import complete" })).toBeVisible({ timeout: 60_000 });
  expect([...(await teachersByCode(page.request, [code(120), code(121)])).values()]).toEqual([1, 1]);
  expect((await savedTeacher(page.request, code(120))).links).toEqual([{ code: "ACC", type: "PRIMARY", gradeScope: "SELECTED_GRADES", grades: [], streams: ["Class 11 Commerce"] }]);
  expect((await savedTeacher(page.request, code(121))).links).toEqual([{ code: "PHY", type: "PRIMARY", gradeScope: "SELECTED_GRADES", grades: ["Grade 8"], streams: ["Class 11 Science"] }]);
});

test("[real] acceptance: a 32-row roster imports completely with correct grade and stream eligibility", async ({ page }) => {
  const sets = ["8", "8, 11 Commerce", "11 Commerce", "11 Science", "11 Commerce, 11 Science", "11 all streams"];
  const subjects = ["CS", "MATH", "ENG", "PHY", "CHEM", "ACC", "BST", "ECO"];
  const lines = [HEADER];
  for (let n = 1; n <= 32; n++) lines.push(`Imp R32-${n} ${RUN},${code(200 + n)},,${subjects[n % subjects.length]},,Selected grades,"${sets[n % sets.length]}",${n % 8 === 0 ? "Inactive" : "Active"}`);
  await upload(page, "roster-32.csv", "text/csv", Buffer.from(lines.join("\n")));
  await expect(page.getByRole("button", { name: /^All/ })).toContainText("32");
  await importAll(page, 32);
  await expect(page.getByRole("heading", { name: "Import complete" })).toBeVisible({ timeout: 120_000 });
  for (const [label, value] of [["Records detected", "32"], ["Imported", "32"], ["Incomplete", "0"], ["Failed", "0"], ["Skipped", "0"]]) await expect(stat(page, label)).toHaveText(value);
  const counts = await teachersByCode(page.request, Array.from({ length: 32 }, (_, i) => code(201 + i)));
  expect(counts.size).toBe(32);
  expect([...counts.values()].every((c) => c === 1)).toBe(true);
  const expected: Record<string, { grades: string[]; streams: string[] }> = {
    "8": { grades: ["Grade 8"], streams: [] },
    "8, 11 Commerce": { grades: ["Grade 8"], streams: ["Class 11 Commerce"] },
    "11 Commerce": { grades: [], streams: ["Class 11 Commerce"] },
    "11 Science": { grades: [], streams: ["Class 11 Science"] },
    "11 Commerce, 11 Science": { grades: [], streams: ["Class 11 Commerce", "Class 11 Science"] },
    "11 all streams": { grades: ["Class 11"], streams: [] },
  };
  for (const n of [1, 2, 3, 4, 5, 6, 8, 16]) {
    const saved = await savedTeacher(page.request, code(200 + n));
    expect(saved.links, `row ${n}`).toEqual([{ code: subjects[n % subjects.length], type: "PRIMARY", gradeScope: "SELECTED_GRADES", ...expected[sets[n % sets.length]!]! }]);
    expect(saved.teacher!.isActive, `row ${n} status`).toBe(n % 8 !== 0);
  }
});

test("[real] cross-school isolation: another school cannot see or change imported teachers", async ({ page, baseURL }) => {
  const imported = (await savedTeacher(page.request, code(1))).teacher!;
  const api = await request.newContext({ baseURL, storageState: { cookies: [], origins: [] } }); // school B's own session only
  const created = await api.post("/api/schools", { data: { name: "QA Import Isolation", code: `QA-I${RUN}`, schoolType: "CUSTOM" } });
  test.skip(created.status() === 429, "School creation is rate-limited per address; restart the e2e backend (e2e.sh restart) to run this check.");
  expect(created.status()).toBe(201);
  const school = (await created.json()).data as { id: string; setupToken: string };
  const email = `qa-import-${RUN.toLowerCase()}@example.invalid`;
  expect((await api.post("/api/admin/register", { data: { schoolId: school.id, setupToken: school.setupToken, name: "QA Import", email, password: "QaImport1x" } })).status()).toBe(201);
  const login = await api.post("/api/admin/login", { data: { schoolId: school.id, email, password: "QaImport1x" } });
  test.skip(login.status() === 429, "Login is rate-limited per address; restart the e2e backend to run this check.");
  expect(login.status()).toBe(200);

  const list = (await (await api.get("/api/teachers")).json()).data as { id: string; name: string }[];
  expect(list.some((t) => t.name.includes(RUN))).toBe(false);
  expect([403, 404]).toContain((await api.get(`/api/teachers/${imported.id}`)).status());
  expect([403, 404]).toContain((await api.get(`/api/teachers/${imported.id}/subjects`)).status());
  expect([403, 404]).toContain((await api.post(`/api/teachers/${imported.id}/subjects`, { data: { subjectId: subject("ENG").id, type: "SECONDARY" } })).status());
  expect([403, 404]).toContain((await api.patch(`/api/teachers/${imported.id}`, { data: { isActive: false } })).status());
  // A bulk create from school B lands in school B only.
  const own = await api.post("/api/teachers/bulk", { data: { teachers: [{ name: `B Teacher ${RUN}`, employeeCode: code(1) }] }, headers: { "Idempotency-Key": `iso-${RUN}` } });
  expect(own.status()).toBe(201); // the same employee code is free in another school
  expect((await savedTeacher(page.request, code(1))).count).toBe(1); // school A still has exactly its own
  await api.dispose();
});
