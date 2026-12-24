/**
 * A small text-only PDF writer for approved memos (PoC). It wraps lines, starts new pages and uses
 * the standard Helvetica font, so no font files or extra packages are needed. Characters outside
 * Latin-1 (such as ₹) are written as "Rs." so the PDF stays valid.
 */

function clean(s: string) {
  return s.replace(/₹/g, "Rs. ").replace(/[–—]/g, "-").replace(/[‘’]/g, "'").replace(/[“”]/g, '"').replace(/[^\x20-\x7e\xa0-\xff]/g, "?");
}
const esc = (s: string) => s.replace(/\\/g, "\\\\").replace(/\(/g, "\\(").replace(/\)/g, "\\)");

function wrap(text: string, width: number) {
  const out: string[] = [];
  for (const para of text.split("\n")) {
    let line = "";
    for (const word of para.split(/\s+/).filter(Boolean)) {
      if ((line + " " + word).trim().length > width) {
        out.push(line);
        line = word;
      } else line = (line + " " + word).trim();
    }
    out.push(line);
  }
  return out;
}

export type PdfBlock = { text: string; size?: number; bold?: boolean; gapBefore?: number };

/** footer, when given, is printed on every page (used to watermark deal room copies). */
export function simplePdf(blocks: PdfBlock[], opts: { footer?: string } = {}): Uint8Array {
  const pages: string[][] = [[]];
  let y = 800;
  for (const b of blocks) {
    const size = b.size ?? 10;
    const lead = size * 1.35;
    y -= b.gapBefore ?? 0;
    for (const l of wrap(clean(b.text), Math.floor(480 / (size * 0.5)))) {
      if (y < 50) {
        pages.push([]);
        y = 800;
      }
      pages[pages.length - 1]!.push(`BT /${b.bold ? "F2" : "F1"} ${size} Tf 56 ${y.toFixed(1)} Td (${esc(l)}) Tj ET`);
      y -= lead;
    }
  }
  const objs: string[] = [];
  objs[1] = "<< /Type /Catalog /Pages 2 0 R >>";
  objs[3] = "<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica /Encoding /WinAnsiEncoding >>";
  objs[4] = "<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica-Bold /Encoding /WinAnsiEncoding >>";
  const kids: string[] = [];
  pages.forEach((p, i) => {
    const pageNo = 5 + i * 2;
    const marks = opts.footer
      ? [`BT /F2 8 Tf 56 18 Td (${esc(clean(opts.footer)).slice(0, 160)}) Tj ET`, `q 0.85 g BT /F2 28 Tf 0.7071 0.7071 -0.7071 0.7071 150 300 Tm (${esc(clean(opts.footer.split(" · ")[0] ?? "")).slice(0, 40)}) Tj ET Q`]
      : [];
    const content = [...marks, ...p, `BT /F1 8 Tf 56 30 Td (Page ${i + 1} of ${pages.length}) Tj ET`].join("\n");
    objs[pageNo] = `<< /Type /Page /Parent 2 0 R /MediaBox [0 0 595 842] /Resources << /Font << /F1 3 0 R /F2 4 0 R >> >> /Contents ${pageNo + 1} 0 R >>`;
    objs[pageNo + 1] = `<< /Length ${Buffer.from(content, "latin1").length} >>\nstream\n${content}\nendstream`;
    kids.push(`${pageNo} 0 R`);
  });
  objs[2] = `<< /Type /Pages /Kids [${kids.join(" ")}] /Count ${pages.length} >>`;
  let body = "%PDF-1.4\n%\xe2\xe3\xcf\xd3\n";
  const offsets: number[] = [];
  for (let i = 1; i < objs.length; i++) {
    offsets[i] = Buffer.byteLength(body, "latin1");
    body += `${i} 0 obj\n${objs[i]}\nendobj\n`;
  }
  const xref = Buffer.byteLength(body, "latin1");
  body += `xref\n0 ${objs.length}\n0000000000 65535 f \n`;
  for (let i = 1; i < objs.length; i++) body += `${String(offsets[i]).padStart(10, "0")} 00000 n \n`;
  body += `trailer\n<< /Size ${objs.length} /Root 1 0 R >>\nstartxref\n${xref}\n%%EOF\n`;
  return new Uint8Array(Buffer.from(body, "latin1"));
}
