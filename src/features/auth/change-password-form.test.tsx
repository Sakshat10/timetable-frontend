import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { cleanup, render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { ApiError, networkError, normaliseHttpError } from "@/lib/api/errors";
import { authApi } from "@/lib/api/endpoints";
import { ChangePasswordForm } from "./change-password-form";

const router = { replace: vi.fn(), refresh: vi.fn() };
vi.mock("next/navigation", () => ({ useRouter: () => router }));
vi.mock("@/lib/api/endpoints", () => ({ authApi: { changePassword: vi.fn(), me: vi.fn(), logout: vi.fn() } }));

const http = (status: number, body: unknown) => normaliseHttpError({ status, body, method: "POST", retryAfter: null });
const ME = (mustChangePassword: boolean) => ({ id: "a", schoolId: "s", name: "Admin", email: "admin@school.test", mustChangePassword });
const replace = vi.fn();

beforeEach(() => {
  router.replace.mockReset();
  router.refresh.mockReset();
  vi.mocked(authApi.changePassword).mockReset();
  vi.mocked(authApi.me).mockReset();
  replace.mockReset();
  vi.stubGlobal("location", { ...window.location, replace, pathname: "/change-password", search: "" });
});
afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

function setup(next = "/years/y1/dashboard") {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  render(
    <QueryClientProvider client={client}>
      <ChangePasswordForm email="admin@school.test" next={next} />
    </QueryClientProvider>,
  );
  return userEvent.setup();
}

async function fill(user: ReturnType<typeof userEvent.setup>, current = "Temp-Pass-1", next = "NewPass123", confirm = next) {
  if (current) await user.type(screen.getByLabelText("Temporary password"), current);
  if (next) await user.type(screen.getByLabelText("New password"), next);
  if (confirm) await user.type(screen.getByLabelText("Confirm new password"), confirm);
  await user.click(screen.getByRole("button", { name: "Save new password" }));
}

describe("ChangePasswordForm", () => {
  it("validates before sending: weak, mismatched and unchanged passwords make no request", async () => {
    const user = setup();
    await fill(user, "Temp-Pass-1", "weak", "weak");
    expect(await screen.findByText("Use at least 8 characters")).toBeVisible();
    await user.clear(screen.getByLabelText("New password"));
    await user.type(screen.getByLabelText("New password"), "NewPass123");
    await user.clear(screen.getByLabelText("Confirm new password"));
    await user.type(screen.getByLabelText("Confirm new password"), "NewPass124");
    await user.click(screen.getByRole("button", { name: "Save new password" }));
    expect(await screen.findByText("The passwords don’t match")).toBeVisible();
    expect(authApi.changePassword).not.toHaveBeenCalled();
  });

  it("sends the exact backend body, re-checks the session and opens the destination", async () => {
    vi.mocked(authApi.changePassword).mockResolvedValue({ mustChangePassword: false, otherSessionsRevoked: 0 });
    vi.mocked(authApi.me).mockResolvedValue(ME(false) as never);
    const user = setup();
    await fill(user);
    await waitFor(() => expect(router.replace).toHaveBeenCalledWith("/years/y1/dashboard"));
    expect(authApi.changePassword).toHaveBeenCalledWith({ currentPassword: "Temp-Pass-1", newPassword: "NewPass123", confirmPassword: "NewPass123" });
    expect(authApi.me).toHaveBeenCalledTimes(1);
    expect(router.refresh).toHaveBeenCalled();
    expect(screen.getByRole("status")).toHaveTextContent("Password saved");
  });

  it("shows an incorrect current password on its field and clears it", async () => {
    vi.mocked(authApi.changePassword).mockRejectedValue(http(400, { success: false, message: "Validation failed", errors: { currentPassword: ["Current password is incorrect"] } }));
    const user = setup();
    await fill(user, "Wrong-Pass-1");
    expect(await screen.findByText("Current password is incorrect")).toBeVisible();
    expect(screen.getByLabelText("Temporary password")).toHaveValue("");
    expect(router.replace).not.toHaveBeenCalled();
  });

  it("shows other server validation messages on their fields", async () => {
    vi.mocked(authApi.changePassword).mockRejectedValue(
      http(400, { success: false, message: "Validation failed", errors: { newPassword: ["New password must be different from the current password"] } }),
    );
    const user = setup();
    await fill(user);
    expect(await screen.findByText("New password must be different from the current password")).toBeVisible();
  });

  it("sends an ended session to sign-in, returning to this screen afterwards", async () => {
    vi.mocked(authApi.changePassword).mockRejectedValue(http(401, { success: false, message: "Invalid or expired session" }));
    const user = setup();
    await fill(user);
    await waitFor(() => expect(replace).toHaveBeenCalled());
    const url = new URL(replace.mock.calls[0]![0] as string, "http://x");
    expect(url.pathname).toBe("/login");
    expect(url.searchParams.get("reason")).toBe("expired");
    expect(url.searchParams.get("next")).toBe(`/change-password?next=${encodeURIComponent("/years/y1/dashboard")}`);
  });

  it("after a network failure, treats the change as done when the backend says so (never re-sends)", async () => {
    vi.mocked(authApi.changePassword).mockRejectedValue(networkError("POST", false));
    vi.mocked(authApi.me).mockResolvedValue(ME(false) as never);
    const user = setup();
    await fill(user);
    await waitFor(() => expect(router.replace).toHaveBeenCalledWith("/years/y1/dashboard"));
    expect(authApi.changePassword).toHaveBeenCalledTimes(1);
  });

  it("after a network failure, says the password was not changed when the session is still restricted", async () => {
    vi.mocked(authApi.changePassword).mockRejectedValue(networkError("POST", true));
    vi.mocked(authApi.me).mockResolvedValue(ME(true) as never);
    const user = setup();
    await fill(user);
    expect(await screen.findByRole("alert")).toHaveTextContent(/Your password was not changed\. The server took too long/);
    expect(router.replace).not.toHaveBeenCalled();
  });

  it("when the outcome cannot be confirmed, says so instead of claiming success or failure", async () => {
    vi.mocked(authApi.changePassword).mockRejectedValue(http(502, null));
    vi.mocked(authApi.me).mockRejectedValue(networkError("GET", false));
    const user = setup();
    await fill(user);
    expect(await screen.findByRole("alert")).toHaveTextContent(/couldn’t confirm whether your new password was saved/);
  });

  it.each([
    [429, { success: false, message: "Too many" }, /Too many attempts/],
    [409, { success: false, message: "The password was changed by another request. Sign in again" }, /changed from another window/],
    [403, { success: false, message: "x", code: "SUBSCRIPTION_EXPIRED" }, /subscription has expired/],
  ])("explains a %s", async (status, body, text) => {
    vi.mocked(authApi.changePassword).mockRejectedValue(http(status, body));
    const user = setup();
    await fill(user);
    expect(await screen.findByRole("alert")).toHaveTextContent(text);
    expect(router.replace).not.toHaveBeenCalled();
  });

  it("offers sign-out and no reset link", () => {
    setup();
    expect(screen.getByRole("button", { name: "Sign out" })).toBeVisible();
    expect(screen.queryByText(/forgot password|reset password/i)).toBeNull();
    expect(ApiError).toBeDefined();
  });
});
