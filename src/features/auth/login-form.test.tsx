import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { cleanup, render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { normaliseHttpError } from "@/lib/api/errors";
import { authApi } from "@/lib/api/endpoints";
import { LoginForm } from "./login-form";

const router = { replace: vi.fn(), refresh: vi.fn() };
let search = new URLSearchParams();
vi.mock("next/navigation", () => ({ useRouter: () => router, useSearchParams: () => search }));
vi.mock("@/lib/api/endpoints", () => ({ authApi: { login: vi.fn() } }));

const SCHOOL = "3f2b6c1e-8a4d-4c2b-9e7f-1a2b3c4d5e6f";
const admin = (mustChangePassword?: boolean) => ({ id: "a", schoolId: SCHOOL, name: "A", email: "a@school.test", createdAt: "", updatedAt: "", mustChangePassword });

beforeEach(() => {
  router.replace.mockReset();
  vi.mocked(authApi.login).mockReset();
  search = new URLSearchParams();
  localStorage.clear(); // the form pre-fills the last School ID
});
afterEach(cleanup);

async function signIn() {
  render(
    <QueryClientProvider client={new QueryClient()}>
      <LoginForm />
    </QueryClientProvider>,
  );
  const user = userEvent.setup();
  await user.type(screen.getByLabelText("School ID"), SCHOOL);
  await user.type(screen.getByLabelText("Email"), "a@school.test");
  await user.type(screen.getByLabelText("Password"), "Temp-Pass-1");
  await user.click(screen.getByRole("button", { name: "Sign in" }));
}

describe("LoginForm", () => {
  it("normal administrators still go to their destination", async () => {
    vi.mocked(authApi.login).mockResolvedValue(admin(false) as never);
    search = new URLSearchParams({ next: "/years/y1/teachers" });
    await signIn();
    await waitFor(() => expect(router.replace).toHaveBeenCalledWith("/years/y1/teachers"));
  });

  it("an older backend without the flag is treated as no change required", async () => {
    vi.mocked(authApi.login).mockResolvedValue(admin(undefined) as never);
    await signIn();
    await waitFor(() => expect(router.replace).toHaveBeenCalledWith("/"));
  });

  it("a temporary password goes to the change screen, keeping the destination", async () => {
    vi.mocked(authApi.login).mockResolvedValue(admin(true) as never);
    search = new URLSearchParams({ next: "/years/y1/teachers" });
    await signIn();
    await waitFor(() => expect(router.replace).toHaveBeenCalledWith(`/change-password?next=${encodeURIComponent("/years/y1/teachers")}`));
  });

  it("after a registration it says the account is ready (nothing else is carried in the URL)", async () => {
    search = new URLSearchParams({ registered: "1" });
    render(
      <QueryClientProvider client={new QueryClient()}>
        <LoginForm />
      </QueryClientProvider>,
    );
    expect(screen.getByRole("status")).toHaveTextContent("Your administrator account is ready. Sign in with your School ID, your email and the password you chose.");
    expect(screen.getByRole("link", { name: "Register as administrator" })).toHaveAttribute("href", "/signup");
  });

  it("a suspended school gets a clear message and no redirect", async () => {
    vi.mocked(authApi.login).mockRejectedValue(
      normaliseHttpError({ status: 403, body: { success: false, message: "x", code: "SCHOOL_SUSPENDED" }, method: "POST", retryAfter: null }),
    );
    await signIn();
    expect(await screen.findByRole("alert")).toHaveTextContent("This school account is suspended");
    expect(router.replace).not.toHaveBeenCalled();
  });
});
