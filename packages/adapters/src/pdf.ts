/**
 * Lightweight PDF tamper checks (SPEC 6.2 fraud checks, document integrity). These read the raw
 * file and flag signs of editing; they are prompts for a human to look, not proof of fraud.
 */
export interface TamperFlag {
  code: string;
  severity: "low" | "medium" | "high";
  detail: string;
}

const EDITORS = ["ilovepdf", "smallpdf", "sejda", "pdfescape", "pdf-xchange editor", "foxit phantompdf", "photoshop", "canva", "inkscape", "pdfelement", "nitro pro", "libreoffice"];

function field(text: string, name: string) {
  const m = text.match(new RegExp(`/${name}\\s*\\(([^)]{0,200})\\)`));
  return m?.[1] ?? null;
}

export function checkPdf(bytes: Uint8Array): { isPdf: boolean; flags: TamperFlag[] } {
  const text = Buffer.from(bytes).toString("latin1");
  const flags: TamperFlag[] = [];
  if (!text.startsWith("%PDF-")) return { isPdf: false, flags: [{ code: "NOT_PDF", severity: "high", detail: "The file is named or typed as a PDF but is not one" }] };
  const eofs = text.match(/%%EOF/g)?.length ?? 0;
  if (eofs === 0) flags.push({ code: "TRUNCATED", severity: "medium", detail: "The file has no end marker; it may be cut short or rebuilt" });
  if (eofs > 1) flags.push({ code: "INCREMENTAL_UPDATES", severity: "medium", detail: `The file was saved ${eofs - 1} more time(s) after it was first created` });
  const producer = (field(text, "Producer") ?? "") + " " + (field(text, "Creator") ?? "");
  const editor = EDITORS.find((e) => producer.toLowerCase().includes(e));
  if (editor) flags.push({ code: "EDITING_TOOL", severity: "medium", detail: `Made or changed with an editing tool (${editor})` });
  const created = field(text, "CreationDate");
  const modified = field(text, "ModDate");
  if (created && modified && created.slice(0, 16) !== modified.slice(0, 16)) flags.push({ code: "MODIFIED_AFTER_CREATION", severity: "low", detail: "The modified date differs from the created date" });
  if (/\/JavaScript|\/JS\s/.test(text)) flags.push({ code: "JAVASCRIPT", severity: "high", detail: "The file contains JavaScript" });
  if (/\/Encrypt\b/.test(text)) flags.push({ code: "ENCRYPTED", severity: "low", detail: "The file is encrypted, so it could not be fully checked" });
  if (/\/EmbeddedFile/.test(text)) flags.push({ code: "EMBEDDED_FILE", severity: "medium", detail: "The file carries another file inside it" });
  return { isPdf: true, flags };
}
