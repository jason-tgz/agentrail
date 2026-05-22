import { getPublishedPosts, type BlogPost } from "@/lib/notion";
import Nav from "@/components/Nav";
import Footer from "@/components/Footer";
import PostCard from "@/components/blog/PostCard";
import type { Metadata } from "next";

export const metadata: Metadata = {
  title: "Blog — AgentRail",
  description:
    "Thoughts on AI coding agents, developer tooling, and the future of software delivery.",
  alternates: {
    canonical: "/blog",
  },
  openGraph: {
    title: "Blog — AgentRail",
    description:
      "Thoughts on AI coding agents, developer tooling, and the future of software delivery.",
    url: "https://agentrail.app/blog",
    siteName: "AgentRail",
  },
};

export const revalidate = 3600;

export default async function BlogPage() {
  let posts: BlogPost[] = [];
  try {
    posts = await getPublishedPosts();
  } catch {
    // Notion not configured yet or API error — show empty state
  }

  return (
    <>
      <Nav />
      <main
        style={{
          background: "var(--bg)",
          minHeight: "100vh",
          paddingBottom: "80px",
        }}
      >
        {/* Header */}
        <section
          style={{
            padding: "80px 0 60px",
            borderBottom: "1px solid var(--line)",
          }}
        >
          <div
            style={{
              maxWidth: "1320px",
              margin: "0 auto",
              padding: "0 32px",
            }}
          >
            <div
              style={{
                display: "flex",
                alignItems: "center",
                gap: "10px",
                marginBottom: "20px",
              }}
            >
              <span
                style={{
                  width: "28px",
                  height: "1px",
                  background: "var(--accent)",
                  display: "inline-block",
                }}
              />
              <span
                style={{
                  fontFamily: "var(--font-mono)",
                  fontSize: "11px",
                  letterSpacing: "0.08em",
                  color: "var(--accent)",
                  textTransform: "uppercase",
                }}
              >
                Blog
              </span>
            </div>
            <h1
              style={{
                fontFamily: "var(--font-sans)",
                fontWeight: 300,
                fontSize: "clamp(36px, 4.4vw, 60px)",
                lineHeight: 1.0,
                letterSpacing: "-0.025em",
                color: "var(--ink)",
                margin: 0,
              }}
            >
              Field notes &amp; thinking
            </h1>
            <p
              style={{
                fontFamily: "var(--font-sans)",
                fontSize: "17px",
                color: "var(--ink-2)",
                marginTop: "16px",
                maxWidth: "480px",
              }}
            >
              Thoughts on AI coding agents, developer tooling, and the future of
              software delivery.
            </p>
          </div>
        </section>

        {/* Grid */}
        <section style={{ padding: "60px 0" }}>
          <div
            style={{
              maxWidth: "1320px",
              margin: "0 auto",
              padding: "0 32px",
            }}
          >
            {posts.length === 0 ? (
              <p
                style={{
                  color: "var(--ink-3)",
                  fontFamily: "var(--font-sans)",
                  fontSize: "16px",
                }}
              >
                No posts yet. Check back soon.
              </p>
            ) : (
              <div
                style={{
                  display: "grid",
                  gridTemplateColumns: "repeat(auto-fill, minmax(min(100%, 520px), 1fr))",
                  gap: "24px",
                }}
              >
                {posts.map((post) => (
                  <PostCard key={post.id} post={post} />
                ))}
              </div>
            )}
          </div>
        </section>
      </main>
      <Footer />
    </>
  );
}
