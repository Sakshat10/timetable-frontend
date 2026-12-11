import { expect, request, test } from "@playwright/test";

/**
 * A school's first administrator registers with the School ID and the one-time registration code, then signs in (backend POST /api/admin/register).
 *
 * In production only the platform owner creates schools and issues codes (owner console). The disposable e2e stack has no owner account, so this
 * test gets a school and its code from the deprecated public POST /api/schools, which the e2e harness enables (it returns the same one-time code,
 * stored only as a hash). The school frontend itself never calls that route.
 *
 * Rate limits: registration is 3 per hour per client and public school creation 3 per 24 hours; every request here comes from the frontend server's
 * address, so this file makes exactly ONE school and THREE registration attempts.
 */
test.use({ storageState: { cookies: [], origins: [] } });

test("an administrator registers with the School ID and the one-time code, is told to sign in, and signs in without a forced password change", async ({ page, baseURL }) => {
  const api = await request.newContext({ baseURL });
  const created = await api.post("/api/schools", { data: { name: "QA Registration School", code: `QAREG-${Date.now()}`, schoolType: "PRIMARY" } });
  expect(created.status()).toBe(201);
  const school = (await created.json()).data as { id: string; setupToken: string };
  const email = `qa-registration-${Date.now()}@example.invalid`;
  const password = "Chosen-Pass-2031";

  await page.goto("/signup");
  await expect(page.getByRole("heading", { name: "Register as your school’s administrator" })).toBeVisible();
  const form = page.locator("form");
  await expect(form.locator("input:not([type=hidden])")).toHaveCount(5); // exactly the five fields below
  for (const label of ["School ID", "Registration code", "Email address", "Password", "Confirm password"]) await expect(form.getByLabel(label, { exact: true })).toBeVisible();
  await expect(page.getByLabel(/school name|your name|short code|school type/i)).toHaveCount(0);

  // Client-side validation: nothing is sent.
  await form.getByLabel("Password", { exact: true }).fill(password);
  await form.getByLabel("Confirm password").fill(`${password}x`);
  await page.getByRole("button", { name: "Create administrator account" }).click();
  await expect(page.getByText("The passwords don’t match")).toBeVisible();
  await expect(page.getByText("Enter your School ID")).toBeVisible();

  // A wrong code (attempt 1): the backend's single answer, nothing created.
  await form.getByLabel("School ID").fill(school.id);
  await form.getByLabel("Registration code").fill(`stk_${"A".repeat(43)}`);
  await form.getByLabel("Email address").fill(email);
  await form.getByLabel("Password", { exact: true }).fill(password);
  await form.getByLabel("Confirm password").fill(password);
  await page.getByRole("button", { name: "Create administrator account" }).click();
  await expect(page.getByText(/isn’t valid, or the code has expired, was revoked or was already used/)).toBeVisible();
  await expect(form.getByLabel("Password", { exact: true })).toHaveValue("");

  // The right code (attempt 2): registered, then the login page with a notice and the School ID filled in.
  await form.getByLabel("Registration code").fill(school.setupToken);
  await form.getByLabel("Password", { exact: true }).fill(password);
  await form.getByLabel("Confirm password").fill(password);
  await page.getByRole("button", { name: "Create administrator account" }).click();
  await page.waitForURL(/\/login\?registered=1$/);
  await expect(page.getByRole("status").filter({ hasText: "Your administrator account is ready" })).toBeVisible();
  await expect(page.getByLabel("School ID")).toHaveValue(school.id);

  // The code is single-use (attempt 3).
  const again = await api.post("/api/admin/register", { data: { schoolId: school.id, registrationCode: school.setupToken, email: `x-${email}`, password } });
  expect(again.status()).toBe(401);

  // Sign in: no forced password change (the administrator chose this password); a new school starts its setup.
  await page.getByLabel("Email").fill(email);
  await page.getByLabel("Password").fill(password);
  await page.getByRole("button", { name: "Sign in" }).click();
  await page.waitForURL(/\/setup\/|\/years\//);
  await expect(page).not.toHaveURL(/change-password/);
  expect((await page.request.get("/api/admin/me")).status()).toBe(200);
  const me = (await (await page.request.get("/api/admin/me")).json()).data as { name: string | null; email: string; mustChangePassword: boolean; schoolId: string };
  expect(me).toMatchObject({ name: null, email, mustChangePassword: false, schoolId: school.id });
  // No name was given: the header shows the email instead of an invented name.
  await expect(page.getByRole("button", { name: new RegExp(`Account menu, ${email.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}`) })).toBeVisible();
  await api.dispose();
});
