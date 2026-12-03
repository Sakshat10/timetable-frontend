import { expect, test, type APIRequestContext } from "@playwright/test";
import { seed } from "./support/seed";

/**
 * [real] Teacher workload capacity against the disposable backend (backend teacher-workload module).
 *
 * Setup (deleted in afterAll): in the DRAFT year, a subject "QA Workload <RUN>" taught 8 periods a week in Grade 8 (2 sections) and in
 * Class 11 Science (2 sections) = 32 periods; two teachers eligible for BOTH groups, with maxima 8 and 4. The backend reports
 * ELIGIBLE_TEACHER_CAPACITY_INSUFFICIENT for both groups with the subject-wide figures 32 / 12 / 20, each teacher counted once (a per-group
 * sum would wrongly say 24). A second subject has a requirement and NO eligible teacher (NO_ELIGIBLE_TEACHER).
 */
test.describe.configure({ mode: "serial" });

const RUN = Date.now().toString(36).toUpperCase();
const YEAR = () => seed().academicYears.future.id;
const created = { subjects: [] as string[], requirements: [] as string[], teachers: [] as string[], pins: [] as string[] };
let subjectName = "";
let teacherA = { id: "", name: "" };
let teacherB = { id: "", name: "" };

const data = async <T>(response: Awaited<ReturnType<APIRequestContext["get"]>>): Promise<T> => {
  expect(response.ok(), `${response.url()} → ${response.status()} ${await response.text()}`).toBe(true);
  return ((await response.json()) as { data: T }).data;
};

async function workloadOf(api: APIRequestContext, teacherId: string) {
  return data<{ maxWeeklyPeriods: number; configuredMaxWeeklyPeriods: number | null; assignedPeriods: number; availableCapacity: number }>(
    await api.get(`/api/teachers/${teacherId}/workload?academicYearId=${YEAR()}`),
  );
}
async function capacityIssues(api: APIRequestContext) {
  const report = await data<{ errors: { code: string; entity: { label: string }; details: Record<string, unknown> }[] }>(await api.get(`/api/timetable-feasibility?academicYearId=${YEAR()}`));
  return report.errors.filter((e) => e.entity.label.includes(RUN));
}

test.beforeAll(async ({ browser }) => {
  const context = await browser.newContext({ storageState: "e2e/.auth/admin.json" });
  const api = context.request;
  const grades = await data<{ id: string; name: string; streams: { id: string; name: string }[] }[]>(await api.get(`/api/curriculum?academicYearId=${YEAR()}`)).then((o) => (o as unknown as { grades: { id: string; name: string; streams: { id: string; name: string }[] }[] }).grades);
  const g8 = grades.find((g) => g.name === "Grade 8")!;
  const g11 = grades.find((g) => g.name === "Class 11")!;
  const science = g11.streams.find((s) => s.name === "Science")!;

  subjectName = `QA Workload ${RUN}`;
  const subject = await data<{ id: string }>(await api.post("/api/subjects", { data: { name: subjectName, code: `QW${RUN}`.slice(0, 20) } }));
  const orphan = await data<{ id: string }>(await api.post("/api/subjects", { data: { name: `QA NoTeacher ${RUN}`, code: `QN${RUN}`.slice(0, 20) } }));
  created.subjects.push(subject.id, orphan.id);
  for (const body of [
    { gradeId: g8.id, subjectId: subject.id, periodsPerWeek: 8 },
    { gradeId: g11.id, streamId: science.id, subjectId: subject.id, periodsPerWeek: 8 },
    { gradeId: g8.id, subjectId: orphan.id, periodsPerWeek: 2 },
  ]) created.requirements.push((await data<{ id: string }>(await api.post("/api/subject-requirements", { data: body }))).id);

  for (const [name, max] of [[`QA-W Anjali ${RUN}`, 8], [`QA-W Ravi ${RUN}`, 4]] as const) {
    const teacher = await data<{ id: string; name: string }>(await api.post("/api/teachers", { data: { name, employeeCode: `QAW-${RUN}-${max}` } }));
    created.teachers.push(teacher.id);
    const link = await data<{ id: string }>(await api.post(`/api/teachers/${teacher.id}/subjects`, { data: { subjectId: subject.id, type: "PRIMARY", gradeScope: "SELECTED_GRADES" } }));
    await data(await api.post(`/api/teacher-subjects/${link.id}/grades`, { data: { gradeId: g8.id } }));
    await data(await api.post(`/api/teacher-subjects/${link.id}/streams`, { data: { streamId: science.id } }));
    await data(await api.patch(`/api/teachers/${teacher.id}/workload`, { data: { maxWeeklyPeriods: max } }));
    if (max === 8) teacherA = teacher;
    else teacherB = teacher;
  }
  await context.close();
});

test.afterAll(async ({ browser }) => {
  const context = await browser.newContext({ storageState: "e2e/.auth/admin.json" });
  const api = context.request;
  for (const id of created.pins) await api.delete(`/api/section-subject-teachers/${id}`);
  for (const id of created.teachers) await api.delete(`/api/teachers/${id}`);
  for (const id of created.requirements) await api.delete(`/api/subject-requirements/${id}`);
  for (const id of created.subjects) await api.delete(`/api/subjects/${id}`);
  await context.close();
});

test("[real] the backend reports the shared shortfall: 32 needed, 12 available (each teacher once), 20 short", async ({ page }) => {
  const issues = await capacityIssues(page.request);
  const capacity = issues.filter((i) => i.code === "ELIGIBLE_TEACHER_CAPACITY_INSUFFICIENT");
  expect(capacity).toHaveLength(2);
  expect(capacity[0]!.details).toMatchObject({ kind: "GROUP", subjectGroups: 2, subjectUnassignedPeriods: 32, subjectRemainingCapacity: 12, subjectShortfall: 20 });
  expect(issues.some((i) => i.code === "NO_ELIGIBLE_TEACHER" && i.entity.label.includes("QA NoTeacher"))).toBe(true);
});

test("[real] readiness: capacity issues offer 'Manage teacher workload'; no-eligible-teacher keeps its own workflow", async ({ page }) => {
  await page.goto(`/years/${YEAR()}/generate`);
  const blocking = page.locator("li").filter({ hasText: `Grade 8 · ${subjectName}` }).filter({ hasText: "Eligible teacher capacity insufficient" });
  await expect(blocking.getByTestId("capacity-figures")).toContainText("Required 32 · Available 12 · Shortfall 20 periods/week");
  await expect(blocking.getByRole("button", { name: "Manage teacher workload" })).toBeVisible();
  const orphan = page.locator("li").filter({ hasText: `QA NoTeacher ${RUN}` }).filter({ hasText: "No eligible teacher" });
  await expect(orphan).toBeVisible();
  await expect(orphan.getByRole("button", { name: "Manage teacher workload" })).toHaveCount(0);
  await expect(orphan.getByRole("link", { name: "Open teachers" })).toBeVisible(); // the existing no-eligible-teacher workflow
});

test("[real] the dialog lists each eligible teacher once; raising maxima re-runs the check and resolves the issue", async ({ page }) => {
  await page.goto(`/years/${YEAR()}/generate`);
  await page.locator("li").filter({ hasText: `Class 11 · ${subjectName}` }).getByRole("button", { name: "Manage teacher workload" }).click();
  const dialog = page.getByRole("dialog");
  await expect(dialog.getByRole("heading", { name: `Insufficient ${subjectName} teacher capacity` })).toBeVisible();
  await expect(dialog.getByLabel("Teacher capacity, periods per week")).toContainText("Required32 periods/weekAvailable12 periods/weekShortfall20 periods/week");
  const rows = dialog.getByRole("table", { name: "Eligible teachers" }).locator("tbody tr");
  await expect(rows).toHaveCount(2); // two teachers, not one row per grade
  await expect(rows.filter({ hasText: teacherA.name })).toContainText("8"); // available 8 (nothing assigned)

  // Not enough yet: Anjali to 20 only (20 + 4 = 24 < 32). The shortfall shrinks; the issue stays.
  await dialog.getByLabel(`Maximum weekly periods for ${teacherA.name}`).fill("20");
  await dialog.getByRole("button", { name: "Save 1 change" }).click();
  await expect(dialog.getByText("Still short by 8 periods a week after the changes.")).toBeVisible({ timeout: 20_000 });
  await expect(dialog.getByLabel("Teacher capacity, periods per week")).toContainText("Available24");

  // Enough: Ravi to 12 (20 + 12 = 32).
  await dialog.getByLabel(`Maximum weekly periods for ${teacherB.name}`).fill("12");
  await dialog.getByRole("button", { name: "Save 1 change" }).click();
  await expect(dialog.getByText("Enough capacity now: this issue is resolved.")).toBeVisible({ timeout: 20_000 });
  await expect(dialog.getByTestId("combined-capacity")).toContainText(`${subjectName}: 32 periods a week needed, 32 available (2 eligible teachers, each counted once).`);
  expect((await workloadOf(page.request, teacherA.id)).maxWeeklyPeriods).toBe(20);
  expect((await workloadOf(page.request, teacherB.id)).maxWeeklyPeriods).toBe(12);
  await dialog.getByRole("button", { name: "Done" }).click();
  // Gone from the blocking issues (warnings about the subject, e.g. "no explicit teacher", are a different matter and may remain).
  await expect(page.locator("li").filter({ hasText: subjectName }).filter({ hasText: "Eligible teacher capacity insufficient" })).toHaveCount(0);
  expect((await capacityIssues(page.request)).filter((i) => i.code === "ELIGIBLE_TEACHER_CAPACITY_INSUFFICIENT")).toEqual([]);
});

test("[real] teacher page: maximum, assigned and available; edit with validation, success and backend refusal", async ({ page }) => {
  // Pin Anjali to one Grade 8 section (8 assigned periods).
  const sections = await data<{ id: string; name: string }[]>(await page.request.get(`/api/grades/${(await page.request.get(`/api/curriculum?academicYearId=${YEAR()}`).then((r) => r.json())).data.grades.find((g: { name: string }) => g.name === "Grade 8").id}/sections`));
  const pin = await data<{ id: string }>(await page.request.post("/api/section-subject-teachers", { data: { sectionId: sections[0]!.id, subjectRequirementId: created.requirements[0], teacherId: teacherA.id } }));
  created.pins.push(pin.id);

  await page.goto(`/years/${YEAR()}/teachers/${teacherA.id}`);
  const metrics = page.getByLabel(`Weekly workload of ${teacherA.name}`);
  await expect(metrics).toContainText(/Maximum weekly periods\s*20/);
  await expect(metrics).toContainText(/Assigned periods\s*8/);
  await expect(metrics).toContainText(/Available capacity\s*12/);

  const input = page.getByLabel("Maximum weekly periods", { exact: true });
  await input.fill("5");
  await page.getByRole("button", { name: "Save maximum" }).click();
  await expect(page.getByRole("alert").filter({ hasText: "already has 8 assigned periods" })).toBeVisible(); // validated before sending
  await input.fill("24");
  await page.getByRole("button", { name: "Save maximum" }).click();
  await expect(page.getByText(`${teacherA.name}: maximum saved`)).toBeVisible();
  await expect(metrics).toContainText(/Maximum weekly periods\s*24/);
  await expect(metrics).toContainText(/Available capacity\s*16/);
  expect(await workloadOf(page.request, teacherA.id)).toMatchObject({ maxWeeklyPeriods: 24, assignedPeriods: 8, availableCapacity: 16 });

  // Back to the school default.
  await page.getByRole("button", { name: /^Use default/ }).click();
  await expect(metrics).toContainText("Default");
  expect((await workloadOf(page.request, teacherA.id)).configuredMaxWeeklyPeriods).toBeNull();
  // The backend's own refusal (below the workload already carried) is shown as it is.
  const refused = await page.request.patch(`/api/teachers/${teacherA.id}/workload`, { data: { maxWeeklyPeriods: 5 } });
  expect(refused.status()).toBe(409);
});

test("[real] teachers list and add-teacher form show and save the maximum", async ({ page }) => {
  await page.goto(`/years/${YEAR()}/teachers`);
  await page.getByLabel("Search teachers").fill(RUN);
  const row = page.getByRole("row").filter({ hasText: teacherB.name });
  await expect(row).toContainText("12"); // max
  await page.getByRole("button", { name: "Add teacher" }).click();
  const dialog = page.getByRole("dialog");
  await dialog.getByLabel("Name").fill(`QA-W New ${RUN}`);
  await dialog.getByLabel("Maximum weekly periods (optional)").fill("26");
  await dialog.getByRole("button", { name: "Add teacher" }).click();
  await expect(dialog).toBeHidden();
  const all = await data<{ id: string; name: string }[]>(await page.request.get("/api/teachers"));
  const fresh = all.find((t) => t.name === `QA-W New ${RUN}`)!;
  created.teachers.push(fresh.id);
  expect((await workloadOf(page.request, fresh.id)).configuredMaxWeeklyPeriods).toBe(26);
});
