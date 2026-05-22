import assert from "node:assert/strict";
import { readFile, stat } from "node:fs/promises";
import path from "node:path";
import test from "node:test";

const repoRoot = path.resolve(import.meta.dirname, "..");

async function readPngDimensions(filePath) {
  const buffer = await readFile(filePath);
  const pngSignature = Buffer.from([
    0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a,
  ]);
  assert.equal(buffer.subarray(0, pngSignature.length).compare(pngSignature), 0);
  return {
    width: buffer.readUInt32BE(16),
    height: buffer.readUInt32BE(20),
  };
}

test("landing social card image matches X summary_large_image dimensions", async () => {
  const imagePath = path.join(repoRoot, "landing-next/public/og-image.png");
  const dimensions = await readPngDimensions(imagePath);

  assert.deepEqual(dimensions, { width: 1200, height: 600 });
});

test("landing metadata advertises the social card image consistently", async () => {
  const layoutPath = path.join(repoRoot, "landing-next/app/layout.tsx");
  const layout = await readFile(layoutPath, "utf8");

  assert.match(layout, /url: "\/og-image\.png"/u);
  assert.match(layout, /width: 1200/u);
  assert.match(layout, /height: 600/u);
  assert.match(layout, /card: "summary_large_image"/u);
  assert.match(layout, /site: "@onixnw"/u);
  assert.match(layout, /creator: "@onixnw"/u);
});

test("landing favicon assets use stable crawlable URLs", async () => {
  const layoutPath = path.join(repoRoot, "landing-next/app/layout.tsx");
  const layout = await readFile(layoutPath, "utf8");

  assert.match(layout, /url: "\/favicon\.ico"/u);
  assert.match(layout, /url: "\/favicon\.png"/u);
  assert.match(layout, /url: "\/apple-touch-icon\.png"/u);

  const faviconPng = await readPngDimensions(path.join(repoRoot, "landing-next/public/favicon.png"));
  const iconPng = await readPngDimensions(path.join(repoRoot, "landing-next/public/icon.png"));
  const appleIcon = await readPngDimensions(path.join(repoRoot, "landing-next/public/apple-touch-icon.png"));
  assert.deepEqual(faviconPng, { width: 192, height: 192 });
  assert.deepEqual(iconPng, { width: 192, height: 192 });
  assert.deepEqual(appleIcon, { width: 192, height: 192 });

  const ico = await readFile(path.join(repoRoot, "landing-next/public/favicon.ico"));
  assert.deepEqual([...ico.subarray(0, 4)], [0x00, 0x00, 0x01, 0x00]);

  await assert.rejects(
    stat(path.join(repoRoot, "landing-next/app/icon.png")),
    /ENOENT/u,
  );
});
