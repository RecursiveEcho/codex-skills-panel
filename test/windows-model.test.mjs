import assert from "node:assert/strict";
import path from "node:path";
import { test } from "node:test";
import { createTranslations } from "../src/translations.mjs";

test("Windows translates and explains a skill with the installed local models", { skip: process.platform !== "win32" || process.env.SKILLS_PANEL_MODEL_TEST !== "1" }, async () => {
  const service = createTranslations({ script: path.resolve("src/translate.py") });
  try {
    const [text] = await service.request(["Read this document and summarize its contents."]);
    assert.match(text, /\p{Script=Han}/u);
    const result = await service.purposes.request({ name: "sample-summarizer", description: "Read interview notes and summarize the main themes." });
    assert.match(result.title, /\p{Script=Han}/u);
    assert.match(result.purpose, /\p{Script=Han}/u);
  } finally { service.close(); }
});
