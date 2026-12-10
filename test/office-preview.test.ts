import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { isOfficeDocument, officeToPdf } from "../src/office-preview.ts";

test("Word, Excel and PowerPoint files are recognized for preview; other files are not", () => {
  assert.ok(isOfficeDocument("Report.docx", "application/vnd.openxmlformats-officedocument.wordprocessingml.document"));
  assert.ok(isOfficeDocument("Budget.xlsx", "application/octet-stream"));
  assert.ok(isOfficeDocument("Deck.PPTX", ""));
  assert.ok(!isOfficeDocument("notes.pdf", "application/pdf"));
  assert.ok(!isOfficeDocument("archive.zip", "application/zip"));
  assert.ok(!isOfficeDocument("Report.docx", "text/html"));
});

test("a missing LibreOffice gives a clear next step instead of a broken preview", async () => {
  const missing = Object.assign(new Error("spawn soffice ENOENT"), { code: "ENOENT" });
  await assert.rejects(
    officeToPdf({ name: "Report.docx", bytes: Buffer.from("x") }, { run: async () => { throw missing; } }),
    /Install LibreOffice on the Tot host/,
  );
});

test("the converted PDF keeps the document's name", async () => {
  const file = await officeToPdf({ name: "Q3 Report.docx", bytes: Buffer.from("x") }, {
    run: async (_command, args) => writeFileSync(join(args.at(-2)!, "document.pdf"), "%PDF-1.7\n"),
  });
  assert.equal(file.name, "Q3 Report.pdf");
  assert.match(file.bytes.toString(), /^%PDF-/);
});

const soffice = (() => {
  try { execFileSync("soffice", ["--version"], { stdio: "ignore" }); return true; } catch { return false; }
})();

test("a real Word document becomes a readable PDF", { skip: !soffice && "LibreOffice is not installed" }, async () => {
  const dir = mkdtempSync(join(tmpdir(), "tot-office-test-"));
  try {
    writeFileSync(join(dir, "r.html"), "<h1>Field notes</h1><p>Hello from Tot.</p>");
    execFileSync("soffice", [`-env:UserInstallation=file://${join(dir, "p")}`, "--headless",
      "--convert-to", "docx:MS Word 2007 XML", "--outdir", dir, join(dir, "r.html")], { stdio: "ignore" });
    const pdf = await officeToPdf({ name: "Field notes.docx", bytes: readFileSync(join(dir, "r.docx")) });
    assert.match(pdf.bytes.subarray(0, 8).toString(), /^%PDF-/);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});
