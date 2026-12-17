import { createRequire } from "node:module";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";

// F8 (hitch-deploy L16): the server project resolves subpaths through Vite, which can't notice a
// missing "exports" entry. Node's own resolution can, and the published package depends on it.
describe("package exports, as Node resolves them", () => {
  const require = createRequire(import.meta.url);

  it.each(["contract", "contract/api", "server"])(
    "resolves @hitchapps/sdk/%s through the package's exports",
    (subpath) => {
      const resolved = require.resolve(`@hitchapps/sdk/${subpath}`);

      expect(resolved.startsWith(fileURLToPath(new URL("../..", import.meta.url)))).toBe(true);
    },
  );

  it("refuses a subpath the package does not export", () => {
    expect(() => require.resolve("@hitchapps/sdk/contract/nope")).toThrow();
  });
});
