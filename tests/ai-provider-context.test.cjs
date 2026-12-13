const assert = require("node:assert/strict");
const { readFileSync } = require("node:fs");
const { test } = require("node:test");
const ts = require("typescript");

const previousLoader = require.extensions[".ts"];
require.extensions[".ts"] = (module, path) => module._compile(ts.transpileModule(readFileSync(path, "utf8"), {
  compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022, esModuleInterop: true },
}).outputText, path);
const { runPartnerWithOpenAI } = require("../src/lib/ai/openai.ts");
if (previousLoader) require.extensions[".ts"] = previousLoader;
else delete require.extensions[".ts"];

test("DeepSeek adapter sends the bounded Workspace snapshot without internal record IDs", async () => {
  const previousFetch = global.fetch;
  const previousEnvironment = {
    apiKey: process.env.DEEPSEEK_API_KEY,
    model: process.env.DEEPSEEK_MODEL,
    baseUrl: process.env.DEEPSEEK_BASE_URL,
  };
  let capturedUrl;
  let capturedOptions;
  process.env.DEEPSEEK_API_KEY = "mock-key";
  process.env.DEEPSEEK_MODEL = "deepseek-flash";
  process.env.DEEPSEEK_BASE_URL = "https://deepseek-mock.invalid";
  global.fetch = async (url, options) => {
    capturedUrl = url;
    capturedOptions = options;
    return {
      ok: true,
      status: 200,
      json: async () => ({
        output: [{ type: "message", content: [{
          type: "output_text",
          text: JSON.stringify({
            perspective: "Synthetic response grounded in the selected summary.",
            questions: [],
            risks: [],
            opportunities: [],
            nextStep: "Review the summary.",
            uncertainty: [],
          }),
        }] }],
        usage: { input_tokens: 1, output_tokens: 2, total_tokens: 3 },
      }),
    };
  };

  try {
    const result = await runPartnerWithOpenAI({
      partnerRole: "guide",
      userMessage: "Review this synthetic context.",
      context: {
        ideaId: "idea-internal-id",
        selectedDocumentId: "document-internal-id",
        projectId: "project-internal-id",
        currentDate: "2026-12-13",
        goal: "Synthetic goal",
        relevantNotes: ["must not bypass selected snapshot"],
        workspaceSnapshot: {
          provenance: "server_verified_personal_workspace",
          coverage: { notes: "ready", tasks: "not_requested", calendar: "not_requested", proactive: "not_requested", document: "not_requested" },
          records: [{ source: "notes", evidence: "user_record", text: "Synthetic selected note summary." }],
          limitations: [],
        },
      },
    });

    assert.equal(capturedUrl, "https://deepseek-mock.invalid/responses");
    const requestBody = JSON.parse(capturedOptions.body);
    assert.equal(requestBody.model, "deepseek-flash");
    assert.equal(requestBody.store, false);
    assert.equal(capturedOptions.headers.Authorization, "Bearer mock-key");
    const userPayload = JSON.parse(requestBody.input[0].content[0].text);
    assert.equal(userPayload.workspaceSnapshot.provenance, "server_verified_personal_workspace");
    assert.equal(userPayload.workspaceSnapshot.records[0].text, "Synthetic selected note summary.");
    assert.equal(userPayload.workspaceSnapshot.workspaceSnapshot, undefined);
    assert.equal(userPayload.goal, "Synthetic goal");
    assert.equal(userPayload.currentDate, "2026-12-13");
    const serializedPayload = JSON.stringify(userPayload);
    for (const internalId of ["idea-internal-id", "document-internal-id", "project-internal-id"]) {
      assert.equal(serializedPayload.includes(internalId), false);
    }
    assert.equal(serializedPayload.includes("must not bypass selected snapshot"), false);
    assert.equal(result.model, "deepseek-flash");
    assert.equal(result.result.perspective, "Synthetic response grounded in the selected summary.");
  } finally {
    global.fetch = previousFetch;
    for (const [key, value] of Object.entries({
      DEEPSEEK_API_KEY: previousEnvironment.apiKey,
      DEEPSEEK_MODEL: previousEnvironment.model,
      DEEPSEEK_BASE_URL: previousEnvironment.baseUrl,
    })) {
      if (value === undefined) delete process.env[key];
      else process.env[key] = value;
    }
  }
});
