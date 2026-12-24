import type { Components } from "react-markdown";
import ReactMarkdown from "react-markdown";
import remarkGfm from "remark-gfm";

const REMARK_PLUGINS = [remarkGfm];

const MARKDOWN_COMPONENTS: Components = {
  a({ href, children, ...props }) {
    if (!href) {
      return <span>{children}</span>;
    }
    const isExternal = /^(https?:)?\/\//i.test(href);
    return (
      <a
        href={href}
        {...(isExternal ? { target: "_blank", rel: "noopener noreferrer" } : {})}
        {...props}
      >
        {children}
      </a>
    );
  },
  table({ children, ...props }) {
    return (
      <div className="coach-md-table-wrap">
        <table {...props}>{children}</table>
      </div>
    );
  },
};

const DSML_MARKER_RE = /<\/?\s*[|｜]\s*DSML\s*[|｜]/i;

/** Strip leaked DeepSeek DSML tool-call markup from assistant text (defense-in-depth). */
export function stripLeakedToolMarkup(content: string): string {
  const match = DSML_MARKER_RE.exec(content);
  if (!match) return content;
  return content.slice(0, match.index).trimEnd();
}

export function CoachMarkdown({ content }: { content: string }) {
  const cleaned = stripLeakedToolMarkup(content);
  return (
    <div className="coach-md">
      <ReactMarkdown remarkPlugins={REMARK_PLUGINS} components={MARKDOWN_COMPONENTS}>
        {cleaned}
      </ReactMarkdown>
    </div>
  );
}
