import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { cleanup, render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { ApiError } from "@/lib/api/errors";
import { feasibilityApi, teacherWorkloadsApi, teachersApi } from "@/lib/api/endpoints";
import { notifySuccess } from "@/lib/notify";
import type { Feasibility, FeasibilityIssue, TeacherWorkload } from "@/lib/api/types";
import { MaxPeriodsEditor, WorkloadMetrics } from "./workload-ui";
import { CapacityDialog } from "@/features/generation/capacity-dialog";
import { capacityProblemFor } from "@/features/generation/capacity";

vi.mock("@/lib/api/endpoints", () => ({
  teachersApi: { setMaxWeeklyPeriods: vi.fn(), workload: vi.fn() },
  teacherWorkloadsApi: { list: vi.fn() },
  feasibilityApi: { get: vi.fn() },
}));
vi.mock("@/lib/notify", () => ({ notifySuccess: vi.fn(), notifyError: vi.fn() }));
vi.mock("@/features/academic-years/year-context", () => ({ useYear: () => ({ year: { id: "y", name: "2027-28" }, basePath: "/years/y", capabilities: { canEditSetup: true } }) }));

beforeAll(() => {
  globalThis.ResizeObserver ??= class {
    observe() {}
    unobserve() {}
    disconnect() {}
  } as unknown as typeof ResizeObserver;
});
afterEach(cleanup);

const workload = (over: Partial<TeacherWorkload> = {}): TeacherWorkload => ({
  teacherId: "t1",
  name: "Anjali Gupta",
  isActive: true,
  maxWeeklyPeriods: 28,
  configuredMaxWeeklyPeriods: 28,
  isDefault: false,
  defaultMaxWeeklyPeriods: 32,
  hardMaxWeeklyPeriods: 32,
  academicYearId: "y",
  weeklySlots: 40,
  assignedPeriods: 14,
  scheduledPeriods: 0,
  availableCapacity: 14,
  ...over,
});

function wrap(ui: React.ReactNode) {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false }, mutations: { retry: false } } });
  render(<QueryClientProvider client={client}>{ui}</QueryClientProvider>);
  return userEvent.setup();
}

beforeEach(() => {
  vi.mocked(teachersApi.setMaxWeeklyPeriods).mockReset();
  vi.mocked(teacherWorkloadsApi.list).mockReset();
  vi.mocked(feasibilityApi.get).mockReset();
  vi.mocked(notifySuccess).mockReset();
});

describe("teacher workload", () => {
  it("shows maximum, assigned and available as three separate values", () => {
    wrap(<WorkloadMetrics workload={workload()} yearName="2027-28" />);
    const metrics = screen.getByLabelText("Weekly workload of Anjali Gupta");
    expect(metrics).toHaveTextContent(/Maximum weekly periods\s*28\s*Set for this teacher/);
    expect(metrics).toHaveTextContent(/Assigned periods\s*14/);
    expect(metrics).toHaveTextContent(/Available capacity\s*14/);
  });

  it("saves a new maximum and reports success", async () => {
    vi.mocked(teachersApi.setMaxWeeklyPeriods).mockResolvedValue(workload({ maxWeeklyPeriods: 30, configuredMaxWeeklyPeriods: 30, availableCapacity: 16 }));
    const user = wrap(<MaxPeriodsEditor workload={workload()} yearId="y" />);
    const input = screen.getByLabelText("Maximum weekly periods");
    await user.clear(input);
    await user.type(input, "30");
    await user.click(screen.getByRole("button", { name: "Save maximum" }));
    await waitFor(() => expect(teachersApi.setMaxWeeklyPeriods).toHaveBeenCalledWith("t1", { maxWeeklyPeriods: 30 }, "y"));
    expect(notifySuccess).toHaveBeenCalledWith("Anjali Gupta: maximum saved", "30 periods a week.");
  });

  it("a refused update shows the server's reason and no success", async () => {
    vi.mocked(teachersApi.setMaxWeeklyPeriods).mockRejectedValue(
      new ApiError({ status: 409, code: null, message: "Cannot set the maximum to 16: this teacher already carries 17 periods per week.", fieldErrors: {}, details: {}, retryAfterMs: null, uncertain: false }),
    );
    const user = wrap(<MaxPeriodsEditor workload={workload({ assignedPeriods: 0 })} yearId="y" />);
    const input = screen.getByLabelText("Maximum weekly periods");
    await user.clear(input);
    await user.type(input, "16");
    await user.click(screen.getByRole("button", { name: "Save maximum" }));
    expect(await screen.findByRole("alert")).toHaveTextContent("Cannot set the maximum to 16: this teacher already carries 17 periods per week.");
    expect(notifySuccess).not.toHaveBeenCalled();
  });

  it("validates before sending (below assigned, above the ceiling)", async () => {
    const user = wrap(<MaxPeriodsEditor workload={workload()} yearId="y" />);
    const input = screen.getByLabelText("Maximum weekly periods");
    await user.clear(input);
    await user.type(input, "10");
    await user.click(screen.getByRole("button", { name: "Save maximum" }));
    expect(screen.getByRole("alert")).toHaveTextContent("already has 14 assigned periods");
    await user.clear(input);
    await user.type(input, "40");
    await user.click(screen.getByRole("button", { name: "Save maximum" }));
    expect(screen.getByRole("alert")).toHaveTextContent("from 1 to 32");
    expect(teachersApi.setMaxWeeklyPeriods).not.toHaveBeenCalled();
  });
});

const bio = (gradeId: string, subjectRemaining: number, shortfall: number) =>
  ({
    code: "ELIGIBLE_TEACHER_CAPACITY_INSUFFICIENT",
    severity: "ERROR",
    message: "…",
    hint: "",
    entity: { type: "SUBJECT_GROUP", id: `${gradeId}|bio`, label: `Grade ${gradeId.slice(1)} · Biology` },
    details: {
      kind: "GROUP",
      unassignedPeriods: 14,
      remainingCapacity: subjectRemaining,
      shortfall: 0,
      subjectGroups: 4,
      subjectUnassignedPeriods: 56,
      subjectRemainingCapacity: subjectRemaining,
      subjectShortfall: shortfall,
      eligibleTeachers: [
        { teacherId: "t1", name: "Anjali Gupta", currentLoad: 14, remainingCapacity: 14 },
        { teacherId: "t2", name: "Ravi Kumar", currentLoad: 14, remainingCapacity: 18 },
      ],
    },
  }) as unknown as FeasibilityIssue;
const report = (errors: FeasibilityIssue[], available: number) =>
  ({
    errors,
    breakdown: { sections: [], teachers: [], subjectGroups: [], subjectCapacity: [{ subjectId: "bio", subjectName: "Biology", groupCount: 4, sectionCount: 8, unassignedPeriods: 56, eligibleTeacherCount: 2, eligibleRemainingCapacity: available, shortfall: Math.max(0, 56 - available) }] },
  }) as unknown as Feasibility;

describe("manage teacher workload from the capacity issue", () => {
  const before = report(["g9", "g10", "g11", "g12"].map((g) => bio(g, 32, 24)), 32);
  const list = (t1Max: number, t2Max: number) => ({
    academicYearId: "y",
    weeklySlots: 40,
    defaultMaxWeeklyPeriods: 32,
    hardMaxWeeklyPeriods: 32,
    totals: { teachers: 2, maxWeeklyPeriods: t1Max + t2Max, assignedPeriods: 28, scheduledPeriods: 0, availableCapacity: t1Max + t2Max - 28 },
    teachers: [workload({ maxWeeklyPeriods: t1Max, configuredMaxWeeklyPeriods: t1Max, availableCapacity: t1Max - 14 }), workload({ teacherId: "t2", name: "Ravi Kumar", maxWeeklyPeriods: t2Max, configuredMaxWeeklyPeriods: t2Max, availableCapacity: t2Max - 14 })],
  });

  it("Biology 9–12: shared figures, each eligible teacher once; raising maxima re-runs the check and the issue is resolved", async () => {
    vi.mocked(feasibilityApi.get).mockResolvedValueOnce(before).mockResolvedValue(report([], 60));
    vi.mocked(teacherWorkloadsApi.list).mockResolvedValueOnce(list(28, 32)).mockResolvedValue(list(32, 32));
    vi.mocked(teachersApi.setMaxWeeklyPeriods).mockResolvedValue(workload({ maxWeeklyPeriods: 32 }));
    const problem = capacityProblemFor(before.errors[0]!, before)!;
    const user = wrap(<CapacityDialog problem={problem} open onOpenChange={() => undefined} />);
    const dialog = await screen.findByRole("dialog");
    expect(within(dialog).getByRole("heading", { name: "Insufficient Biology teacher capacity" })).toBeVisible();
    expect(within(dialog).getByLabelText("Teacher capacity, periods per week")).toHaveTextContent("Required56 periods/weekAvailable32 periods/weekShortfall24 periods/week");
    expect(within(dialog).getByText(/counted once/)).toBeVisible();
    const rows = within(dialog).getByRole("table", { name: "Eligible teachers" }).querySelectorAll("tbody tr");
    expect(rows).toHaveLength(2); // not one row per grade
    const anjali = await within(dialog).findByLabelText("Maximum weekly periods for Anjali Gupta");
    await user.clear(anjali);
    await user.type(anjali, "32");
    await user.click(within(dialog).getByRole("button", { name: "Save 1 change" }));
    await waitFor(() => expect(teachersApi.setMaxWeeklyPeriods).toHaveBeenCalledWith("t1", { maxWeeklyPeriods: 32 }, "y"));
    expect(await within(dialog).findByText("Enough capacity now: this issue is resolved.")).toBeVisible();
    expect(within(dialog).getByTestId("combined-capacity")).toHaveTextContent("Biology: 56 periods a week needed, 60 available (2 eligible teachers, each counted once).");
    expect(feasibilityApi.get).toHaveBeenCalledTimes(2); // re-run ONCE after saving (not once per teacher)
  });

  it("a refused change stays on its row; the shortfall is unchanged", async () => {
    vi.mocked(feasibilityApi.get).mockResolvedValue(before);
    vi.mocked(teacherWorkloadsApi.list).mockResolvedValue(list(28, 32));
    vi.mocked(teachersApi.setMaxWeeklyPeriods).mockRejectedValue(
      new ApiError({ status: 400, code: null, message: "Validation failed", fieldErrors: { maxWeeklyPeriods: ["maxWeeklyPeriods must be a whole number between 1 and 32, or null to use the system default"] }, details: {}, retryAfterMs: null, uncertain: false }),
    );
    const user = wrap(<CapacityDialog problem={capacityProblemFor(before.errors[0]!, before)} open onOpenChange={() => undefined} />);
    const dialog = await screen.findByRole("dialog");
    const anjali = await within(dialog).findByLabelText("Maximum weekly periods for Anjali Gupta");
    await user.clear(anjali);
    await user.type(anjali, "30");
    await user.click(within(dialog).getByRole("button", { name: "Save 1 change" }));
    expect(await within(dialog).findByText(/must be a whole number between 1 and 32/)).toBeVisible();
    expect(notifySuccess).not.toHaveBeenCalled();
    expect(within(dialog).getByLabelText("Teacher capacity, periods per week")).toHaveTextContent("Shortfall24");
  });

  it("no eligible teacher is not offered as a workload problem", () => {
    const none = { code: "NO_ELIGIBLE_TEACHER", severity: "ERROR", message: "", hint: "", entity: { type: "SUBJECT_GROUP", id: "g9|chem", label: "Grade 9 · Chemistry" }, details: {} } as unknown as FeasibilityIssue;
    expect(capacityProblemFor(none, report([none], 0))).toBeNull();
  });
});
