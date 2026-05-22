import { Client } from "@notionhq/client";
import { NotionToMarkdown } from "notion-to-md";

export interface BlogPost {
  id: string;
  title: string;
  slug: string;
  description: string;
  publishedDate: string;
  tags: string[];
  content?: string;
}

const notion = new Client({
  auth: process.env.NOTION_TOKEN,
  // Pass fetch options for ISR revalidation via next config
});

const n2m = new NotionToMarkdown({ notionClient: notion });

// Handle block types that notion-to-md struggles with
n2m.setCustomTransformer("callout", async (block: any) => {
  const text = block.callout?.rich_text?.map((t: any) => t.plain_text).join("") ?? "";
  const emoji = block.callout?.icon?.emoji ?? "💡";
  return `> ${emoji} ${text}`;
});

n2m.setCustomTransformer("image", async (block: any) => {
  const url =
    block.image?.external?.url ?? block.image?.file?.url ?? "";
  const caption =
    block.image?.caption?.map((t: any) => t.plain_text).join("") ?? "";
  if (!url) return "";
  return `![${caption}](${url})`;
});

n2m.setCustomTransformer("divider", async () => "---");

function extractRichText(
  prop: { type: string; rich_text?: Array<{ plain_text: string }> } | undefined
): string {
  if (!prop || prop.type !== "rich_text" || !prop.rich_text) return "";
  return prop.rich_text.map((t) => t.plain_text).join("");
}

function extractTitle(
  prop: { type: string; title?: Array<{ plain_text: string }> } | undefined
): string {
  if (!prop || prop.type !== "title" || !prop.title) return "";
  return prop.title.map((t) => t.plain_text).join("");
}

function extractDate(
  prop: { type: string; date?: { start: string } | null } | undefined
): string {
  if (!prop || prop.type !== "date" || !prop.date) return "";
  return prop.date.start;
}

function extractMultiSelect(
  prop:
    | { type: string; multi_select?: Array<{ name: string }> }
    | undefined
): string[] {
  if (!prop || prop.type !== "multi_select" || !prop.multi_select) return [];
  return prop.multi_select.map((s) => s.name);
}

// eslint-disable-next-line @typescript-eslint/no-explicit-any
function mapPage(page: any): BlogPost {
  const props = page.properties;
  return {
    id: page.id,
    title: extractTitle(props["Title"]),
    slug: extractRichText(props["Slug"]),
    description: extractRichText(props["Description"]),
    publishedDate: extractDate(props["Published Date"]),
    tags: extractMultiSelect(props["Tags"]),
  };
}

export async function getPublishedPosts(): Promise<BlogPost[]> {
  const databaseId = process.env.NOTION_BLOG_DATABASE_ID;
  if (!databaseId) throw new Error("NOTION_BLOG_DATABASE_ID is not set");

  const response = await notion.databases.query({
    database_id: databaseId,
    filter: {
      property: "Status",
      select: {
        equals: "Published",
      },
    },
    sorts: [
      {
        property: "Published Date",
        direction: "descending",
      },
    ],
  });

  return response.results.map(mapPage);
}

export async function getPostBySlug(slug: string): Promise<BlogPost | null> {
  const databaseId = process.env.NOTION_BLOG_DATABASE_ID;
  if (!databaseId) throw new Error("NOTION_BLOG_DATABASE_ID is not set");

  const response = await notion.databases.query({
    database_id: databaseId,
    filter: {
      and: [
        {
          property: "Status",
          select: { equals: "Published" },
        },
        {
          property: "Slug",
          rich_text: { equals: slug },
        },
      ],
    },
  });

  if (response.results.length === 0) return null;

  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  const page = response.results[0] as any;
  const post = mapPage(page);

  const mdBlocks = await n2m.pageToMarkdown(page.id);
  post.content = n2m.toMarkdownString(mdBlocks).parent;

  return post;
}
