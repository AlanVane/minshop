// The MCP reuses src/store.config.ts, whose types come from src/config.ts.
// That module reads the storefront's optional deployment vars, so declare them
// here: the MCP's generated Env only has its own bindings. This is type-only;
// the MCP never calls getConfig(), and currency is build-time in store.config.ts.
declare namespace Cloudflare {
  interface Env {
    STORE_NAME?: string;
    TIME_ZONE?: string;
    IMAGE_BASE_URL?: string;
    SEARCH_PROVIDER?: string;
  }
}
