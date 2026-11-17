import { createContext, memo, useContext, useMemo, useState, type ComponentProps } from "react";
import ReactMarkdown, {
  defaultUrlTransform,
  type Components,
  type ExtraProps,
} from "react-markdown";
import { ResultCard } from "@/components/chat/result-card";
import { parseTotResultCard } from "../../../backend/packages/shared/src/totResultCard.ts";
import remarkGfm from "remark-gfm";

import { LocalBrowserLink, LocalThreadLink } from "@/components/workbench/local-navigation";
import { safeHref } from "@/lib/api";
import { cn } from "@/lib/utils";
import { useHighlightedCode } from "@/hooks/use-highlighted-code";
import { createIncrementalMarkdownPlugin } from "@/lib/markdown-incremental";
import { inlineChatImageLinks } from "@/lib/chat/image-links";
import { Separator } from "@/components/ui/separator";
import { ChatMedia, ImageView } from "@/components/chat-media";
import { MarkdownTable } from "@/components/chat/markdown-table";
import {
  documentImageSource,
  projectHtmlImages,
  type DocumentContext,
} from "@/lib/project-markdown";
import {
  CodeBlock,
  CodeBlockActions,
  CodeBlockContent,
  CodeBlockCopyButton,
  CodeBlockHeader,
  CodeBlockTitle,
} from "@/components/ui/code-block";

function HighlightedCode({ code, language }: { code: string; language: string }) {
  const lines = useHighlightedCode(code, language);
  return (
    <CodeBlock size="sm" className="my-1 bg-card">
      <CodeBlockHeader>
        <CodeBlockTitle className="font-mono text-xs font-normal text-muted-foreground">
          {language || "text"}
        </CodeBlockTitle>
        <CodeBlockActions>
          <CodeBlockCopyButton value={code.replace(/\n$/, "")} />
        </CodeBlockActions>
      </CodeBlockHeader>
      <CodeBlockContent wrap>
        {lines.map((line, index) => (
          <span key={index} className="block min-h-lh">
            {line === "" ? "\n" : line}
          </span>
        ))}
      </CodeBlockContent>
    </CodeBlock>
  );
}

const MarkdownSource = createContext("");
function TableRenderer({ node, ...props }: ComponentProps<"table"> & ExtraProps) {
  const source = useContext(MarkdownSource);
  const start = node?.position?.start.offset;
  const end = node?.position?.end.offset;
  return (
    <MarkdownTable
      {...props}
      source={start !== undefined && end !== undefined ? source.slice(start, end) : undefined}
    />
  );
}

const components: Components = {
  // Raw HTML is never rendered (react-markdown escapes it without rehype-raw).
  a: ({ href, children }) => {
    const safe = safeHref(href);
    if (safe?.startsWith("t3-thread://v1/"))
      return (
        <LocalThreadLink
          href={safe}
          className="font-medium underline decoration-foreground/30 underline-offset-3 transition-colors hover:decoration-foreground"
        >
          {children}
        </LocalThreadLink>
      );
    return safe ? (
      <LocalBrowserLink
        href={safe}
        className="font-medium underline decoration-foreground/30 underline-offset-3 transition-colors hover:decoration-foreground"
      >
        {children}
      </LocalBrowserLink>
    ) : (
      <span>{children}</span>
    );
  },
  img: ({ alt }) => <span className="text-muted-foreground">[{alt || "image"}]</span>,
  pre: ({ children }) => <>{children}</>,
  code: ({ className, children, node }) => {
    const language = /language-([\w+-]+)/.exec(className ?? "")?.[1];
    const text = String(children ?? "");
    const block =
      Boolean(language) ||
      text.includes("\n") ||
      node?.position?.start.line !== node?.position?.end.line;
    if (block) return <HighlightedCode code={text} language={language ?? ""} />;
    return (
      <code className="rounded bg-foreground/10 px-[0.35em] py-[0.1em] font-mono text-[0.85em] text-foreground [box-decoration-break:clone]">
        {children}
      </code>
    );
  },
  p: ({ children }) => <p className="leading-relaxed">{children}</p>,
  // Reply headings stay close to body size: weight and space carry the hierarchy, not scale.
  h1: ({ children }) => (
    <h3 className="mt-4 text-lg leading-snug font-medium tracking-[-0.15px] first:mt-0">
      {children}
    </h3>
  ),
  h2: ({ children }) => (
    <h3 className="mt-4 text-base leading-snug font-medium tracking-[-0.15px] first:mt-0">
      {children}
    </h3>
  ),
  h3: ({ children }) => (
    <h4 className="mt-2 text-body leading-snug font-medium first:mt-0">{children}</h4>
  ),
  h4: ({ children }) => (
    <h4 className="mt-1 text-sm leading-snug font-medium text-muted-foreground first:mt-0">
      {children}
    </h4>
  ),
  ul: ({ children }) => (
    <ul className="flex list-disc flex-col gap-1.5 pl-5 marker:text-muted-foreground">
      {children}
    </ul>
  ),
  ol: ({ children }) => (
    <ol className="flex list-decimal flex-col gap-1.5 pl-5 marker:text-muted-foreground">
      {children}
    </ol>
  ),
  li: ({ children }) => <li className="pl-1 leading-relaxed">{children}</li>,
  blockquote: ({ children }) => (
    <blockquote className="flex flex-col gap-2 border-l-2 border-border pl-4 text-muted-foreground">
      {children}
    </blockquote>
  ),
  hr: () => <Separator className="my-1 bg-border/70" />,
  // Models sometimes use a headerless grid. Keep its data without drawing an empty header band.
  thead: ({ node, children }) => (hasHeaderContent(node ?? {}) ? <thead>{children}</thead> : null),
  table: TableRenderer,
  // Short values such as names, dates and prices stay on one line so long notes take the wrap.
  td: ({ node, children, ...props }) => (
    <td {...props} data-short={plainTextLength(node) <= SHORT_CELL || undefined}>
      {children}
    </td>
  ),
};

const SHORT_CELL = 24;
function plainTextLength(node: unknown): number {
  if (!node || typeof node !== "object") return 0;
  if ("value" in node && typeof node.value === "string") return node.value.length;
  return "children" in node && Array.isArray(node.children)
    ? node.children.reduce((total: number, child: unknown) => total + plainTextLength(child), 0)
    : 0;
}

function hasHeaderContent(node: unknown): boolean {
  if (!node || typeof node !== "object") return false;
  if ("value" in node && typeof node.value === "string" && node.value.trim()) return true;
  if ("tagName" in node && node.tagName === "img") return true;
  return "children" in node && Array.isArray(node.children) && node.children.some(hasHeaderContent);
}

const plainPlugins = [remarkGfm];
const assistantPlugins = [remarkGfm, inlineChatImageLinks];
const urlTransform = (url: string, key: string) =>
  url.startsWith("t3-thread://v1/") || (key === "src" && url.startsWith("file:///"))
    ? url
    : defaultUrlTransform(url);
// Hide the obsolete generic footer in saved replies; retain its durable original in memory.
const OBSOLETE_FOOTER =
  /(?:^|\n)[ \t]*\[Project thread\]\([^\n]+\)[ \t]*[·|][ \t]*\[Evidence\]\([^\n]+\)[ \t]*(?=\n|$)/g;

function DocumentImage({
  src,
  alt,
  context,
  width,
}: {
  src: string;
  alt: string;
  context: DocumentContext;
  width?: number | string;
}) {
  const [failed, setFailed] = useState(false);
  const source = documentImageSource(src, context);
  return source && !failed ? (
    <ImageView
      url={source}
      alt={alt}
      style={Number(width) > 0 ? { width: Math.min(Number(width), 1600) } : undefined}
      onError={() => setFailed(true)}
      imageClassName="my-2 h-auto max-w-full rounded-lg"
    />
  ) : (
    <span role="status" className="text-muted-foreground">
      {alt || "Image"} · preview unavailable
    </span>
  );
}
const documentPlugins = [remarkGfm, projectHtmlImages];

export const Markdown = memo(function Markdown({
  text,
  streaming = false,
  messageId,
  inlineImageLinks = false,
  documentContext,
  resultCards = false,
  className,
  ...props
}: {
  text: string;
  streaming?: boolean;
  messageId?: string;
  inlineImageLinks?: boolean;
  documentContext?: DocumentContext;
  resultCards?: boolean;
} & ComponentProps<"div">) {
  const incremental = useMemo(() => createIncrementalMarkdownPlugin(), []);
  const streamingPlugins = useMemo(() => [remarkGfm, incremental], [incremental]);
  const assistantStreamingPlugins = useMemo(
    () => [remarkGfm, incremental, inlineChatImageLinks],
    [incremental],
  );
  const visibleText = useMemo(() => text.replace(OBSOLETE_FOOTER, ""), [text]);
  // Match T3: incremental prefix parsing is useful for closed code fences, not ordinary prose.
  const incrementalParsing = streaming && /(?:^|\n) {0,3}(?:`{3}|~{3})/.test(visibleText);
  const plugins = inlineImageLinks && messageId ? assistantPlugins : plainPlugins;
  const incrementalPlugins =
    inlineImageLinks && messageId ? assistantStreamingPlugins : streamingPlugins;
  const renderers = useMemo(
    () => ({
      ...components,
      ...(resultCards && !documentContext
        ? {
            code: ({ className, children, node }: ComponentProps<"code"> & ExtraProps) => {
              if (/\blanguage-tot-result\b/.test(className ?? "")) {
                const card = parseTotResultCard(String(children ?? ""));
                if (card) return <ResultCard card={card} />;
                // Invalid or incomplete presentation data is not a chat message.
                // Keep the surrounding answer without exposing JSON or formatter diagnostics.
                return null;
              }
              const Code = components.code!;
              return (
                <Code className={className} node={node}>
                  {children}
                </Code>
              );
            },
          }
        : {}),
      img: ({ src, alt, width }: { src?: string; alt?: string; width?: number | string }) =>
        documentContext ? (
          <DocumentImage
            key={src}
            src={src ?? ""}
            alt={alt ?? ""}
            context={documentContext}
            width={width}
          />
        ) : (
          <ChatMedia source={src ?? ""} alt={alt ?? ""} messageId={messageId} />
        ),
    }),
    [messageId, documentContext, resultCards],
  );
  return (
    <div
      className={cn(
        "tot-chat-markdown flex min-w-0 flex-col gap-3 text-body text-foreground [overflow-wrap:anywhere] [word-break:break-word]",
        className,
      )}
      {...props}
      data-streaming={streaming ? "" : undefined}
    >
      <MarkdownSource.Provider value={visibleText}>
        <ReactMarkdown
          remarkPlugins={
            documentContext ? documentPlugins : incrementalParsing ? incrementalPlugins : plugins
          }
          components={renderers}
          urlTransform={urlTransform}
        >
          {visibleText}
        </ReactMarkdown>
      </MarkdownSource.Provider>
    </div>
  );
});
