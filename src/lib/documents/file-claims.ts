/**
 * A chat reply is text. Files are only made by the document functions, which answer
 * with a file card. A sentence in which the model says that it made a file is wrong.
 */
const FILE = "(?:excel|xlsx|docx|word|pdf|pptx?|powerpoint)";
const CLAIMS = [
  // "已经按上表内容生成 XLSX 文件", "Excel 文件已生成"
  new RegExp(`(?:^|我|现在|这就|内容|[，,：:\\s])(?:已经|已)(?:为你|为您|帮你|帮您|按|根据|将|把|成功)?[^。！？\\n]{0,40}(?:生成|创建|导出|制作|做好|保存)[^。！？\\n]{0,24}${FILE}`, "iu"),
  new RegExp(`${FILE}[^。！？\\n]{0,16}(?:已经|已)(?:成功)?(?:生成|创建|导出|制作|做好|保存|准备好)`, "iu"),
  new RegExp(`\\bI(?:'ve| have)?\\s+(?:now\\s+|just\\s+)?(?:created|generated|made|prepared|exported|saved|attached)\\b[^.!?\\n]{0,60}\\b${FILE}\\b`, "iu"),
  new RegExp(`\\b${FILE}\\b[^.!?\\n]{0,30}\\b(?:has been|is|was)\\s+(?:now\\s+)?(?:created|generated|ready|attached|exported)\\b`, "iu"),
  new RegExp(`(?<!\\p{L})ich habe\\b[^.!?\\n]{0,80}(?<!\\p{L})${FILE}[^.!?\\n]{0,60}(?:erstellt|generiert|exportiert|gespeichert|angehängt)`, "iu"),
  new RegExp(`(?<!\\p{L})${FILE}[^.!?\\n]{0,40}(?:wurde|ist|steht)\\s[^.!?\\n]{0,20}(?:erstellt|generiert|fertig|bereit|angehängt)`, "iu"),
];
/** The user's own file, or a condition, is not a claim about a new file. */
const OTHER = /你(?:上传|发来|提供|之前)|您(?:上传|发来|提供|之前)|如果|是否|没有|尚未|还没|未能|\b(?:if|once|when|not|you (?:uploaded|sent|attached))\b|(?<!\p{L})(?:wenn|sobald|nicht|falls|kein\w*)(?!\p{L})/iu;
const FILE_NAME = /(?:文件名|file ?name|dateiname)[^\n]{0,80}\.(?:xlsx|docx|pdf|pptx)/iu;

const NOTE = {
  zh: "这条回复里没有生成文件。需要文件时，请直接说，例如“把这些内容整理成 Excel 表格”。",
  en: "No file was made in this reply. If you need one, ask for it directly, for example \"put this into an Excel file\".",
  de: "Mit dieser Antwort wurde keine Datei erstellt. Wenn Sie eine brauchen, schreiben Sie zum Beispiel „Mach das als Excel-Datei“.",
};

export function withoutFileClaims(answer: string, language: "en" | "zh" | "de") {
  let removed = false;
  const lines = answer.split("\n").map(line => {
    // Dots inside a file name or number do not end a sentence.
    const kept = line.split(/(?<=[。！？!?])|(?<=\.)(?=\s)/u).filter(sentence => {
      const claim = !OTHER.test(sentence) && CLAIMS.some(pattern => pattern.test(sentence));
      removed ||= claim;
      return !claim;
    });
    return kept.join("");
  });
  if (!removed) return answer;
  const rest = lines.filter(line => !FILE_NAME.test(line)).join("\n").replace(/\n{3,}/g, "\n\n").trim();
  return [rest, NOTE[language]].filter(Boolean).join("\n\n");
}
