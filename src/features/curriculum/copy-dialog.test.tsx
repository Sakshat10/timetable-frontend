import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { cleanup, render, screen, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { ApiError } from "@/lib/api/errors";
import { curriculumApi } from "@/lib/api/endpoints";
import { notifyError, notifySuccess } from "@/lib/notify";
import { curriculumOverview, GRADE_6, GRADE_7, GRADE_8, SUBJECTS } from "@/test/curriculum-fixtures";
import { CopyCurriculumDialog, type CopyTarget } from "./copy-dialog";

vi.mock("@/lib/api/endpoints", () => ({ curriculumApi: { copy: vi.fn() } }));
vi.mock("@/lib/notify", () => ({ notifySuccess: vi.fn(), notifyError: vi.fn() }));

beforeAll(() => {
  // Radix primitives measure elements; jsdom has no ResizeObserver.
  globalThis.ResizeObserver ??= class {
    observe() {}
    unobserve() {}
    disconnect() {}
  } as unknown as typeof ResizeObserver;
});

const copy = vi.mocked(curriculumApi.copy);
const created = (codes: (keyof typeof SUBJECTS)[], periods: number[]) => codes.map((c, i) => ({ subject: SUBJECTS[c], periodsPerWeek: periods[i]!, isOptional: c === "art" }));

function setup(target: CopyTarget) {
  const onClose = vi.fn();
  const invalidate = vi.fn().mockResolvedValue(undefined);
  render(<CopyCurriculumDialog target={target} overview={curriculumOverview()} onClose={onClose} invalidate={invalidate} />);
  return { user: userEvent.setup(), onClose, invalidate, dialog: screen.getByRole("dialog") };
}

const intoGrade7: CopyTarget = { gradeId: GRADE_7, streamId: null, label: "Grade 7" };
const intoGrade8: CopyTarget = { gradeId: GRADE_8, streamId: null, label: "Grade 8" };

beforeEach(() => {
  copy.mockReset();
});
afterEach(cleanup);

describe("Copy curriculum dialog", () => {
  it("empty destination: identifies it, lists sources, previews the source curriculum and copies after confirmation", async () => {
    copy.mockResolvedValue({ applied: true, toGradeId: GRADE_7, toStreamId: null, created: created(["art", "english", "maths", "science"], [2, 5, 6, 5]), skipped: [{ subject: SUBJECTS.music, reason: "SECTION_SPECIFIC_NOT_COPIED" }] });
    const { user, dialog, onClose, invalidate } = setup(intoGrade7);

    expect(within(dialog).getByRole("heading", { name: "Copy curriculum into Grade 7" })).toBeVisible();
    expect(within(dialog).getByLabelText("Destination")).toHaveTextContent("Grade 7");
    expect(within(dialog).getByLabelText("Destination")).toHaveTextContent("No curriculum yet");
    expect(within(dialog).queryByText(/already has/)).toBeNull();

    const sources = within(dialog).getByRole("radiogroup", { name: "Copy from" });
    expect(within(sources).getAllByRole("radio")).toHaveLength(2); // Grade 6 and Grade 8, never Grade 7 itself
    expect(within(dialog).getByRole("button", { name: "Review copy" })).toBeDisabled();

    await user.click(within(dialog).getByRole("radio", { name: /Grade 6/ }));
    const preview = within(dialog).getByRole("region", { name: "Curriculum of Grade 6" });
    const maths = within(preview).getByRole("row", { name: /Mathematics/ });
    expect(maths).toHaveTextContent("MATH");
    expect(maths).toHaveTextContent("6");
    expect(maths).toHaveTextContent("Compulsory");
    expect(maths).toHaveTextContent("Will be added");
    expect(within(preview).getByRole("row", { name: /Art/ })).toHaveTextContent("Optional");
    expect(within(preview).getByRole("row", { name: /Music/ })).toHaveTextContent("Not copied: selected sections only");
    expect(preview).toHaveTextContent("4 subject requirements will be copied (18 periods a week), 1 of 5 not.");

    // Nothing is sent before the explicit confirmation step.
    await user.click(within(dialog).getByRole("button", { name: "Review copy" }));
    expect(copy).not.toHaveBeenCalled();
    expect(within(dialog).getByRole("heading", { name: "Copy 4 subjects into Grade 7?" })).toBeVisible();
    expect(within(dialog).getByRole("list", { name: "What the copy does" })).toHaveTextContent("Grade 6 is not changed. Teachers, assignments and sections are not copied.");
    expect(within(dialog).queryByRole("checkbox")).toBeNull();

    await user.click(within(dialog).getByRole("button", { name: "Copy 4 subjects" }));
    expect(copy).toHaveBeenCalledTimes(1);
    expect(copy).toHaveBeenCalledWith({ fromGradeId: GRADE_6, toGradeId: GRADE_7, dryRun: false });
    expect(invalidate).toHaveBeenCalled();
    expect(notifySuccess).toHaveBeenCalledWith("Copied 4 subjects into Grade 7", "From Grade 6.");
    expect(onClose).toHaveBeenCalled();
  });

  it("populated destination: warns that it only adds, shows kept subjects, and requires an explicit acknowledgement", async () => {
    copy.mockResolvedValue({
      applied: true,
      toGradeId: GRADE_8,
      toStreamId: null,
      created: created(["art", "maths", "science"], [2, 6, 5]),
      skipped: [
        { subject: SUBJECTS.english, reason: "ALREADY_REQUIRED" },
        { subject: SUBJECTS.music, reason: "SECTION_SPECIFIC_NOT_COPIED" },
      ],
    });
    const { user, dialog, onClose } = setup(intoGrade8);

    expect(within(dialog).getByLabelText("Destination")).toHaveTextContent("1 subject · 4 periods a week");
    expect(within(dialog).getByRole("status")).toHaveTextContent("Grade 8 already has 1 subject. Copying only adds the subjects it doesn’t have yet");

    await user.click(within(dialog).getByRole("radio", { name: /Grade 6/ }));
    const preview = within(dialog).getByRole("region", { name: "Curriculum of Grade 6" });
    expect(within(preview).getByRole("row", { name: /English/ })).toHaveTextContent("Already there, kept (4 periods)");
    expect(preview).toHaveTextContent("3 subject requirements will be copied (13 periods a week)");

    await user.click(within(dialog).getByRole("button", { name: "Review copy" }));
    expect(within(dialog).getByText(/Grade 8 already has a curriculum \(1 subject\)\./)).toBeVisible();
    const confirm = within(dialog).getByRole("button", { name: "Copy 3 subjects" });
    expect(confirm).toBeDisabled();
    await user.click(confirm);
    expect(copy).not.toHaveBeenCalled();

    await user.click(within(dialog).getByRole("checkbox", { name: /I understand that 3 subjects will be added to the existing curriculum of Grade 8/ }));
    expect(confirm).toBeEnabled();
    await user.click(confirm);
    expect(copy).toHaveBeenCalledWith({ fromGradeId: GRADE_6, toGradeId: GRADE_8, dryRun: false });
    expect(notifySuccess).toHaveBeenCalledWith("Copied 3 subjects into Grade 8", "From Grade 6. 1 subject Grade 8 already had was kept as it was.");
    expect(onClose).toHaveBeenCalled();
  });

  it("failed copy (validation error or conflict): shows the backend's message, saves nothing, refreshes and returns to the preview", async () => {
    copy.mockRejectedValue(
      new ApiError({ status: 400, code: null, message: "Only a DRAFT academic year can be changed", fieldErrors: {}, details: {}, retryAfterMs: null, uncertain: false }),
    );
    const { user, dialog, onClose, invalidate } = setup(intoGrade7);
    await user.click(within(dialog).getByRole("radio", { name: /Grade 6/ }));
    await user.click(within(dialog).getByRole("button", { name: "Review copy" }));
    await user.click(within(dialog).getByRole("button", { name: "Copy 4 subjects" }));

    expect(within(dialog).getByRole("alert")).toHaveTextContent("Only a DRAFT academic year can be changed");
    expect(within(dialog).getByRole("heading", { name: "Copy curriculum into Grade 7" })).toBeVisible(); // back on the preview
    expect(within(dialog).getByRole("radio", { name: /Grade 6/ })).toBeChecked();
    expect(invalidate).toHaveBeenCalled();
    expect(notifySuccess).not.toHaveBeenCalled();
    expect(onClose).not.toHaveBeenCalled();
  });

  it("uncertain outcome (network error): never re-sends, refreshes and reports it", async () => {
    copy.mockRejectedValue(new ApiError({ status: 0, code: null, message: "The connection was lost.", fieldErrors: {}, details: {}, retryAfterMs: null, uncertain: true }));
    const { user, dialog, onClose, invalidate } = setup(intoGrade7);
    await user.click(within(dialog).getByRole("radio", { name: /Grade 6/ }));
    await user.click(within(dialog).getByRole("button", { name: "Review copy" }));
    await user.click(within(dialog).getByRole("button", { name: "Copy 4 subjects" }));

    expect(copy).toHaveBeenCalledTimes(1);
    expect(invalidate).toHaveBeenCalled();
    expect(notifyError).toHaveBeenCalled();
    expect(onClose).toHaveBeenCalled();
  });

  it("nothing to copy: explains why and offers no review", async () => {
    const overview = curriculumOverview();
    const grade8 = overview.grades.find((g) => g.id === GRADE_8)!.curricula[0];
    const grade6 = overview.grades.find((g) => g.id === GRADE_6)!.curricula[0];
    grade8.requirements = grade6.requirements.map((r) => ({ ...r, id: r.id.replace("9000", "9001") }));
    const user = userEvent.setup();
    render(<CopyCurriculumDialog target={intoGrade8} overview={overview} onClose={vi.fn()} invalidate={vi.fn()} />);
    const dialog = screen.getByRole("dialog");
    await user.click(within(dialog).getByRole("radio", { name: /Grade 6/ }));
    expect(within(dialog).getByText(/Nothing to copy/)).toBeVisible();
    expect(within(dialog).getByRole("button", { name: "Review copy" })).toBeDisabled();
  });
});
