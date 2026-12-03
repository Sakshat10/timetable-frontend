import type { CurriculumGroup, CurriculumOverview, CurriculumRequirement } from "@/lib/api/schemas";

/** Test data for the curriculum copy rules and dialog: Grade 6 has a curriculum, Grade 7 is empty, Grade 8 already has English. */
export const GRADE_6 = "00000000-0000-4000-8000-000000000006";
export const GRADE_7 = "00000000-0000-4000-8000-000000000007";
export const GRADE_8 = "00000000-0000-4000-8000-000000000008";

let n = 0;
export function requirement(subject: { id: string; name: string; code: string }, periodsPerWeek: number, extra: Partial<CurriculumRequirement> = {}): CurriculumRequirement {
  n += 1;
  return {
    id: `00000000-0000-4000-9000-${String(n).padStart(12, "0")}`,
    subject,
    periodsPerWeek,
    isOptional: false,
    sectionScope: "ALL_SECTIONS",
    sectionIds: [],
    appliesToSections: 2,
    classification: "COMMON",
    ...extra,
  };
}

export const SUBJECTS = {
  maths: { id: "00000000-0000-4000-a000-000000000001", name: "Mathematics", code: "MATH" },
  english: { id: "00000000-0000-4000-a000-000000000002", name: "English", code: "ENG" },
  science: { id: "00000000-0000-4000-a000-000000000003", name: "Science", code: "SCI" },
  art: { id: "00000000-0000-4000-a000-000000000004", name: "Art", code: "ART" },
  music: { id: "00000000-0000-4000-a000-000000000005", name: "Music", code: "MUS" },
};

function group(label: string, requirements: CurriculumRequirement[]): CurriculumGroup {
  return {
    streamId: null,
    stream: null,
    label,
    sectionCount: 2,
    sections: [],
    requirements,
    totalPeriods: requirements.reduce((sum, r) => sum + r.periodsPerWeek, 0),
  };
}

export function curriculumOverview(): CurriculumOverview {
  const grade = (id: string, name: string, order: number, requirements: CurriculumRequirement[]) => ({
    id,
    name,
    displayOrder: order,
    streamed: false,
    streams: [],
    sectionCount: 2,
    curricula: [group(name, requirements)],
  });
  return {
    academicYear: { id: "00000000-0000-4000-8000-0000000000aa", name: "2027-28", status: "DRAFT" },
    weeklySlots: 40,
    grades: [
      grade(GRADE_7, "Grade 7", 7, []),
      grade(GRADE_6, "Grade 6", 6, [
        requirement(SUBJECTS.maths, 6),
        requirement(SUBJECTS.english, 5),
        requirement(SUBJECTS.science, 5),
        requirement(SUBJECTS.art, 2, { isOptional: true }),
        requirement(SUBJECTS.music, 1, { sectionScope: "SELECTED_SECTIONS", sectionIds: ["00000000-0000-4000-b000-000000000001"], appliesToSections: 1, classification: "SECTION_SPECIFIC" }),
      ]),
      grade(GRADE_8, "Grade 8", 8, [requirement(SUBJECTS.english, 4)]),
    ],
    subjects: [],
    issues: [],
  };
}
