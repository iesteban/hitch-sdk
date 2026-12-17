import { secretDeleteRequestSchema } from "../server/contract-api";

/** A name printed as the API gave it, quoted and escaped unless it is a valid secret name. */
export function printable(name: string): string {
  if (secretDeleteRequestSchema.safeParse({ name }).success) return name;
  return JSON.stringify(name).replace(
    /[\p{Cc}\p{Cf}\p{Zl}\p{Zp}]/gu,
    (char) => `\\u{${(char.codePointAt(0) ?? 0).toString(16)}}`,
  );
}
