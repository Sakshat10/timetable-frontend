import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { cleanup, render, screen, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { ApiError } from "@/lib/api/errors";
import { teacherSubjectsApi } from "@/lib/api/endpoints";
import { notifySuccess } from "@/lib/notify";
import type { LinkEligibilityResponse } from "@/lib/api/types";
import { TeacherEligibilityEditor } from "./eligibility-editor";
import type { EligibilityGrade } from "./eligibility";

vi.mock("@/lib/api/endpoints", () => ({ teacherSubjectsApi: { addGrade: vi.fn(), removeGrade: vi.fn(), replaceStreams: vi.fn() } }));
vi.mock("@/lib/notify", () => ({ notifySuccess: vi.fn(), notifyError: vi.fn() }));

beforeAll(() => {
  globalThis.ResizeObserver ??= class {
    observe() {}
    unobserve() {}
    disconnect() {}
  } as unknown as typeof ResizeObserver;
});
afterEach(cleanup);

const YEAR = { id: "y", name: "2027-28" };
const G6: EligibilityGrade = { id: "g6", name: "Grade 6", displayOrder: 6, streams: [] };
const G11: EligibilityGrade = { id: "g11", name: "Grade 11", displayOrder: 11, streams: [{ id: "c11", name: "Commerce", code: "COM" }, { id: "s11", name: "Science", code: "SCI" }] };
const link = { id: "link", gradeScope: "SELECTED_GRADES" as const, subject: { id: "acc", name: "Accountancy", code: "ACC" } };
const eligibility = (streams: string[] = [], whole: string[] = []): LinkEligibilityResponse => ({
  teacherSubjectId: "link",
  gradeScope: "SELECTED_GRADES",
  wholeGrades: whole.map((gradeId) => ({ eligibilityId: `w${gradeId}`, gradeId, gradeName: gradeId, displayOrder: 1, academicYearId: YEAR.id })),
  streams: streams.map((streamId) => ({ eligibilityId: `s${streamId}`, streamId, streamName: streamId, streamCode: streamId, gradeId: "g11", gradeName: "Grade 11", displayOrder: 11, academicYearId: YEAR.id })),
});

function setup(current: LinkEligibilityResponse, scope: "SELECTED_GRADES" | "ALL_GRADES" = "SELECTED_GRADES") {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false }, mutations: { retry: false } } });
  render(
    <QueryClientProvider client={client}>
      <TeacherEligibilityEditor teacherId="t" link={{ ...link, gradeScope: scope }} eligibility={current} grades={[G6, G11]} year={YEAR} canEdit />
    </QueryClientProvider>,
  );
  return userEvent.setup();
}

const box = (name: RegExp) => screen.getByRole("checkbox", { name });

beforeEach(() => {
  vi.mocked(teacherSubjectsApi.addGrade).mockReset().mockResolvedValue({} as never);
  vi.mocked(teacherSubjectsApi.removeGrade).mockReset().mockResolvedValue({} as never);
  vi.mocked(teacherSubjectsApi.replaceStreams).mockReset().mockResolvedValue([] as never);
  vi.mocked(notifySuccess).mockReset();
});

describe("TeacherEligibilityEditor", () => {
  it("shows unstreamed grades as one checkbox and streamed grades with stream checkboxes; saves Commerce only with a PUT of ids", async () => {
    const user = setup(eligibility());
    expect(box(/Grade 6, entire grade$/)).not.toBeChecked();
    expect(box(/Grade 11, entire grade \(all streams\)/)).not.toBeChecked();
    await user.click(box(/Grade 11 Commerce$/));
    expect(box(/Grade 11 Commerce$/)).toBeChecked();
    expect(box(/Grade 11 Science$/)).not.toBeChecked();
    expect(box(/Grade 11, entire grade/)).not.toBeChecked(); // never shown as the whole grade
    expect(screen.getByText("1 of 2 streams")).toBeVisible();
    await user.click(screen.getByRole("button", { name: "Save eligibility" }));
    expect(teacherSubjectsApi.replaceStreams).toHaveBeenCalledWith("link", { academicYearId: "y", streamIds: ["c11"] });
    expect(teacherSubjectsApi.addGrade).not.toHaveBeenCalled();
    expect(notifySuccess).toHaveBeenCalledWith("Accountancy: eligibility saved", "For 2027-28.");
  });

  it("choosing the entire grade over a stream choice asks first; cancel keeps the streams (9, 10)", async () => {
    const user = setup(eligibility(["c11"]));
    expect(box(/Grade 11 Commerce$/)).toBeChecked();
    await user.click(box(/Grade 11, entire grade/));
    const dialog = screen.getByRole("alertdialog");
    expect(dialog).toHaveTextContent("Your stream choice (Commerce) is replaced by the entire grade.");
    await user.click(within(dialog).getByRole("button", { name: "Cancel" }));
    expect(box(/Grade 11 Commerce$/)).toBeChecked();
    expect(box(/Grade 11, entire grade/)).not.toBeChecked();
    expect(screen.getByRole("button", { name: "Save eligibility" })).toBeDisabled(); // nothing changed

    await user.click(box(/Grade 11, entire grade/));
    await user.click(within(screen.getByRole("alertdialog")).getByRole("button", { name: "Use entire grade" }));
    expect(box(/Grade 11, entire grade/)).toBeChecked();
    expect(box(/Grade 11 Science \(included in the entire grade\)/)).toBeDisabled();
    await user.click(screen.getByRole("button", { name: "Save eligibility" }));
    expect(teacherSubjectsApi.addGrade).toHaveBeenCalledWith("link", "g11");
    expect(teacherSubjectsApi.replaceStreams).not.toHaveBeenCalled(); // the backend removes the grade's stream rows itself
  });

  it("a failed save never reports success; it says what was saved and keeps the choice (11)", async () => {
    vi.mocked(teacherSubjectsApi.replaceStreams).mockRejectedValue(
      new ApiError({ status: 409, code: null, message: "Cannot remove this stream eligibility because teacher assignments depend on it.", fieldErrors: {}, details: {}, retryAfterMs: null, uncertain: false }),
    );
    const user = setup(eligibility(["c11"]));
    await user.click(box(/Grade 6, entire grade$/));
    await user.click(box(/Grade 11 Commerce$/));
    await user.click(screen.getByRole("button", { name: "Save eligibility" }));
    const alert = await screen.findByRole("alert");
    expect(alert).toHaveTextContent("Saving the stream choices failed: Cannot remove this stream eligibility because teacher assignments depend on it.");
    expect(alert).toHaveTextContent("Saved before the error: all of Grade 6 added.");
    expect(notifySuccess).not.toHaveBeenCalled();
    expect(box(/Grade 11 Commerce$/)).not.toBeChecked(); // the unsaved choice is kept for a retry
  });

  it("All grades: explained, no checkboxes, no stream records (7)", () => {
    setup(eligibility(), "ALL_GRADES");
    expect(screen.getByText(/every current and future grade, every stream/)).toBeVisible();
    expect(screen.queryAllByRole("checkbox")).toHaveLength(0);
  });
});
