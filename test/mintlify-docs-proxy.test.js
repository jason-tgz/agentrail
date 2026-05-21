import assert from "node:assert/strict";
import { readFileSync, existsSync } from "node:fs";
import path from "node:path";
import test from "node:test";

const repoRoot = new URL("..", import.meta.url).pathname;

test("Vercel rewrites /docs to Mintlify's hosted /docs subpath", () => {
  const vercelConfig = JSON.parse(
    readFileSync(path.join(repoRoot, "landing-next/vercel.json"), "utf8"),
  );

  assert.deepEqual(vercelConfig.rewrites, [
    {
      source: "/docs",
      destination: "https://agentrail-ca166693.mintlify.dev/docs",
    },
    {
      source: "/docs/:match*",
      destination: "https://agentrail-ca166693.mintlify.dev/docs/:match*",
    },
  ]);
});

test("Mintlify docs are handled by Vercel rewrites instead of filesystem proxy routes", () => {
  assert.equal(
    existsSync(path.join(repoRoot, "landing-next/app/docs/[[...slug]]/route.ts")),
    false,
  );
  assert.equal(
    existsSync(path.join(repoRoot, "landing-next/app/mintlify-assets/[...path]/route.ts")),
    false,
  );
});
