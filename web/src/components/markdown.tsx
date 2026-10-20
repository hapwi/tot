import { memo, useMemo, useState, type ComponentProps } from "react";
import ReactMarkdown, { defaultUrlTransform, type Components } from "react-markdown";
import remarkGfm from "remark-gfm";

import { LocalThreadLink } from "@/components/workbench/local-navigation";
import { safeHref } from "@/lib/api";
import { cn } from "@/lib/utils";
import { useHighlightedCode } from "@/hooks/use-highlighted-code";
import { createIncrementalMarkdownPlugin } from "@/lib/markdown-incremental";
import { Separator } from "@/components/ui/separator";
import { ChatMedia, ImageView } from "@/components/chat-media";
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
      <CodeBlockContent>
        {lines.map((line, index) => (
          <span key={index} className="block min-h-lh">
            {line === "" ? "\n" : line}
          </span>
        ))}
      </CodeBlockContent>
    </CodeBlock>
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
          className="font-medium text-primary underline underline-offset-3"
        >
          {children}
        </LocalThreadLink>
      );
    return safe ? (
      <a
        href={safe}
        target="_blank"
        rel="noopener noreferrer"
        className="font-medium text-primary underline decoration-primary/30 underline-offset-3 hover:decoration-primary"
      >
        {children}
      </a>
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
      <code className="rounded-md bg-muted px-1.5 py-0.5 font-mono text-[0.85em] text-foreground">
        {children}
      </code>
    );
  },
  p: ({ children }) => <p className="leading-relaxed">{children}</p>,
  h1: ({ children }) => <h3 className="mt-2 text-base font-semibold tracking-tight">{children}</h3>,
  h2: ({ children }) => <h3 className="mt-2 text-base font-semibold tracking-tight">{children}</h3>,
  h3: ({ children }) => <h4 className="mt-1 text-[0.95rem] font-semibold">{children}</h4>,
  h4: ({ children }) => <h4 className="mt-1 text-sm font-semibold">{children}</h4>,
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
    <blockquote className="border-l-2 border-primary/40 pl-4 text-muted-foreground">
      {children}
    </blockquote>
  ),
  hr: () => <Separator className="my-2" />,
  table: ({ children }) => (
    <div className="overflow-x-auto rounded-lg border">
      <table className="w-full border-collapse text-sm">{children}</table>
    </div>
  ),
  th: ({ children }) => (
    <th className="border-b bg-muted/60 px-3 py-2 text-left font-medium">{children}</th>
  ),
  td: ({ children }) => (
    <td className="border-b px-3 py-2 align-top last:border-b-0">{children}</td>
  ),
};

const plainPlugins = [remarkGfm];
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
  documentContext,
  className,
  ...props
}: {
  text: string;
  streaming?: boolean;
  messageId?: string;
  documentContext?: DocumentContext;
} & ComponentProps<"div">) {
  const incremental = useMemo(() => createIncrementalMarkdownPlugin(), []);
  const streamingPlugins = useMemo(() => [remarkGfm, incremental], [incremental]);
  const renderers = useMemo(
    () => ({
      ...components,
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
    [messageId, documentContext],
  );
  const visibleText = useMemo(() => text.replace(OBSOLETE_FOOTER, "").trim(), [text]);
  return (
    <div
      className={cn(
        "flex min-w-0 flex-col gap-3 text-sm leading-relaxed text-foreground/90 [overflow-wrap:anywhere] [word-break:break-word]",
        className,
      )}
      {...props}
    >
      <ReactMarkdown
        remarkPlugins={
          documentContext ? documentPlugins : streaming ? streamingPlugins : plainPlugins
        }
        components={renderers}
        urlTransform={urlTransform}
      >
        {visibleText}
      </ReactMarkdown>
    </div>
  );
});
