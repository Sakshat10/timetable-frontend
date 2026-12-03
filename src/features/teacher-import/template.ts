/**
 * The downloadable teacher import template: a styled workbook (title, note, blue header row, example teachers) plus an "Instructions"
 * sheet with this school's subjects and grades. Built with write-excel-file (SheetJS community edition cannot write cell styles), loaded
 * only when the button is pressed. `templateSheets` is pure, so the layout is tested by reading it back with the importer itself.
 */
import type { Cell, Sheet } from "write-excel-file/browser";
import type { ImportContext } from "./mapping";

export const TEMPLATE_HEADERS = ["Teacher Name", "Employee Code", "Primary Subject", "Eligible Subjects", "Eligibility Mode", "Eligible Grades / Streams", "Status"] as const;

/** The example teachers. Semicolons separate subjects and grade/stream entries; a grade with streams is named with its stream. */
export const TEMPLATE_EXAMPLES: readonly (readonly [string, string, string, string, string, string, string])[] = [
  ["Aarav Malhotra", "TCH101", "BIOLOGY", "BIOLOGY", "SELECTED_GRADES", "9;10;11 Science;12 Science", "ACTIVE"],
  ["Diya Sharma", "TCH102", "CHEMISTRY", "CHEMISTRY", "SELECTED_GRADES", "9;10;11 Science;12 Science", "ACTIVE"],
  ["Kabir Verma", "TCH103", "MATHS", "MATHS", "SELECTED_GRADES", "6;7;8;9;10;11 Science;12 Science", "ACTIVE"],
  ["Meera Kapoor", "TCH104", "ENGLISH", "ENGLISH", "SELECTED_GRADES", "6;7;8;9;10;11;12", "ACTIVE"],
  ["Rohan Gupta", "TCH105", "ACCOUNT", "ACCOUNT", "SELECTED_GRADES", "11 Commerce;12 Commerce", "ACTIVE"],
  ["Ishita Mehta", "TCH106", "ENGLISH", "ENGLISH", "ALL_GRADES", "", "ACTIVE"],
];

const COLUMNS = TEMPLATE_HEADERS.length;
const NAVY = "#1F2A44";
const BLUE = "#4472C4";
const STRIPE = "#E9EEF7";
const NOTE = "#595959";
const WHITE = "#FFFFFF";

const blankRow = (height = 10): Cell[] => [{ value: "", height }, ...Array<Cell>(COLUMNS - 1).fill(null)];

/** Generic over the file-content type only because the browser and Node builds of write-excel-file differ there (images; none are used). */
export function templateSheets<FileContent = Blob>(ctx: Pick<ImportContext, "subjects" | "grades" | "yearName">): Sheet<FileContent>[] {
  const title: Cell[] = [
    { value: `TEACHER IMPORT EXAMPLE — ${TEMPLATE_EXAMPLES.length} TEACHERS`, columnSpan: COLUMNS, backgroundColor: NAVY, textColor: WHITE, fontWeight: "bold", fontSize: 13, align: "center", alignVertical: "center", height: 26 },
    ...Array<Cell>(COLUMNS - 1).fill(null),
  ];
  const note: Cell[] = [
    {
      value: "Example template: keep the column headers unchanged. Use semicolons to separate subjects and grade/stream entries. Confirm all names against your school's master data.",
      columnSpan: COLUMNS,
      fontStyle: "italic",
      textColor: NOTE,
      alignVertical: "center",
      height: 20,
    },
    ...Array<Cell>(COLUMNS - 1).fill(null),
  ];
  const header: Cell[] = TEMPLATE_HEADERS.map((value, i) => ({
    value,
    backgroundColor: BLUE,
    textColor: WHITE,
    fontWeight: "bold",
    align: "center",
    alignVertical: "center",
    ...(i === 0 ? { height: 30 } : {}),
    bottomBorderStyle: "thin",
    borderColor: "#2F5597",
  }));
  const examples: Cell[][] = TEMPLATE_EXAMPLES.map((row, r) =>
    row.map((value) => ({ value, type: String, ...(r % 2 === 0 ? { backgroundColor: STRIPE } : {}) })),
  );

  const label = (value: string): Cell => ({ value, fontWeight: "bold", backgroundColor: BLUE, textColor: WHITE });
  const instructions: Cell[][] = [
    [label("Column"), label("What to enter")],
    ["Teacher Name", "Required. The teacher’s full name."],
    ["Employee Code", "Optional. Must be unique in the school (it is stored in capitals)."],
    ["Primary Subject", "The main subject: its name or code from the list below."],
    ["Eligible Subjects", "Every subject the teacher can teach, separated by semicolons (the primary subject may be repeated)."],
    ["Eligibility Mode", "ALL_GRADES (every grade and stream) or SELECTED_GRADES (only the grades and streams listed)."],
    [
      "Eligible Grades / Streams",
      "With SELECTED_GRADES: grades separated by semicolons, e.g. 6;7;8. For a grade with streams, name the stream (11 Science) or write 11 all streams for the entire grade; a streamed grade without either is not accepted.",
    ],
    ["Status", "ACTIVE or INACTIVE. Empty means ACTIVE."],
    [],
    [{ value: "Remove the example teachers before importing your own list. Email addresses are not stored, and importing never creates class assignments.", fontStyle: "italic", columnSpan: 2 }, null],
    [],
    [label("Subjects of this school"), label("Code")],
    ...ctx.subjects.map((s): Cell[] => [s.name, s.code]),
    [],
    [label(`Grades of ${ctx.yearName}`), label("Streams")],
    ...[...ctx.grades].sort((a, b) => a.displayOrder - b.displayOrder).map((g): Cell[] => [g.name, g.streams.map((s) => s.name).join("; ")]),
  ];

  return [
    {
      sheet: "Teachers",
      data: [title, blankRow(), note, blankRow(6), header, ...examples],
      columns: [{ width: 24 }, { width: 16 }, { width: 18 }, { width: 22 }, { width: 20 }, { width: 38 }, { width: 12 }],
      stickyRowsCount: 5,
    },
    { sheet: "Instructions", data: instructions, columns: [{ width: 30 }, { width: 110 }] },
  ];
}

/** Builds the template in the browser and saves it. */
export async function downloadTemplate(ctx: Pick<ImportContext, "subjects" | "grades" | "yearName">): Promise<void> {
  const { default: writeXlsxFile } = await import("write-excel-file/browser");
  await writeXlsxFile(templateSheets(ctx)).toFile("teacher-import-template.xlsx");
}
