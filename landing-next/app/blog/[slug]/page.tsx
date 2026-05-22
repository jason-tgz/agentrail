import { getPublishedPosts, getPostBySlug } from "@/lib/notion";
import Nav from "@/components/Nav";
import Footer from "@/components/Footer";
import PostBody from "@/components/blog/PostBody";
import { notFound } from "next/navigation";
import type { Metadata } from "next";
import Link from "next/link";

export const revalidate = 3600;
export const dynamicParams = true;

interface Props {
  params: Promise<{ slug: string }>;
}

export async function generateStaticParams() {
  try {
    const posts = await getPublishedPosts();
    return posts.map((post) => ({ slug: post.slug }));
  } catch {
    return [];
  }
}

export async function generateMetadata({ params }: Props): Promise<Metadata> {
  const { slug } = await params;
  const post = await getPostBySlug(slug);
  if (!post) return {};

  const url = `https://agentrail.app/blog/${slug}`;

  return {
    title: `${post.title} — AgentRail`,
    description: post.description,
    alternates: { canonical: url },
    openGraph: {
      title: post.title,
      description: post.description,
      url,
      siteName: "AgentRail",
      type: "article",
      publishedTime: post.publishedDate,
      tags: post.tags,
    },
    twitter: {
      card: "summary_large_image",
      title: post.title,
      description: post.description,
    },
  };
}

function formatDate(dateStr: string): string {
  if (!dateStr) return "";
  const date = new Date(dateStr);
  return date.toLocaleDateString("en-GB", {
    day: "2-digit",
    month: "short",
    year: "numeric",
  });
}

export default async function BlogPostPage({ params }: Props) {
  const { slug } = await params;
  const post = await getPostBySlug(slug);

  if (!post) notFound();

  return (
    <>
      <Nav />
      <main
        style={{
          background: "var(--bg)",
          minHeight: "100vh",
          paddingBottom: "100px",
        }}
      >
        {/* Accent bar */}
        <div
          style={{ height: "3px", background: "var(--accent)", width: "100%" }}
        />

        {/* Header */}
        <section style={{ padding: "60px 0 48px" }}>
          <div
            style={{
              maxWidth: "760px",
              margin: "0 auto",
              padding: "0 32px",
            }}
          >
            {/* Back link */}
            <Link
              href="/blog"
              style={{
                fontFamily: "var(--font-mono)",
                fontSize: "11px",
                letterSpacing: "0.06em",
                color: "var(--accent)",
                textDecoration: "none",
                textTransform: "uppercase",
                display: "inline-flex",
                alignItems: "center",
                gap: "6px",
                marginBottom: "32px",
              }}
            >
              ← Blog
            </Link>

            {/* Tags */}
            {post.tags.length > 0 && (
              <div
                style={{
                  display: "flex",
                  flexWrap: "wrap",
                  gap: "6px",
                  marginBottom: "20px",
                }}
              >
                {post.tags.map((tag) => (
                  <span
                    key={tag}
                    style={{
                      fontFamily: "var(--font-mono)",
                      fontSize: "10px",
                      letterSpacing: "0.06em",
                      background: "rgba(0,135,90,0.12)",
                      color: "var(--accent)",
                      border: "1px solid rgba(0,135,90,0.3)",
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
            <h1
              style={{
                fontFamily: "var(--font-sans)",
                fontWeight: 700,
                fontSize: "clamp(28px, 3.5vw, 48px)",
                lineHeight: 1.15,
                letterSpacing: "-0.025em",
                color: "var(--ink)",
                margin: "0 0 16px",
              }}
            >
              {post.title}
            </h1>

            {/* Date */}
            <div
              style={{
                fontFamily: "var(--font-mono)",
                fontSize: "12px",
                color: "var(--ink-3)",
                letterSpacing: "0.04em",
              }}
            >
              {formatDate(post.publishedDate)}
            </div>

            {/* Description */}
            {post.description && (
              <p
                style={{
                  fontFamily: "var(--font-sans)",
                  fontSize: "18px",
                  lineHeight: 1.6,
                  color: "var(--ink-2)",
                  marginTop: "24px",
                  marginBottom: 0,
                  borderTop: "1px solid var(--line)",
                  paddingTop: "24px",
                }}
              >
                {post.description}
              </p>
            )}
          </div>
        </section>

        {/* Content */}
        <section>
          <div
            style={{
              maxWidth: "760px",
              margin: "0 auto",
              padding: "0 32px",
            }}
          >
            {post.content && <PostBody content={post.content} />}
          </div>
        </section>
      </main>
      <Footer />
    </>
  );
}
