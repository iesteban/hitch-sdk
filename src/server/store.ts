// `ctx.user.store` and `ctx.app.store` (docs/sdk-design.md §3.2, §8; ADR 0020). Stores are thin wrappers over a
// storage capability that names only a space and a key, never an app or a user.
import type { JsonValue } from "../core/types";
import {
  checkStorageKey,
  checkStorageListString,
  type HitchStorageCapability,
  STORAGE_MESSAGES,
  STORAGE_QUOTA_ERROR_NAME,
  type StorageListOptions,
  type StorageSpace,
  serializeStorageValue,
  storageListLimit,
} from "./contract";

/** The options of `Store.list`; fields may be `undefined` so a paging loop compiles. */
export type StoreListOptions = StorageListOptions;

export interface Store {
  /** Returns `undefined` for a missing key. Without a schema this is an unchecked cast. */
  get<T extends JsonValue = JsonValue>(key: string): Promise<T | undefined>;
  /** Throws `StorageQuotaExceededError` when it would grow the store while storage is full. */
  set(key: string, value: JsonValue): Promise<void>;
  /** Resolves to whether the key existed. */
  delete(key: string): Promise<boolean>;
  list(options?: StoreListOptions): Promise<{ keys: string[]; cursor?: string }>;
}

/**
 * Thrown by `Store.set` for a write that grows a store while storage is full: the account's, across
 * all its apps, or this user's share of it. Reads, deletes and writes that don't grow a store work. A
 * full account takes new data again a few minutes after its storage is below 90% of the limit.
 */
export class StorageQuotaExceededError extends Error {
  override readonly name = STORAGE_QUOTA_ERROR_NAME;
  constructor() {
    super(STORAGE_MESSAGES.quota);
  }
}

export const STORAGE_UNAVAILABLE =
  "Hitch storage is unavailable: this app must run behind the Hitch gateway";

/** The capability of a deployed app whose `props.hitch` carries none: every call rejects. */
export const unavailableStorage: HitchStorageCapability = {
  get: () => Promise.reject(new Error(STORAGE_UNAVAILABLE)),
  set: () => Promise.reject(new Error(STORAGE_UNAVAILABLE)),
  delete: () => Promise.reject(new Error(STORAGE_UNAVAILABLE)),
  list: () => Promise.reject(new Error(STORAGE_UNAVAILABLE)),
};

/** A store over one space of the capability. */
export function createStore(storage: HitchStorageCapability, space: StorageSpace): Store {
  const store: Store = {
    async get<T extends JsonValue = JsonValue>(key: string) {
      return (await storage.get(space, key)) as T | undefined;
    },
    async set(key, value) {
      try {
        await storage.set(space, key, value);
      } catch (error) {
        // The gateway's rejection arrives over RPC with only its `name` and `message`.
        if (error instanceof Error && error.name === STORAGE_QUOTA_ERROR_NAME) {
          throw new StorageQuotaExceededError();
        }
        throw error;
      }
    },
    delete: (key) => storage.delete(space, key),
    list: (options) => storage.list(space, options),
  };
  // Serialising `ctx.user` must still yield `{ id }`: JSON.stringify omits a value whose toJSON
  // returns undefined. Not on the `Store` interface, and not enumerable.
  return Object.defineProperty(store, "toJSON", { value: () => undefined, enumerable: false });
}

const encoder = new TextEncoder();

/** Orders keys by their UTF-8 bytes, as the gateway's SQLite storage does. */
function byUtf8(a: string, b: string): number {
  const x = encoder.encode(a);
  const y = encoder.encode(b);
  for (let i = 0; i < Math.min(x.length, y.length); i++) {
    if (x[i] !== y[i]) return (x[i] ?? 0) - (y[i] ?? 0);
  }
  return x.length - y.length;
}

/**
 * The development capability: in memory, keys sorted, cursor = last key returned (docs/sdk-design.md §11). It
 * stores JSON text, so values are copied, and applies the gateway's limits (ADR 0020).
 */
export function createMemoryStorage(): HitchStorageCapability {
  const spaces: Record<StorageSpace, Map<string, string>> = { user: new Map(), app: new Map() };
  return {
    async get(space, key) {
      checkStorageKey(key);
      const json = spaces[space].get(key);
      return json === undefined ? undefined : (JSON.parse(json) as JsonValue);
    },
    async set(space, key, value) {
      checkStorageKey(key);
      spaces[space].set(key, serializeStorageValue(value));
    },
    async delete(space, key) {
      checkStorageKey(key);
      return spaces[space].delete(key);
    },
    async list(space, options) {
      const { prefix = "", cursor } = options ?? {};
      checkStorageListString("prefix", prefix);
      checkStorageListString("cursor", cursor);
      const limit = storageListLimit(options?.limit);
      const matching = [...spaces[space].keys()]
        .filter(
          (key) => key.startsWith(prefix) && (cursor === undefined || byUtf8(key, cursor) > 0),
        )
        .sort(byUtf8);
      const keys = matching.slice(0, limit);
      const last = keys.at(-1);
      return last !== undefined && keys.length < matching.length
        ? { keys, cursor: last }
        : { keys };
    },
  };
}
