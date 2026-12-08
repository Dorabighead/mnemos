import YAML from "yaml";

export interface ParsedMarkdown {
  meta: Record<string, unknown>;
  body: string;
}

/** DRY single source for YAML Frontmatter parsing & serialization. */
export function parseMarkdownNote(raw: string): ParsedMarkdown {
  const clean = raw.replace(/^\uFEFF/, "");
  if (clean.startsWith("---")) {
    const endIdx = clean.indexOf("\n---", 3);
    if (endIdx !== -1) {
      const fmRaw = clean.slice(3, endIdx).trim();
      const body = clean.slice(endIdx + 4).trim();
      try {
        const parsed = YAML.parse(fmRaw);
        return {
          meta: parsed && typeof parsed === "object" ? (parsed as Record<string, unknown>) : {},
          body,
        };
      } catch {
        return { meta: {}, body };
      }
    }
  }
  return { meta: {}, body: raw.trim() };
}

export function renderMarkdownNote(meta: Record<string, unknown>, body: string): string {
  return `---\n${YAML.stringify(meta).trim()}\n---\n\n${body.trim()}\n`;
}

export function slugifyTitle(title: string): string {
  const slug = title
    .trim()
    .toLowerCase()
    .replace(/[^\w\u4e00-\u9fff-]+/g, "-")
    .replace(/^-+|-+$/g, "");
  return slug.slice(0, 48) || "card";
}

export function utcNowIso(): string {
  return new Date().toISOString().replace(/\.\d{3}Z$/, "Z");
}
