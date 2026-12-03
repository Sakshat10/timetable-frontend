import type { Metadata } from "next";
import { TeacherImportPage } from "@/features/teacher-import/import-page";

export const metadata: Metadata = { title: "Import teachers" };

export default function Page() {
  return <TeacherImportPage />;
}
