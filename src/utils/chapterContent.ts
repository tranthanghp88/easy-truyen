/**
 * Normalize only structural line endings. Paragraph boundaries already
 * present in transferred content are preserved; no sentence heuristics run.
 */
export function normalizeChapterContent(content: string[]): string[] {
  const paragraphs: string[] = [];
  for (const source of content) {
    let normalized = source.replace(/\r\n?/g, "\n");
    if (/<\/?p(?:\s[^>]*)?>|<br\s*\/?>/i.test(normalized)) {
      normalized = normalized
        .replace(/<br\s*\/?>/gi, "\n")
        .replace(/<\/p>\s*<p(?:\s[^>]*)?>/gi, "\n\n")
        .replace(/^\s*<p(?:\s[^>]*)?>/i, "")
        .replace(/<\/p>\s*$/i, "");
    }
    const parts = normalized
      .split(/\n+/)
      .map(part => part.replace(/^\n+|\n+$/g, ""))
      .filter(part => part.trim().length > 0);
    paragraphs.push(...parts);
  }
  return paragraphs;
}