import type { SpreadsheetArtifactMetadata, SpreadsheetExportSnapshot } from "./spreadsheet-contracts";

export function worksheetNamesForSpreadsheet(snapshot: SpreadsheetExportSnapshot) {
  if ((snapshot.kind === "custom" || snapshot.kind === "template") && snapshot.workbook) return [snapshot.workbook.sheetName];
  if (snapshot.kind === "table") return ["Conversation data"];
  return ["Invoice summary", "Line items", "Field review"];
}
export function attachSpreadsheetArtifact(snapshot: SpreadsheetExportSnapshot, input: {
  id: string; conversationId: string; ownerId: string; createdAt: string; parent?: SpreadsheetArtifactMetadata;
}): SpreadsheetExportSnapshot {
  const version = input.parent ? input.parent.version + 1 : 1;
  const baseName = snapshot.fileName.replace(/-v\d+(?=\.xlsx$)/i, "").replace(/\.xlsx$/i, "");
  const fileName = version > 1 ? `${baseName}-v${version}.xlsx` : `${baseName}.xlsx`;
  return { ...snapshot, fileName, artifact: { id: input.id, conversationId: input.conversationId, ownerId: input.ownerId,
    artifactType: "xlsx", createdAt: input.createdAt, version,
    modifiedAt: input.createdAt, ...(input.parent ? { parentArtifactId: input.parent.id } : {}),
    sourceDocumentIds: [...snapshot.sourceDocumentIds],
    storageRef: { kind: "conversation-message", conversationId: input.conversationId, requestMessageId: input.id },
    worksheetNames: worksheetNamesForSpreadsheet(snapshot), availability: "available" } };
}
