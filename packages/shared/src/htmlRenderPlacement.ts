import remarkParse from "remark-parse";
import { unified } from "unified";
import { htmlRenderMarker } from "./htmlRender.ts";

const parser = unified().use(remarkParse).freeze();

// Only standalone comments in the Markdown document count. Code examples stay literal.
function markers(text: string) {
  return parser.parse(text).children.flatMap((node) => {
    if (node.type !== "html" || !node.value.trim().startsWith("<!--t3-html:")) return [];
    const start = node.position?.start.offset;
    const end = node.position?.end.offset;
    return start === undefined || end === undefined ? [] : [{ start, end, key: node.value.trim() }];
  });
}

type Reply = { role: string; text: string; streaming: boolean; runId: string | null };
const parsed = new WeakMap<Reply, ReturnType<typeof markers>>();

export type HtmlReplyPart<Row> = { readonly id: string; readonly markdown: string } | Row;

/** Move existing render rows into settled replies only after the work log has folded. */
export function createHtmlRenderPlacement<Row>() {
  const available = new Map<string, Row>();
  const placed = new Set<Row>();
  return {
    add(runId: string | null, attachmentId: string, row: Row) {
      if (runId !== null) available.set(`${runId}:${htmlRenderMarker(attachmentId)}`, row);
    },
    place(message: Reply) {
      const { runId, text } = message;
      if (
        runId === null ||
        message.role !== "assistant" ||
        message.streaming ||
        !available.size ||
        !text.includes("<!--t3-html:")
      )
        return;
      const matches = parsed.get(message) ?? markers(text);
      parsed.set(message, matches);
      const parts: HtmlReplyPart<Row>[] = [];
      const paragraphs: string[] = [];
      let offset = 0;
      const appendText = (end: number) => {
        const markdown = text.slice(offset, end).replace(/^[\r\n]+|[\r\n]+$/g, "");
        if (!markdown.trim()) return;
        parts.push({ id: `markdown:${offset}`, markdown });
        paragraphs.push(markdown);
      };
      for (const match of matches) {
        const row = available.get(`${runId}:${match.key}`);
        if (!row) continue;
        appendText(match.start);
        if (!placed.has(row)) parts.push(row);
        placed.add(row);
        offset = match.end;
      }
      if (!offset) return;
      appendText(text.length);
      return { parts, text: paragraphs.join("\n\n") };
    },
    placed,
  };
}
