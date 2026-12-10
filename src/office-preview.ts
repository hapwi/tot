import { execFile } from "node:child_process";
import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";

const OFFICE_EXTENSION = /\.(docx?|xlsx?|pptx?|odt|ods|odp|rtf)$/i;
const OFFICE_TYPE =
  /^application\/(vnd\.openxmlformats-officedocument\.|vnd\.oasis\.opendocument\.(text|spreadsheet|presentation)$|msword$|vnd\.ms-excel$|vnd\.ms-powerpoint$|rtf$)/;
const TIMEOUT_MS = 60_000;

/** Word, Excel, PowerPoint and OpenDocument files the host can turn into a PDF for reading. */
export function isOfficeDocument(name: string, mimeType: string) {
  return OFFICE_TYPE.test(mimeType) || (/^(application\/octet-stream)?$/.test(mimeType) && OFFICE_EXTENSION.test(name));
}

type Run = (file: string, args: string[], timeoutMs: number) => Promise<void>;

const runSoffice: Run = (file, args, timeout) =>
  new Promise((resolve, reject) =>
    execFile(file, args, { timeout, windowsHide: true }, (error) => (error ? reject(error) : resolve())),
  );

/**
 * Converts an Office document to PDF with LibreOffice in a private scratch directory, using a
 * throwaway profile so it never touches or waits on the user's own LibreOffice session.
 */
export async function officeToPdf(
  file: { name: string; bytes: Buffer },
  { run = runSoffice, command = process.env.TOT_SOFFICE ?? "soffice" }: { run?: Run; command?: string } = {},
): Promise<{ name: string; bytes: Buffer }> {
  const dir = await mkdtemp(join(tmpdir(), "tot-office-"));
  try {
    const extension = OFFICE_EXTENSION.exec(file.name)?.[0] ?? ".docx";
    const input = join(dir, `document${extension.toLowerCase()}`);
    await writeFile(input, file.bytes, { mode: 0o600 });
    try {
      await run(command, [
        `-env:UserInstallation=file://${join(dir, "profile")}`,
        "--headless", "--norestore", "--nologo", "--convert-to", "pdf", "--outdir", dir, input,
      ], TIMEOUT_MS);
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code === "ENOENT")
        throw new Error("Install LibreOffice on the Tot host to preview this document, or save it to open it.");
      throw new Error("Tot couldn’t prepare a preview of this document. Save it to open it.");
    }
    const bytes = await readFile(join(dir, "document.pdf")).catch(() => {
      throw new Error("Tot couldn’t prepare a preview of this document. Save it to open it.");
    });
    return { name: `${file.name.replace(/\.[^.]+$/, "")}.pdf`, bytes };
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
}
