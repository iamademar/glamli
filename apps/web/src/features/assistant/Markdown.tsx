/**
 * Safe assistant markdown (master §4). Renders with react-markdown + a
 * restricted rehype-sanitize schema allowing only the inline/blocks the
 * prototype's hand-rolled renderer supported (bold, italic, code, lists,
 * paragraphs, line breaks). Raw HTML never reaches the DOM.
 */
import ReactMarkdown from "react-markdown";
import rehypeSanitize, { defaultSchema } from "rehype-sanitize";

const schema = {
  ...defaultSchema,
  tagNames: ["p", "strong", "em", "code", "ul", "ol", "li", "br"],
  attributes: {},
  protocols: { ...defaultSchema.protocols },
};

export function Markdown({ text }: { text: string }) {
  return <ReactMarkdown rehypePlugins={[[rehypeSanitize, schema]]}>{text}</ReactMarkdown>;
}
