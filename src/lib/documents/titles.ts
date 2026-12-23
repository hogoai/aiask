export function localPhotoTitle(now = new Date()) {
  return `Photo · ${new Intl.DateTimeFormat("sv-SE").format(now)}`;
}

/** Reuse the document type already returned by Vision analysis; do not make a naming-only AI request. */
export function suggestedDocumentTitle(fields: Record<string, string>) {
  const type = fields["document type"]?.trim();
  return type && !/^(?:unknown|n\/a|not applicable|null|-|none)$/i.test(type) ? type.slice(0, 100) : "";
}
