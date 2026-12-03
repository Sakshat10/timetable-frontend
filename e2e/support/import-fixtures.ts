import type { Browser } from "@playwright/test";

/**
 * Test files for the teacher import, generated at run time (no binary fixtures in the repository):
 *  - tableImage: a teacher table rendered by the browser and captured as PNG or JPEG (a "photo" of a list);
 *  - scannedPdf: that JPEG wrapped in a PDF page with NO text layer, like a scanner produces.
 */
export async function tableImage(
  browser: Browser,
  header: string[],
  rows: string[][],
  options: { type?: "png" | "jpeg"; fontSize?: number; blur?: number; width?: number } = {},
): Promise<{ buffer: Buffer; width: number; height: number }> {
  const page = await browser.newPage({ viewport: { width: options.width ?? 1200, height: 300 }, deviceScaleFactor: 1 });
  const cell = (tag: string, text: string) => `<${tag}>${text.replace(/&/g, "&amp;").replace(/</g, "&lt;")}</${tag}>`;
  await page.setContent(`<!doctype html><style>
    body{margin:24px;background:#fff;font-family:Arial,Helvetica,sans-serif;${options.blur ? `filter:blur(${options.blur}px);` : ""}}
    table{border-collapse:collapse} th,td{border:1px solid #333;padding:8px 16px;font-size:${options.fontSize ?? 22}px;text-align:left;color:#111}
    th{font-weight:bold}</style>
    <table><tr>${header.map((h) => cell("th", h)).join("")}</tr>${rows.map((r) => `<tr>${r.map((v) => cell("td", v)).join("")}</tr>`).join("")}</table>`);
  const box = (await page.locator("table").boundingBox())!;
  const clip = { x: 0, y: 0, width: Math.ceil(box.x + box.width + 24), height: Math.ceil(box.y + box.height + 24) };
  const buffer = await page.screenshot({ type: options.type ?? "png", quality: options.type === "jpeg" ? 92 : undefined, clip });
  await page.close();
  return { buffer, width: clip.width, height: clip.height };
}

/** A one-page PDF whose only content is the given JPEG image (DCTDecode), sized like a scan at 96 dpi. */
export function scannedPdf(jpeg: Buffer, width: number, height: number): Buffer {
  const w = Math.round(width * 0.75);
  const h = Math.round(height * 0.75);
  const content = Buffer.from(`q ${w} 0 0 ${h} 0 0 cm /Im0 Do Q\n`, "latin1");
  const parts: Buffer[] = [];
  const offsets: number[] = [];
  let length = 0;
  const push = (chunk: Buffer | string) => {
    const b = typeof chunk === "string" ? Buffer.from(chunk, "latin1") : chunk;
    parts.push(b);
    length += b.length;
  };
  const object = (n: number, body: (Buffer | string)[]) => {
    offsets[n] = length;
    push(`${n} 0 obj\n`);
    for (const b of body) push(b);
    push("\nendobj\n");
  };
  push("%PDF-1.4\n%\xe2\xe3\xcf\xd3\n");
  object(1, ["<< /Type /Catalog /Pages 2 0 R >>"]);
  object(2, ["<< /Type /Pages /Kids [3 0 R] /Count 1 >>"]);
  object(3, [`<< /Type /Page /Parent 2 0 R /MediaBox [0 0 ${w} ${h}] /Resources << /XObject << /Im0 4 0 R >> >> /Contents 5 0 R >>`]);
  object(4, [`<< /Type /XObject /Subtype /Image /Width ${width} /Height ${height} /ColorSpace /DeviceRGB /BitsPerComponent 8 /Filter /DCTDecode /Length ${jpeg.length} >>\nstream\n`, jpeg, "\nendstream"]);
  object(5, [`<< /Length ${content.length} >>\nstream\n`, content, "endstream"]);
  const xref = length;
  push(`xref\n0 6\n0000000000 65535 f \n${offsets.slice(1).map((o) => `${String(o).padStart(10, "0")} 00000 n \n`).join("")}`);
  push(`trailer\n<< /Size 6 /Root 1 0 R >>\nstartxref\n${xref}\n%%EOF\n`);
  return Buffer.concat(parts);
}
