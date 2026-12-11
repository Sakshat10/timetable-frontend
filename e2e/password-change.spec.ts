import { expect, request, test } from "@playwright/test";
import { requirePasswordChange } from "./support/db";
import { seed } from "./support/seed";

/**
 * First-login forced password change (backend: POST /api/admin/change-password, mustChangePassword, 403 PASSWORD_CHANGE_REQUIRED).
 * Each test makes its OWN administrator in the seeded school through POST /api/admins (never touches the seeded admin's password)
 * and signs in once with it (the backend allows 5 logins / 15 min / address: restart the e2e backend before a full run).
 *
 * The browser flow needs a session that holds a temporary password. Only the platform owner can issue one; the disposable stack
 * has no owner account, so that test flags its own new admin with one guarded SQL update on the disposable database. It runs only
 * with E2E_ALLOW_SQL=1 (direct SQL on the e2e database needs explicit approval).
 */
test.use({ storageState: { cookies: [], origins: [] } });

const STRONG = "NewPassword1";

async function newAdmin(baseURL: string | undefined, label: string) {
  const owner = await request.newContext({ baseURL, storageState: "e2e/.auth/admin.json" });
  const email = `qa-${label}-${Date.now()}@example.invalid`;
  const password = "TempPassword1";
  const created = await owner.post("/api/admins", { data: { name: `QA ${label}`, email, password } });
  expect(created.status()).toBe(201);
  const id = ((await created.json()).data as { id: string }).id;
  await owner.dispose();
  return { id, email, password, schoolId: seed().login.schoolId };
}

test("a normal administrator is never sent to the change screen", async ({ browser }) => {
  const context = await browser.newContext({ storageState: "e2e/.auth/admin.json" });
  const page = await context.newPage();
  await page.goto("/change-password");
  await page.waitForURL(/\/years\/[0-9a-f-]+\/dashboard|\/setup\//);
  await expect(page.getByRole("heading", { name: "Choose a new password" })).toHaveCount(0);
  await context.close();
});

test("POST /api/admin/change-password: the real contract", async ({ baseURL }) => {
  const admin = await newAdmin(baseURL, "contract");
  const api = await request.newContext({ baseURL });
  const login = await api.post("/api/admin/login", { data: { schoolId: admin.schoolId, email: admin.email, password: admin.password } });
  expect(login.status()).toBe(200);
  expect((await login.json()).data.mustChangePassword).toBe(false);

  const wrong = await api.post("/api/admin/change-password", { data: { currentPassword: "Not-it-1", newPassword: STRONG, confirmPassword: STRONG } });
  expect(wrong.status()).toBe(400);
  expect((await wrong.json()).errors.currentPassword).toEqual(["Current password is incorrect"]);

  const mismatch = await api.post("/api/admin/change-password", { data: { currentPassword: admin.password, newPassword: STRONG, confirmPassword: `${STRONG}x` } });
  expect(mismatch.status()).toBe(400);
  expect((await mismatch.json()).errors).toHaveProperty("confirmPassword");

  const ok = await api.post("/api/admin/change-password", { data: { currentPassword: admin.password, newPassword: STRONG, confirmPassword: STRONG } });
  expect(ok.status()).toBe(200);
  expect((await ok.json()).data).toMatchObject({ mustChangePassword: false });
  // The same session keeps working: no new login is needed after the change.
  expect((await api.get("/api/admin/me")).status()).toBe(200);
  expect((await api.get("/api/academic-years")).status()).toBe(200);
  await api.dispose();
});

test("a temporary password locks the school pages until it is changed, then opens the dashboard", async ({ browser, baseURL }) => {
  test.skip(process.env.E2E_ALLOW_SQL !== "1", "Needs one guarded SQL update on the disposable database: run with E2E_ALLOW_SQL=1 once approved.");
  const admin = await newAdmin(baseURL, "forced");
  requirePasswordChange(admin.id, admin.email); // exactly this test-created admin, or the test fails

  const context = await browser.newContext({ storageState: { cookies: [], origins: [] } });
  const page = await context.newPage();
  await page.goto(`/login?next=${encodeURIComponent(`/years/${seed().academicYears.current.id}/teachers`)}`);
  await page.getByLabel("School ID").fill(admin.schoolId);
  await page.getByLabel("Email").fill(admin.email);
  await page.getByLabel("Password").fill(admin.password);
  await page.getByRole("button", { name: "Sign in" }).click();
  await page.waitForURL(/\/change-password\?next=/);
  await expect(page.getByRole("heading", { name: "Choose a new password" })).toBeVisible();

  // The backend refuses school APIs, and every school page sends the user back here.
  expect((await page.request.get("/api/teachers")).status()).toBe(403);
  await page.goto(`/years/${seed().academicYears.current.id}/dashboard`);
  await page.waitForURL(/\/change-password/);
  await page.goto("/");
  await page.waitForURL(/\/change-password/);

  // Each locked page records itself as the destination (the last one was "/"), so open the change screen again with the
  // original Teachers destination before completing the change.
  const teachersPath = `/years/${seed().academicYears.current.id}/teachers`;
  await page.goto(`/change-password?next=${encodeURIComponent(teachersPath)}`);
  await expect(page.getByRole("heading", { name: "Choose a new password" })).toBeVisible();
  expect(new URL(page.url()).pathname).toBe("/change-password");
  expect(new URL(page.url()).searchParams.get("next")).toBe(teachersPath);

  // Wrong temporary password: shown on the field, nothing changes.
  await page.getByLabel("Temporary password").fill("Wrong-Pass-1");
  await page.getByLabel("New password", { exact: true }).fill(STRONG);
  await page.getByLabel("Confirm new password").fill(STRONG);
  await page.getByRole("button", { name: "Save new password" }).click();
  await expect(page.getByText("Current password is incorrect")).toBeVisible();

  await page.getByLabel("Temporary password").fill(admin.password);
  await page.getByRole("button", { name: "Save new password" }).click();
  await page.waitForURL(new RegExp(`/years/${seed().academicYears.current.id}/teachers`));
  await expect(page.getByRole("heading", { name: "Teachers" })).toBeVisible();
  expect((await page.request.get("/api/teachers")).status()).toBe(200);
  await context.close();
});
