"use client";

import ReactMarkdown from "react-markdown";
import remarkGfm from "remark-gfm";

interface PostBodyProps {
  content: string;
}

export default function PostBody({ content }: PostBodyProps) {
  return (
    <div
      style={{
        fontFamily: "var(--font-sans)",
        color: "#c8d3de",
        fontSize: "16px",
        lineHeight: 1.75,
        maxWidth: "720px",
      }}
    >
      <ReactMarkdown
        remarkPlugins={[remarkGfm]}
        components={{
          h1: ({ children }) => (
            <h1
              style={{
                fontFamily: "var(--font-sans)",
                fontWeight: 700,
                fontSize: "32px",
                lineHeight: 1.2,
                color: "#ffffff",
                marginTop: "40px",
                marginBottom: "16px",
                letterSpacing: "-0.02em",
              }}
            >
              {children}
            </h1>
          ),
          h2: ({ children }) => (
            <h2
              style={{
                fontFamily: "var(--font-sans)",
                fontWeight: 600,
                fontSize: "24px",
                lineHeight: 1.3,
                color: "#ffffff",
                marginTop: "36px",
                marginBottom: "12px",
                letterSpacing: "-0.015em",
              }}
            >
              {children}
            </h2>
          ),
          h3: ({ children }) => (
            <h3
              style={{
                fontFamily: "var(--font-sans)",
                fontWeight: 600,
                fontSize: "18px",
                lineHeight: 1.4,
                color: "#ffffff",
                marginTop: "28px",
                marginBottom: "8px",
              }}
            >
              {children}
            </h3>
          ),
          p: ({ children }) => (
            <p
              style={{
                color: "#c8d3de",
                marginBottom: "20px",
              }}
            >
              {children}
            </p>
          ),
          a: ({ href, children }) => (
            <a
              href={href}
              style={{
                color: "#FF6B35",
                textDecoration: "underline",
                textDecorationColor: "rgba(255,107,53,0.4)",
                textUnderlineOffset: "3px",
              }}
              target={href?.startsWith("http") ? "_blank" : undefined}
              rel={href?.startsWith("http") ? "noopener noreferrer" : undefined}
            >
              {children}
            </a>
          ),
          code: ({ inline, children, ...props }: { inline?: boolean; children?: React.ReactNode; className?: string }) => {
            if (inline) {
              return (
                <code
                  style={{
                    fontFamily: "var(--font-mono)",
                    fontSize: "13px",
                    background: "rgba(255,255,255,0.08)",
                    color: "#e6ebf0",
                    borderRadius: "4px",
                    padding: "2px 6px",
                  }}
                  {...props}
                >
                  {children}
                </code>
              );
            }
            return (
              <code
                style={{
                  fontFamily: "var(--font-mono)",
                  fontSize: "13px",
                  color: "#e6ebf0",
                  display: "block",
                }}
                {...props}
              >
                {children}
              </code>
            );
          },
          pre: ({ children }) => (
            <pre
              style={{
                background: "#0a1018",
                border: "1px solid rgba(255,255,255,0.08)",
                borderRadius: "8px",
                padding: "20px 24px",
                overflowX: "auto",
                marginBottom: "24px",
                fontFamily: "var(--font-mono)",
              }}
            >
              {children}
            </pre>
          ),
          ul: ({ children }) => (
            <ul
              style={{
                paddingLeft: "24px",
                marginBottom: "20px",
                color: "#c8d3de",
              }}
            >
              {children}
            </ul>
          ),
          ol: ({ children }) => (
            <ol
              style={{
                paddingLeft: "24px",
                marginBottom: "20px",
                color: "#c8d3de",
              }}
            >
              {children}
            </ol>
          ),
          li: ({ children }) => (
            <li style={{ marginBottom: "6px" }}>{children}</li>
          ),
          blockquote: ({ children }) => (
            <blockquote
              style={{
                borderLeft: "3px solid #FF6B35",
                paddingLeft: "20px",
                marginLeft: 0,
                marginBottom: "24px",
                color: "#7a8696",
                fontStyle: "italic",
              }}
            >
              {children}
            </blockquote>
          ),
          hr: () => (
            <hr
              style={{
                border: "none",
                borderTop: "1px solid rgba(255,255,255,0.1)",
                margin: "36px 0",
              }}
            />
          ),
          strong: ({ children }) => (
            <strong style={{ color: "#ffffff", fontWeight: 600 }}>
              {children}
            </strong>
          ),
          img: ({ src, alt }) => (
            // eslint-disable-next-line @next/next/no-img-element
            <img
              src={src}
              alt={alt ?? ""}
              style={{
                maxWidth: "100%",
                borderRadius: "8px",
                marginBottom: "24px",
                border: "1px solid rgba(255,255,255,0.08)",
              }}
            />
          ),
        }}
      >
        {content}
      </ReactMarkdown>
    </div>
  );
}
