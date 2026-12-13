import { AsyncLocalStorage } from "node:async_hooks";
import { register as registerHealth } from "./health.js";
import { register as registerShopping } from "./shopping.js";
import { register as registerRecipes } from "./recipes.js";
import { register as registerMealPlan } from "./meal-plan.js";
import { register as registerRecipeCollections } from "./recipe-collections.js";

const invocation = new AsyncLocalStorage();
const queues = new WeakMap();

/**
 * Register all AnyList MCP tools on the given server.
 *
 * @param {import("@modelcontextprotocol/sdk/server/mcp.js").McpServer} server
 * @param {() => Promise<import("../anylist-client.js").default>} getClient
 *   Async factory that returns the AnyListClient for the current request/session.
 *   For stdio: always returns the same singleton client.
 *   For HTTP: returns the per-user client from the session manager.
 * @param {(client: import("../anylist-client.js").default) => void | Promise<void>} [releaseClient]
 *   Ends the HTTP session's use by this tool, including on error.
 */
export function registerAllTools(server, getClient, releaseClient, sessionCount = () => 1) {
  // Each tool obtains the same client throughout its invocation. Queue across
  // transports sharing a client, including while waiting for user input.
  const tools = {
    server: server.server,
    registerTool(name, schema, handler) {
      return server.registerTool(name, schema, async (params, extra) => {
        const start = Date.now();
        let client, unlock, result, before;
        const acquire = async () => {
          client = await getClient();
          const previous = queues.get(client);
          const pending = new Promise(resolve => { unlock = resolve; });
          queues.set(client, pending);
          await previous;
          before = client.downloads;
          return client;
        };
        try {
          result = await invocation.run(acquire, () => handler(params, extra));
          return result;
        } finally {
          const governor = client?.governor;
          let quota = governor ? "available" : "unmanaged";
          try { governor?.assertBatchCapacity(1); }
          catch (error) { quota = error.window || error.reason || "unknown"; }
          console.error(JSON.stringify({
            tool: name, action: params.action, ok: Boolean(result && !result.isError),
            durationMs: Date.now() - start, sessions: sessionCount(), quota,
            downloads: governor ? client.downloads - before : undefined,
          }));
          unlock?.();
          if (client) await releaseClient?.(client);
        }
      });
    },
  };
  for (const register of [registerHealth, registerShopping, registerRecipes, registerMealPlan, registerRecipeCollections]) {
    register(tools, () => invocation.getStore()());
  }
}
