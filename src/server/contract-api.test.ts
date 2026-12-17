import * as viaPackage from "@hitchapps/sdk/contract/api";
import { describe, expect, it } from "vitest";
import * as api from "./contract-api";

// C12: the API schemas live in their own subpath. That `@hitchapps/sdk/contract` itself
// imports neither Zod nor this module is enforced by Biome's noRestrictedImports override
// on contract.ts (biome.json), because the workerd test pool can't read source files.
describe("@hitchapps/sdk/contract/api (C12)", () => {
  const schemaNames = [
    "deployManifestSchema",
    "deployResponseSchema",
    "secretPutRequestSchema",
    "secretPutResponseSchema",
    "secretListResponseSchema",
    "secretDeleteRequestSchema",
    "secretDeleteResponseSchema",
    "loginStartResponseSchema",
    "loginPollRequestSchema",
    "loginPollResponseSchema",
    "apiErrorSchema",
  ];

  it("exports the schemas from the new module", () => {
    for (const name of schemaNames) {
      expect(typeof (api as Record<string, unknown>)[name], name).toBe("object");
    }
  });

  it("is exposed as the package subpath @hitchapps/sdk/contract/api", () => {
    for (const name of schemaNames) {
      expect((viaPackage as Record<string, unknown>)[name], name).toBe(
        (api as Record<string, unknown>)[name],
      );
    }
  });
});
