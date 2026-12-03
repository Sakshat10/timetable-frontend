import type { ImportContext } from "./mapping";

/** A school like the seeded one: numbered grades, Class 11 and 12 with Commerce and Science streams. */
export const id = (n: number) => `00000000-0000-4000-8000-${String(n).padStart(12, "0")}`;

export const SUBJECTS = {
  maths: { id: id(101), name: "Mathematics", code: "MATH" },
  science: { id: id(102), name: "General Science", code: "GSC" },
  cs: { id: id(103), name: "Computer Science", code: "CS" },
  english: { id: id(104), name: "English", code: "ENG" },
  acc: { id: id(105), name: "Account", code: "ACC" },
  physics: { id: id(106), name: "Physics", code: "PHY" },
};

export const GRADES = {
  g6: { id: id(206), name: "Grade 6", displayOrder: 6, streams: [] },
  g7: { id: id(207), name: "Grade 7", displayOrder: 7, streams: [] },
  g8: { id: id(208), name: "Grade 8", displayOrder: 8, streams: [] },
  g9: { id: id(209), name: "Grade 9", displayOrder: 9, streams: [] },
  g10: { id: id(210), name: "Grade 10", displayOrder: 10, streams: [] },
  g11: { id: id(211), name: "Class 11", displayOrder: 11, streams: [{ id: id(311), name: "Commerce", code: "COM" }, { id: id(312), name: "Science", code: "SCI" }] },
  g12: { id: id(212), name: "Class 12", displayOrder: 12, streams: [{ id: id(321), name: "Commerce", code: "COM" }, { id: id(322), name: "Science", code: "SCI" }] },
};

export function context(overrides: Partial<ImportContext> = {}): ImportContext {
  return {
    yearId: id(900),
    subjects: Object.values(SUBJECTS),
    grades: Object.values(GRADES),
    existing: [{ id: id(901), name: "Existing Teacher", employeeCode: "T001" }],
    yearName: "2027-28",
    yearIsDraft: true,
    ...overrides,
  };
}
