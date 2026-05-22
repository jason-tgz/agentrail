import { ImageResponse } from "next/og";
import { getPostBySlug } from "@/lib/notion";

export const runtime = "edge";

export const size = { width: 1200, height: 630 };
export const contentType = "image/png";

interface Props {
  params: Promise<{ slug: string }>;
}

export default async function OgImage({ params }: Props) {
  const { slug } = await params;
  const post = await getPostBySlug(slug);

  const title = post?.title ?? "AgentRail Blog";

  return new ImageResponse(
    (
      <div
        style={{
          width: "100%",
          height: "100%",
          background: "#0D1B2A",
          display: "flex",
          flexDirection: "column",
          position: "relative",
          fontFamily: "sans-serif",
        }}
      >
        {/* Orange accent bar at top */}
        <div
          style={{
            position: "absolute",
            top: 0,
            left: 0,
            right: 0,
            height: "6px",
            background: "#FF6B35",
          }}
        />

        {/* AgentRail wordmark top left */}
        <div
          style={{
            position: "absolute",
            top: "40px",
            left: "56px",
            display: "flex",
            alignItems: "center",
            gap: "10px",
          }}
        >
          <span
            style={{
              color: "#FF6B35",
              fontSize: "22px",
              fontWeight: 700,
              letterSpacing: "-0.02em",
            }}
          >
            AgentRail
          </span>
        </div>

        {/* Main content — centered vertically */}
        <div
          style={{
            display: "flex",
            flexDirection: "column",
            justifyContent: "center",
            padding: "0 56px",
            flex: 1,
            marginTop: "24px",
          }}
        >
          <div
            style={{
              color: "#ffffff",
              fontSize: title.length > 60 ? "48px" : "60px",
              fontWeight: 700,
              lineHeight: 1.15,
              letterSpacing: "-0.025em",
              maxWidth: "960px",
            }}
          >
            {title}
          </div>
        </div>

        {/* Bottom right URL */}
        <div
          style={{
            position: "absolute",
            bottom: "40px",
            right: "56px",
            color: "#4a5568",
            fontSize: "16px",
            letterSpacing: "0.02em",
            fontFamily: "monospace",
          }}
        >
          agentrail.app/blog
        </div>
      </div>
    ),
    { ...size }
  );
}
