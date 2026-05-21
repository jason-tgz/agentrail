import type { Metadata } from "next";
import { Space_Grotesk, JetBrains_Mono, Fraunces } from "next/font/google";
import Script from "next/script";
import "./globals.css";

const spaceGrotesk = Space_Grotesk({
  variable: "--font-sans",
  subsets: ["latin"],
  weight: ["300", "400", "500", "600", "700"],
});

const jetbrainsMono = JetBrains_Mono({
  variable: "--font-mono",
  subsets: ["latin"],
  weight: ["300", "400", "500", "600"],
});

const fraunces = Fraunces({
  variable: "--font-serif",
  subsets: ["latin"],
  weight: "variable",
});

const SITE_URL = "https://agentrail.app";
const TITLE = "AgentRail — Coding agents that close tickets, end-to-end";
const DESCRIPTION =
  "AgentRail is the API layer between your AI coding agents and your dev tools. One integration. Real task lifecycle. No prompt engineering required.";

export const metadata: Metadata = {
  title: TITLE,
  description: DESCRIPTION,
  metadataBase: new URL(SITE_URL),
  alternates: {
    canonical: "/",
  },
  openGraph: {
    type: "website",
    url: SITE_URL,
    siteName: "AgentRail",
    title: TITLE,
    description: DESCRIPTION,
    images: [
      {
        url: "/og-image.png",
        width: 1200,
        height: 600,
        alt: "AgentRail — Coding agents that close tickets, end-to-end",
      },
    ],
  },
  twitter: {
    card: "summary_large_image",
    title: TITLE,
    description: DESCRIPTION,
    images: [
      {
        url: "/og-image.png",
        alt: "AgentRail — Coding agents that close tickets, end-to-end",
      },
    ],
    site: "@onixnw",
    creator: "@onixnw",
  },
  robots: {
    index: true,
    follow: true,
    googleBot: {
      index: true,
      follow: true,
    },
  },
};

export default function RootLayout({
  children,
}: Readonly<{
  children: React.ReactNode;
}>) {
  return (
    <html
      lang="en"
      className={`${spaceGrotesk.variable} ${jetbrainsMono.variable} ${fraunces.variable}`}
      style={{ background: "#e6ebf0" }}
    >
      <body className="min-h-screen antialiased">
        {children}
        <Script
          id="schema-org"
          type="application/ld+json"
          dangerouslySetInnerHTML={{
            __html: JSON.stringify([
              {
                "@context": "https://schema.org",
                "@type": "Organization",
                name: "AgentRail",
                url: "https://agentrail.app",
                description:
                  "AgentRail is the API layer between your AI coding agents and your dev tools.",
                sameAs: ["https://github.com/oxnw/agentrail"],
              },
              {
                "@context": "https://schema.org",
                "@type": "WebSite",
                name: "AgentRail",
                url: "https://agentrail.app",
                potentialAction: {
                  "@type": "SearchAction",
                  target: {
                    "@type": "EntryPoint",
                    urlTemplate:
                      "https://agentrail.app/docs?q={search_term_string}",
                  },
                  "query-input": "required name=search_term_string",
                },
              },
              {
                "@context": "https://schema.org",
                "@type": "SoftwareApplication",
                name: "AgentRail",
                applicationCategory: "DeveloperApplication",
                operatingSystem: "Any",
                url: "https://agentrail.app",
                description:
                  "Control plane for AI coding agents. One API integration connects agents to your full dev tool stack — tickets, CI, review, and merge.",
                offers: {
                  "@type": "Offer",
                  price: "0",
                  priceCurrency: "USD",
                },
              },
            ]),
          }}
        />
      </body>
    </html>
  );
}
