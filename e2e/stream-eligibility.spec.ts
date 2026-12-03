import { expect, test, type APIRequestContext, type Locator, type Page } from "@playwright/test";
import { seed } from "./support/seed";

/**
 * [real] Stream-level teacher eligibility on the teacher page, against the disposable backend. One teacher ("QA-SE … RUN") is created
 * with a Mathematics link and deleted in afterAll. After every save the backend's own answer (GET /teacher-subjects/:id/eligibility) is
 * checked, so the test proves what is stored, not only what is shown.
 */
test.describe.configure({ mode: "serial" });

const RUN = Date.now().toString(36).toUpperCase();
const YEAR = () => seed().academicYears.future.id; // DRAFT: Grade 8 (no streams), Class 11 (Commerce, Science)
let teacherId = "";
let linkId = "";

async function stored(api: APIRequestContext) {
  const e = (await (await api.get(`/api/teacher-subjects/${linkId}/eligibility`)).json()).data as {
    gradeScope: string;
    wholeGrades: { gradeName: string; academicYearId: string }[];
    streams: { gradeName: string; streamName: string; academicYearId: string }[];
  };
  return {
    gradeScope: e.gradeScope,
    whole: e.wholeGrades.filter((g) => g.academicYearId === YEAR()).map((g) => g.gradeName).sort(),
    streams: e.streams.filter((s) => s.academicYearId === YEAR()).map((s) => `${s.gradeName} ${s.streamName}`).sort(),
  };
}

async function openEditor(page: Page): Promise<Locator> {
  await page.goto(`/years/${YEAR()}/teachers/${teacherId}`);
  const card = page.getByTestId("link-row-MATH");
  const toggle = card.getByRole("button", { name: "Change grades and streams" });
  if ((await toggle.getAttribute("aria-expanded")) !== "true") await toggle.click();
  return card;
}

const box = (card: Locator, name: string) => card.getByRole("checkbox", { name: `Mathematics: ${name}`, exact: true });

async function save(page: Page, card: Locator) {
  await card.getByRole("button", { name: "Save eligibility" }).click();
  // Done when every call succeeded and the refetched server state matches: no unsaved changes, no error.
  await expect(card.getByText(/Unsaved changes for/)).toHaveCount(0, { timeout: 15_000 });
  await expect(card.getByRole("alert")).toHaveCount(0);
  await expect(page.getByText("Mathematics: eligibility saved").first()).toBeVisible();
}

test.beforeAll(async ({ browser }) => {
  const context = await browser.newContext({ storageState: "e2e/.auth/admin.json" });
  const api = context.request;
  const teacher = (await (await api.post("/api/teachers", { data: { name: `QA-SE Stream ${RUN}`, employeeCode: `QASE-${RUN}` } })).json()).data as { id: string };
  teacherId = teacher.id;
  const subjects = (await (await api.get("/api/subjects")).json()).data as { id: string; code: string }[];
  const math = subjects.find((s) => s.code === "MATH")!;
  linkId = ((await (await api.post(`/api/teachers/${teacherId}/subjects`, { data: { subjectId: math.id, type: "PRIMARY", gradeScope: "SELECTED_GRADES" } })).json()).data as { id: string }).id;
  await context.close();
});

test.afterAll(async ({ browser }) => {
  const context = await browser.newContext({ storageState: "e2e/.auth/admin.json" });
  if (teacherId) await context.request.delete(`/api/teachers/${teacherId}`);
  await context.close();
});

test("[real] Class 11 Commerce only, then Science only, then both streams (1, 2, 3)", async ({ page }) => {
  const card = await openEditor(page);
  await expect(card).toContainText("Not eligible for any grade in 2027-28 yet");
  await box(card, "Class 11 Commerce").check();
  await expect(box(card, "Class 11, entire grade (all streams)")).not.toBeChecked();
  await expect(card.getByText("1 of 2 streams")).toBeVisible();
  await save(page, card);
  await expect.poll(() => stored(page.request)).toEqual({ gradeScope: "SELECTED_GRADES", whole: [], streams: ["Class 11 Commerce"] });
  await expect(card.getByRole("list", { name: "Mathematics: eligible in 2027-28" })).toHaveText("Class 11· Commerce");

  await box(card, "Class 11 Commerce").uncheck();
  await box(card, "Class 11 Science").check();
  await save(page, card);
  await expect.poll(() => stored(page.request)).toEqual({ gradeScope: "SELECTED_GRADES", whole: [], streams: ["Class 11 Science"] });

  await box(card, "Class 11 Commerce").check();
  await expect(card.getByText("Every stream is ticked one by one.")).toBeVisible(); // offered, never applied silently
  await save(page, card);
  await expect.poll(() => stored(page.request)).toEqual({ gradeScope: "SELECTED_GRADES", whole: [], streams: ["Class 11 Commerce", "Class 11 Science"] });
});

test("[real] the entire grade replaces stream choices only after confirmation; cancel keeps them (4, 9, 10)", async ({ page }) => {
  const card = await openEditor(page);
  await box(card, "Class 11 Science").uncheck(); // start from Commerce only
  await save(page, card);
  await box(card, "Class 11, entire grade (all streams)").click(); // asks first: the box stays unticked until confirmed
  const confirm = page.getByRole("alertdialog");
  await expect(confirm).toContainText("Your stream choice (Commerce) is replaced by the entire grade.");
  await confirm.getByRole("button", { name: "Cancel" }).click();
  await expect(box(card, "Class 11 Commerce")).toBeChecked();
  await expect(box(card, "Class 11, entire grade (all streams)")).not.toBeChecked();
  await expect(card.getByRole("button", { name: "Save eligibility" })).toBeDisabled();
  await expect.poll(() => stored(page.request)).toEqual({ gradeScope: "SELECTED_GRADES", whole: [], streams: ["Class 11 Commerce"] });

  await box(card, "Class 11, entire grade (all streams)").click();
  await page.getByRole("alertdialog").getByRole("button", { name: "Use entire grade" }).click();
  await expect(card.getByRole("checkbox", { name: "Mathematics: Class 11 Science (included in the entire grade)" })).toBeDisabled();
  await save(page, card);
  await expect.poll(() => stored(page.request)).toEqual({ gradeScope: "SELECTED_GRADES", whole: ["Class 11"], streams: [] });
  await expect(card.getByRole("list", { name: "Mathematics: eligible in 2027-28" })).toHaveText("Class 11· All streams");
});

test("[real] an unstreamed grade plus a single stream of a streamed grade (5, 6)", async ({ page }) => {
  const card = await openEditor(page);
  await box(card, "Class 11, entire grade (all streams)").uncheck();
  await box(card, "Class 11 Commerce").check();
  await box(card, "Grade 8, entire grade").check();
  await save(page, card);
  // Saved in the backend's order: entire Class 11 removed, Grade 8 added, then the year's streams replaced.
  await expect.poll(() => stored(page.request)).toEqual({ gradeScope: "SELECTED_GRADES", whole: ["Grade 8"], streams: ["Class 11 Commerce"] });
  await expect(card.getByRole("list", { name: "Mathematics: eligible in 2027-28" })).toHaveText(["Grade 8· All sections", "Class 11· Commerce"].join(""));
});

test("[real] a failed save shows no success, says what failed, and the backend state is shown (11)", async ({ page }) => {
  const card = await openEditor(page);
  const streamsUrl = (url: URL) => url.pathname === `/api/teacher-subjects/${linkId}/streams`;
  await page.route(
    streamsUrl,
    (route) => (route.request().method() === "PUT" ? route.fulfill({ status: 409, json: { success: false, message: "Simulated conflict for the test" } }) : route.fallback()),
  );
  await box(card, "Class 11 Science").check();
  await card.getByRole("button", { name: "Save eligibility" }).click();
  await expect(card.getByRole("alert")).toContainText("Saving the stream choices failed: Simulated conflict for the test");
  await expect(card.getByRole("alert")).toContainText("Nothing was saved.");
  await expect(page.getByText("Mathematics: eligibility saved")).toHaveCount(0);
  await expect(box(card, "Class 11 Science")).toBeChecked(); // the unsaved choice is kept for a retry
  await expect(card.getByRole("list", { name: "Mathematics: eligible in 2027-28" })).toHaveText(["Grade 8· All sections", "Class 11· Commerce"].join(""));
  await expect.poll(() => stored(page.request)).toEqual({ gradeScope: "SELECTED_GRADES", whole: ["Grade 8"], streams: ["Class 11 Commerce"] });
  await page.unroute(streamsUrl);
  await card.getByRole("button", { name: "Discard" }).click();
  await expect(box(card, "Class 11 Science")).not.toBeChecked();
});

test("[real] existing records: ALL_GRADES and grade-level eligibility are shown as before (7, 8)", async ({ page }) => {
  // A seeded teacher with grade-level eligibility only (from before stream eligibility existed): shown as entire grades.
  const teachers = (await (await page.request.get("/api/teachers")).json()).data as { id: string; name: string; subjects: { id: string }[] }[];
  let legacy: { teacherId: string; code: string; whole: string[] } | null = null;
  for (const t of teachers.filter((x) => x.subjects.length > 0 && !x.name.startsWith("QA-"))) {
    const links = (await (await page.request.get(`/api/teachers/${t.id}/subjects`)).json()).data as { id: string; gradeScope: string; subject: { code: string }; streamEligibility?: unknown[] }[];
    for (const l of links.filter((x) => x.gradeScope === "SELECTED_GRADES" && (x.streamEligibility ?? []).length === 0)) {
      const e = (await (await page.request.get(`/api/teacher-subjects/${l.id}/eligibility`)).json()).data as { wholeGrades: { gradeName: string; academicYearId: string }[] };
      const whole = e.wholeGrades.filter((g) => g.academicYearId === YEAR()).map((g) => g.gradeName);
      if (whole.length > 0) {
        legacy = { teacherId: t.id, code: l.subject.code, whole };
        break;
      }
    }
    if (legacy) break;
  }
  test.skip(!legacy, "The seed has no grade-level eligibility in the draft year");
  await page.goto(`/years/${YEAR()}/teachers/${legacy!.teacherId}`);
  const summary = page.getByTestId(`link-row-${legacy!.code}`).getByRole("listitem");
  for (const name of legacy!.whole) await expect(summary.filter({ hasText: name })).toContainText(name === "Class 11" ? "All streams" : "All sections");

  // ALL_GRADES: explained, no stream records created, nothing to tick.
  await page.request.patch(`/api/teacher-subjects/${linkId}`, { data: { gradeScope: "ALL_GRADES" } });
  await page.goto(`/years/${YEAR()}/teachers/${teacherId}`);
  const card = page.getByTestId("link-row-MATH");
  await expect(card).toContainText("All grades and streams");
  await expect(card.getByRole("checkbox")).toHaveCount(0);
  expect((await stored(page.request)).gradeScope).toBe("ALL_GRADES");
});
