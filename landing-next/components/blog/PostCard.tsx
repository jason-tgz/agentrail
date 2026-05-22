"use client";

import Link from "next/link";
import { BlogPost } from "@/lib/notion";

function formatDate(dateStr: string): string {
  if (!dateStr) return "";
  const date = new Date(dateStr);
  return date.toLocaleDateString("en-GB", {
    day: "2-digit",
    month: "short",
    year: "numeric",
  });
}

export default function PostCard({ post }: { post: BlogPost }) {
  return (
    <Link
      href={`/blog/${post.slug}`}
      style={{
        display: "flex",
        flexDirection: "column",
        background: "var(--bg-2)",
        border: "1px solid var(--line)",
        borderRadius: "8px",
        padding: "28px 28px 24px",
        textDecoration: "none",
        transition: "border-color 0.2s ease, transform 0.2s ease",
        gap: "12px",
      }}
      onMouseEnter={(e) => {
        (e.currentTarget as HTMLAnchorElement).style.borderColor =
          "var(--accent)";
        (e.currentTarget as HTMLAnchorElement).style.transform =
          "translateY(-2px)";
      }}
      onMouseLeave={(e) => {
        (e.currentTarget as HTMLAnchorElement).style.borderColor =
          "var(--line)";
        (e.currentTarget as HTMLAnchorElement).style.transform = "translateY(0)";
      }}
    >
      {/* Tags */}
      {post.tags.length > 0 && (
        <div style={{ display: "flex", flexWrap: "wrap", gap: "6px" }}>
          {post.tags.map((tag) => (
            <span
              key={tag}
              style={{
                fontFamily: "var(--font-mono)",
                fontSize: "10px",
                letterSpacing: "0.06em",
                background: "rgba(0,135,90,0.08)",
                color: "var(--accent)",
                border: "1px solid rgba(0,135,90,0.25)",
                borderRadius: "4px",
                padding: "2px 8px",
                textTransform: "uppercase",
              }}
            >
              {tag}
            </span>
          ))}
        </div>
      )}

      {/* Title */}
      <h2
        style={{
          fontFamily: "var(--font-sans)",
          fontWeight: 600,
          fontSize: "18px",
          lineHeight: 1.3,
          color: "var(--ink)",
          margin: 0,
        }}
      >
        {post.title}
      </h2>

      {/* Description */}
      {post.description && (
        <p
          style={{
            fontFamily: "var(--font-sans)",
            fontSize: "14px",
            lineHeight: 1.6,
            color: "var(--ink-2)",
            margin: 0,
            flexGrow: 1,
          }}
        >
          {post.description}
        </p>
      )}

      {/* Date */}
      <div
        style={{
          fontFamily: "var(--font-mono)",
          fontSize: "11px",
          color: "var(--ink-3)",
          letterSpacing: "0.04em",
          marginTop: "4px",
        }}
      >
        {formatDate(post.publishedDate)}
      </div>
    </Link>
  );
}
