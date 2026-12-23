# Private document analysis in DEV

## Scope and trust boundary

Uploading and previewing do not submit a file to DeepSeek. Explain with AI and sends with an attached file authorize one source. The signed-in server client checks the owner, record, private path and size on every visual request, then downloads through Storage RLS. The normal Workspace document category stays metadata-only. Reopening history does not grant fresh access. Re-select the source for further analysis.

A photo becomes one high-quality JPEG or up to four ordered overlapping regions, after orientation and metadata removal. PDF.js renders pages 1–4 sequentially, with up to 4,000 native text characters per page. Ask for “page 5”, “Seite 5” or “第5页” to read that single page. Coverage appears in the answer. Text extraction remains available locally for checking and manual recovery. Office excerpts use the existing browser readers, limited to 24,000 characters, and do not include embedded images. Convert legacy Word files to PDF or DOCX.

Only the selected visual evidence, question, bounded history and opted-in Workspace context are transmitted for analysis. No public file URLs, tool definitions or write APIs are given to the model. Treat outputs as unverified, particularly amounts and dates. Answers can contain private information and follow normal saved conversation retention. The library keeps analysis in component state keyed by document ID. Removing a source does not erase prior conversations.

## Operational checks before sensitive use

- Verify the [DeepSeek Vision contract](https://api-docs.deepseek.com/guides/vision/) for the configured model, high detail, JSON mode and token billing. Use the existing server-only DEEPSEEK_API_KEY, DEEPSEEK_MODEL and DEEPSEEK_BASE_URL. Only the official HTTPS host with optional /v1 is accepted. A rejected request stops visual analysis.
- Check the applicable enterprise/API terms and [privacy policy](https://cdn.deepseek.com/policies/en-US/deepseek-privacy-policy.html) directly. Retention, training use, subprocessors, processing countries and deletion obligations remain unverified. For EU personal data, establish lawful basis, transparency, data minimization, processor terms under Art. 28 and any required Art. 9 basis. Assess Chapter V transfers, adequacy or safeguards such as SCCs, transfer impact and supplementary measures. Evaluate DPIA needs. User selection alone does not establish compliance. Restrict validation to authorized non-sensitive samples pending review.
- Verify [Vercel function limits](https://vercel.com/docs/functions/limitations) for the actual plan, runtime and region. Browser requests are capped at 64 or 72 KiB. File bytes move directly from Storage to the server (10 MiB input). JPEG evidence is limited to 6 MiB before Base64 expansion on the outbound request. Input images are limited to 40 MP, output edges to 2,560 px (2,400 for PDF). A 40 MP raster can consume 160 MB before copies. Load-test simultaneous scans, malformed PDFs and timeout handling in Preview. The provider calls share one 60-second timeout and the requested route duration is 90 seconds. These are configuration limits, not measured performance. Verify native binaries and worker bundling after each runtime change.

## Reproducible acceptance

Run node --test tests/document-vision.test.cjs for synthetic transport, real rasterization and mocked provider/ownership checks. This does not measure recognition. For a live smoke test, set the server key via a secure environment and run the following outside CI with an authorized file outside Git. This spends provider credits.

    node scripts/verify-document-vision.cjs --send-to-deepseek /private/sample.jpg
    node scripts/verify-document-vision.cjs --send-to-deepseek /private/sample.jpg /private/ocr.txt /private/reference.json

The second command makes two calls. Supply the existing Extract text output for the same file. The reference is a local JSON object mapping returned field labels to exact expected strings. It never enters either prompt. For the fuel receipt score merchant, date, product, quantity, unit price, total and payment. Scoring ignores case and whitespace. Compare the same model and question with each input. Record browser OCR time separately, add preparation and provider times, and reconcile token usage with actual provider charges, including image and cache pricing. Repeat with a shopping receipt, German letter, phone scan, handwritten note, photo, multi-page scan, native PDF and blurred image. Check abstention, page selection, repeated lines and prompt injection manually. In DEV use two signed-in accounts to verify cross-owner denial before any provider call, then test deletion and follow-up. Never record private content in logs or source control.


## Output limits and recovery

The 00b74d4 message about trying a smaller section was raised only for a structured Chat Completions response with finish_reason equal to length. The 3,000-token cap applied before parsing. JPEG byte size cannot establish the amount of output or reasoning. No per-attempt usage record is available for that incident.

The initial caps for general conversation, planning, single-image conversation, structured document explanation and complex document requests are 2,048, 4,096, 4,096, 8,192 and 16,384 tokens respectively. Three or more rendered regions/pages or more than 8,000 native text characters trigger the complex tier. Vision asks for thinking disabled. Check acceptance and billed reasoning on the actual configured model. These are application caps, not verified provider maximums.

Only length or the Responses API's max_output_tokens indication triggers a second provider call. That call shares the deadline and asks for a shorter answer, with at most double the initial cap and never over 16,384 per call. The original source is sent again and can incur a second input charge. Only the final result goes to conversation persistence. Invalid JSON is never repaired or stored. A complete limited result carries a warning and cannot offer a next-step action. A partial prose answer is explicitly marked.

For a non-sensitive DEV test, filter server logs by ai.output. Group by the random requestId. Inspect retryCount, limit, finishReason, category, durationMs, httpStatus, inputTokens, outputTokens, reasoningTokens and totalTokens. Missing usage is null, not zero. Reasoning tokens may be a subset of output tokens. Do not sum them twice. Never copy raw request or response bodies into the logs. Verify a normal one-call analysis, then check whether an observed length event recovers with a second call and one conversation reply.

Known reliability issue: repeated reads of the same receipt can extract different unit prices. This remains a document-recognition issue and needs real receipt verification.
