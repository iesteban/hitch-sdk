// Usage: node scripts/check-release-version.mjs <tag> [<folder>]
// Exits 1 unless the tag's version is 0.x.y-alpha.n and equals the `version` of <folder>/package.json
// (ADR 0037). Node builtins only: publish.yml's verify job runs it before any install or build.
import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";

const [tag = "", folder = "."] = process.argv.slice(2);
const version = tag.replace(/^v/, "");

function fail(message) {
  console.error(message);
  process.exit(1);
}

if (!/^0\.[0-9]+\.[0-9]+-alpha\.[0-9]+$/.test(version)) {
  fail("Only 0.x.y-alpha.n versions are published until production (ADR 0037).");
}

const manifest = "package.json";
const path = join(folder, manifest);
if (!existsSync(path)) fail(`${path} is missing`);
const found = JSON.parse(readFileSync(path, "utf8")).version;
if (found !== version) {
  fail(`The tag ${tag} is version ${version}, but ${manifest} is ${found}.`);
}
