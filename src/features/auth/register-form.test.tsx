import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { cleanup, render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { normaliseHttpError } from "@/lib/api/errors";
import { authApi } from "@/lib/api/endpoints";
import { LAST_SCHOOL_ID_KEY } from "./login-form";
import { RegisterForm } from "./register-form";

const router = { replace: vi.fn(), refresh: vi.fn() };
vi.mock("next/navigation", () => ({ useRouter: () => router, useSearchParams: () => new URLSearchParams() }));
vi.mock("@/lib/api/endpoints", () => ({ authApi: { register: vi.fn() } }));

const SCHOOL = "3f2b6c1e-8a4d-4c2b-9e7f-1a2b3c4d5e6f";
const CODE = `stk_${"Ab1-_".repeat(8)}xyz`; // 43 characters after the prefix, like the backend's
const PASSWORD = "Chosen-Pass-1";
const failure = (status: number, body: Record<string, unknown>, method = "POST") => normaliseHttpError({ status, body: { success: false, ...body }, method, retryAfter: null });

beforeEach(() => {
  router.replace.mockReset();
  vi.mocked(authApi.register).mockReset();
  localStorage.clear();
});
afterEach(cleanup);

async function fill(over: Partial<Record<"schoolId" | "code" | "email" | "password" | "confirm", string>> = {}) {
  render(<RegisterForm />);
  const user = userEvent.setup();
  const values = { schoolId: SCHOOL, code: CODE, email: "Head@School.test", password: PASSWORD, confirm: PASSWORD, ...over };
  if (values.schoolId) await user.type(screen.getByLabelText("School ID"), values.schoolId);
  if (values.code) await user.type(screen.getByLabelText("Registration code"), values.code);
  if (values.email) await user.type(screen.getByLabelText("Email address"), values.email);
  if (values.password) await user.type(screen.getByLabelText("Password"), values.password);
  if (values.confirm) await user.type(screen.getByLabelText("Confirm password"), values.confirm);
  await user.click(screen.getByRole("button", { name: "Create administrator account" }));
  return user;
}

describe("RegisterForm", () => {
  it("has exactly five fields: School ID, registration code, email, password, confirmation (no school name, no administrator name)", () => {
    render(<RegisterForm />);
    const form = screen.getByRole("button", { name: "Create administrator account" }).closest("form")!;
    const labels = Array.from(form.querySelectorAll("input")).map((input) => input.labels?.[0]?.textContent);
    expect(labels).toEqual(["School ID", "Registration code", "Email address", "Password", "Confirm password"]);
    expect(screen.queryByLabelText(/school name|your name|short code|school type/i)).toBeNull();
  });

  it("registers with exactly the backend's fields, remembers the School ID and goes to the login page", async () => {
    vi.mocked(authApi.register).mockResolvedValue({ id: "a1", schoolId: SCHOOL, name: null, email: "head@school.test", mustChangePassword: false } as never);
    await fill({ code: `  ${CODE}  ` });
    await waitFor(() => expect(router.replace).toHaveBeenCalledWith("/login?registered=1"));
    expect(authApi.register).toHaveBeenCalledWith({ schoolId: SCHOOL, registrationCode: CODE, email: "head@school.test", password: PASSWORD });
    expect(localStorage.getItem(LAST_SCHOOL_ID_KEY)).toBe(SCHOOL);
    expect(screen.getByRole("status")).toHaveTextContent("Your administrator account is ready");
    expect(screen.getByLabelText("Registration code")).toHaveValue("");
    expect(screen.getByLabelText("Password")).toHaveValue("");
  });

  it("checks the fields before sending anything: School ID format, code format, email, password rules and the confirmation", async () => {
    await fill({ schoolId: "not-a-school", code: "ABC", email: "nope", password: "short", confirm: "other" });
    expect(await screen.findByText(/A School ID looks like/)).toBeInTheDocument();
    expect(screen.getByText(/exactly as you received it \(it starts with stk_\)/)).toBeInTheDocument();
    expect(screen.getByText("Enter a valid email address")).toBeInTheDocument();
    expect(screen.getByText("Use at least 8 characters")).toBeInTheDocument();
    expect(authApi.register).not.toHaveBeenCalled();
  });

  it("refuses mismatched passwords without sending", async () => {
    await fill({ confirm: "Different-Pass-2" });
    expect(await screen.findByText("The passwords don’t match")).toBeInTheDocument();
    expect(authApi.register).not.toHaveBeenCalled();
  });

  it("an invalid, expired, revoked or used code (one backend answer) says so without revealing which, and clears the passwords", async () => {
    vi.mocked(authApi.register).mockRejectedValue(failure(401, { message: "Invalid or expired registration code" }));
    await fill();
    const alert = await screen.findByRole("alert");
    expect(alert).toHaveTextContent("isn’t valid, or the code has expired, was revoked or was already used");
    expect(screen.getByLabelText("Password")).toHaveValue("");
    expect(screen.getByLabelText("Confirm password")).toHaveValue("");
    expect(screen.getByLabelText("Registration code")).toHaveValue(CODE);
    expect(router.replace).not.toHaveBeenCalled();
  });

  it("a suspended school or a subscription that does not permit access is explained (the code stays usable)", async () => {
    vi.mocked(authApi.register).mockRejectedValue(failure(403, { message: "x", code: "SCHOOL_SUSPENDED" }));
    await fill();
    expect(await screen.findByRole("alert")).toHaveTextContent("This school account is suspended");
    cleanup();
    vi.mocked(authApi.register).mockRejectedValue(failure(403, { message: "x", code: "SUBSCRIPTION_EXPIRED" }));
    await fill();
    expect(await screen.findByRole("alert")).toHaveTextContent("subscription has expired");
  });

  it("a school that already has an administrator, and the rate limit, are explained", async () => {
    vi.mocked(authApi.register).mockRejectedValue(failure(409, { message: "x", code: "SCHOOL_HAS_ADMIN" }));
    await fill();
    expect(await screen.findByRole("alert")).toHaveTextContent("already has an administrator");
    cleanup();
    vi.mocked(authApi.register).mockRejectedValue(failure(429, { message: "Too many requests" }));
    await fill();
    expect(await screen.findByRole("alert")).toHaveTextContent("Too many registration attempts");
  });

  it("backend field errors land on their inputs (the deprecated setupToken name maps to the code field)", async () => {
    vi.mocked(authApi.register).mockRejectedValue(failure(400, { message: "Validation failed", errors: { email: ["Invalid email format"], setupToken: ["Invalid registration code format"] } }));
    await fill();
    expect(await screen.findByText("Invalid email format")).toBeInTheDocument();
    expect(screen.getByText("Invalid registration code format")).toBeInTheDocument();
  });

  it("a lost reply is not reported as a failure: the account may exist, so it says to try signing in first", async () => {
    vi.mocked(authApi.register).mockRejectedValue(failure(502, { message: "Bad gateway" }));
    await fill();
    expect(await screen.findByRole("alert")).toHaveTextContent("couldn’t confirm whether your account was created");
    expect(authApi.register).toHaveBeenCalledTimes(1);
  });

  it("links to sign in for administrators who already registered", () => {
    render(<RegisterForm />);
    expect(within(screen.getByText(/Already registered\?/)).getByRole("link", { name: "Sign in" })).toHaveAttribute("href", "/login");
  });
});
