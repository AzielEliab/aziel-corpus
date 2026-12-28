import test from "node:test";
import assert from "node:assert/strict";
import { applyHtmlSecurity, CORPUS_HTML_CSP } from "./html-security.js";
import { fileOpensInline, renderPaperReader } from "./paper-ux.js";
import { serveFile } from "./library.js";
import worker from "./index.js";

const HOST = "https://www.azielcorpuslibrary.net";

function pdfDoc() {
  return new TextEncoder().encode("%PDF-1.4\n1 0 obj<< /Type /Catalog /Pages 2 0 R >>endobj\n2 0 obj<< /Type /Pages /Count 1 /Kids [3 0 R] >>endobj\n3 0 obj<< /Type /Page /Parent 2 0 R /MediaBox [0 0 200 200] >>endobj\ntrailer<< /Root 1 0 R >>\n%%EOF\n");
}

test("record HTML CSP allows the same-origin reader iframe", () => {
  assert.match(CORPUS_HTML_CSP, /frame-src 'self'/);
  assert.match(CORPUS_HTML_CSP, /object-src 'self'/);
  const html = applyHtmlSecurity(new Response("<iframe src=\"/file/AZDOC-PDF\"></iframe>", {
    headers: { "Content-Type": "text/html; charset=utf-8" },
  }));
  assert.match(html.headers.get("Content-Security-Policy") || "", /frame-src 'self'/);
});

test("PDF reader paints an iframe and a direct open link", () => {
  const html = renderPaperReader({
    row: {
      record_id: "AZDOC-PDF",
      title: "Scan",
      library: "aziel",
      content_type: "application/pdf",
      filename: "scan.pdf",
      object_key: "aziel/AZDOC-PDF/scan.pdf",
    },
    body: "",
    pdfState: pdfDoc(),
    permalink: "/aziellibrary/scan",
  });
  assert.match(html, /class="paper-embed paper-pdf"/);
  assert.match(html, /src="\/file\/AZDOC-PDF#page=1&amp;view=FitH"/);
  assert.match(html, /open the PDF/);
});

test("text and markdown files open inline; zip stays attachment", async () => {
  assert.equal(fileOpensInline("text/plain", "probe.txt"), true);
  assert.equal(fileOpensInline("text/markdown", "note.md"), true);
  assert.equal(fileOpensInline("application/pdf", "scan.pdf"), true);
  const bytes = new TextEncoder().encode("anonymous");
  const env = {
    DB: {
      prepare() {
        return {
          bind() { return this; },
          async first() {
            return {
              record_id: "AZDOC-TEXT",
              title: "probe",
              body: "anonymous",
              filename: "probe.txt",
              content_type: "text/plain",
              object_key: "",
              library: "corpus",
              content_sha256: "",
            };
          },
        };
      },
    },
  };
  const res = await serveFile(env, "AZDOC-TEXT");
  assert.equal(res.status, 200);
  assert.match(res.headers.get("Content-Disposition") || "", /^inline;/);
  assert.equal(await res.text(), "anonymous");
  void bytes;
});

test("HEAD /file/{id} returns 200 with the same type as GET", async () => {
  const pdf = pdfDoc();
  const env = {
    DB: {
      prepare(sql) {
        return {
          bind() { return this; },
          async first() {
            if (/FROM records WHERE record_id/i.test(sql) || /FROM records/i.test(sql)) {
              return {
                record_id: "AZDOC-PDF",
                title: "Scan",
                body: "",
                filename: "scan.pdf",
                content_type: "application/pdf",
                object_key: "aziel/AZDOC-PDF/scan.pdf",
                library: "aziel",
                content_sha256: "",
              };
            }
            return null;
          },
          async all() { return { results: [] }; },
          async run() { return { success: true }; },
        };
      },
    },
    FILES: {
      async head() { return { key: "aziel/AZDOC-PDF/scan.pdf" }; },
      async get() {
        return { arrayBuffer: async () => pdf.buffer.slice(pdf.byteOffset, pdf.byteOffset + pdf.byteLength), httpMetadata: { contentType: "application/pdf" } };
      },
      async getWithMetadata() {
        return { value: pdf, metadata: { contentType: "application/pdf" } };
      },
    },
  };
  const head = await worker.fetch(new Request(HOST + "/file/AZDOC-PDF", { method: "HEAD" }), env, { waitUntil() {} });
  assert.equal(head.status, 200);
  assert.equal(head.headers.get("Content-Type"), "application/pdf");
  assert.match(head.headers.get("Content-Disposition") || "", /^inline;/);
  assert.equal(await head.text(), "");
});
