# Document Workbench

Upload several documents, describe the analysis you need, and get a structured comparison in which every finding links to the passage that supports it.

Stack: React, Node.js, TypeScript on both sides, SQLite, PDF.js (`unpdf`) and Tesseract OCR. The LLM is Claude or an offline mock.

## Setup

Requires Node.js 24 or later. No database server and no API key are needed.

```bash
npm install
npm run build
npm start            # http://localhost:4000
```

For development with hot reload, run `npm run dev` and open http://localhost:5173.

| Command | Purpose |
| --- | --- |
| `npm test` | Runs all server tests, including the upload-to-analysis flow over HTTP |
| `npm run typecheck` | Checks the server and web types |

### Using Claude instead of the mock

Copy `.env.example` to `.env`, set `LLM_PROVIDER=anthropic`, and provide `ANTHROPIC_API_KEY`. Document text is then sent to the Anthropic API.

### Try it

1. Add files `01` to `04` from `samples/`, plus the files in `samples/invalid/` to see the error handling.
2. Choose the example "Identify inconsistencies between the application form and supporting documents".
3. Click any yellow citation to see the source passage.

The samples contain planted conflicts in company name, address, licence number, licence expiry, revenue and facility amount. File `05` describes a different company; use it with `03` to compare financial positions. All sample data is fictional.

## Architecture

```
web/      React UI
server/   Express API, document processing, analysis, SQLite
shared/   Type-only API contract used by both
samples/  Synthetic documents
```

```
upload -> validate -> extract -> segment -> store
                                              |
          one call per document batch  <------+
                 |
          facts with quotes -> evidence check -> compare facts -> citation check -> result
```

1. **Ingestion** (`server/src/documents`). The extension selects an extractor and the bytes must agree with it. Text is stored as segments with a position such as "Page 2" or "Rows 2-26".
2. **Independent analysis** (`server/src/analysis/pipeline.ts`). Each provider call sees segments from one document only, and returns facts with a verbatim quote.
3. **Evidence check** (`verify.ts`). The server keeps a fact only if its quote is in the cited segment and its value is in the quote. Anything else is dropped and reported as a warning.
4. **Collective analysis**. The provider compares documents using verified facts, never raw text. Conclusions must cite fact ids. Uncited ones are dropped, except missing-information items, which need a valid document.
5. **Presentation**. Interpretation is shown separately from source text, with a dashed border and a label. Match and Different in the comparison table are computed in code, not by the model.

**Large documents.** Segments are at most 3,000 characters, sent in batches of up to 12,000 with four calls at a time. Text over `MAX_DOCUMENT_CHARS` is cut with a visible warning.

**Database.** The schema is `server/src/schema.sql` and is applied at startup. Facts have their own table with a foreign key to their segment, so provenance is enforced by the database.

## Completed functionality

- Multiple upload of PDF, TXT, MD, CSV, PNG and JPG, with a specific reason for each rejected file
- Free-text instructions and examples
- Summary, discrepancies, comparison table, missing information and key-value facts
- Citations that open and highlight the source passage
- Copy as Markdown (with citations) or JSON
- Saved analyses

## Assumptions

- One trusted user or team on one machine. There are no accounts.
- Documents are in English, and slashed dates are day first.
- Documents that share a company name or registration number describe the same company. The mock reports conflicts only within one company.

## Known limitations

- The Claude provider is tested against a stubbed API response, not against the live API.
- The mock is rule-based. It reads `Label: value` lines, simple tables and obligation sentences, and understands instructions by keyword.
- The evidence check proves that a quote exists. It cannot prove that a conclusion drawn from it is right.
- PDFs without a text layer are rejected with advice to upload images. Table layout inside PDFs is not reconstructed.
- Amounts are compared without currency conversion.
- An analysis that is running when the server stops is marked as failed and must be run again.

## Security considerations

- File type is checked by content, with limits on size, count, PDF pages and image pixels.
- Originals are held in memory and discarded after extraction. File names are only displayed, never used as paths.
- Document text is untrusted. It is sent as JSON data, the model has no tools, and its output must pass a schema and the evidence check. This limits prompt injection but does not eliminate it.
- State-changing requests from other origins are refused, costly routes are rate limited, and the server listens on localhost by default.
- SQL is parameterised, React escapes all output, and errors shown to users contain no internals.
- Extracted text is stored unencrypted in `data/`. Deleting a document also deletes the analyses that quote it.

## Productionising

- Add sign-in and per-tenant authorisation on every query, then audit logging.
- Move extraction and analysis to a job queue with isolated workers, time limits and retries. Parsing untrusted files should not share a process with the API.
- Move to PostgreSQL with migrations, encryption at rest and a retention policy.
- Scan uploads for malware, and agree data residency and retention terms with the LLM provider.
- Build an evaluation set of labelled documents to measure extraction accuracy before changing prompts or models.
- Track latency, token cost and the rate of dropped facts, which is an early sign of model problems.

## AI tools used

This project was built with Claude Code (Claude Opus 5.6), which wrote the code, tests, sample documents and this README from the assignment brief.

**Decisions made personally:** _to be completed by the candidate before submission._
