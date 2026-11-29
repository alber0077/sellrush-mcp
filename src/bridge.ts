import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StreamableHTTPClientTransport } from "@modelcontextprotocol/sdk/client/streamableHttp.js";
import { Server } from "@modelcontextprotocol/sdk/server/index.js";
import { StdioServerTransport } from "@modelcontextprotocol/sdk/server/stdio.js";
import { CallToolRequestSchema, ListToolsRequestSchema } from "@modelcontextprotocol/sdk/types.js";
import { clearCredentials } from "./auth/credentials.js";
import { getValidAccessToken } from "./auth/oauth-flow.js";

export interface BridgeOptions {
  baseUrl: string;
  brandId?: string;
  locale?: string;
}

function isUnauthorizedError(error: unknown): boolean {
  const message = error instanceof Error ? error.message : String(error);
  return /\b401\b|unauthorized/i.test(message);
}

async function createRemoteClient(options: BridgeOptions): Promise<Client> {
  const token = await getValidAccessToken(options.baseUrl);
  const endpoint = new URL("/api/mcp", options.baseUrl);
  if (options.locale) {
    endpoint.searchParams.set("locale", options.locale);
  }

  const headers: Record<string, string> = {
    Authorization: `Bearer ${token}`,
  };
  if (options.brandId) {
    headers["x-brand-id"] = options.brandId;
  }

  const client = new Client({ name: "sellrush-mcp-cli", version: "1.0.0" });
  const transport = new StreamableHTTPClientTransport(endpoint, {
    requestInit: { headers },
  });
  await client.connect(transport);
  return client;
}

export async function runStdioBridge(options: BridgeOptions): Promise<void> {
  let remoteClient: Client | null = null;

  const ensureClient = async () => {
    if (!remoteClient) {
      remoteClient = await createRemoteClient(options);
    }
    return remoteClient;
  };

  const withRemoteRetry = async <T>(operation: (client: Client) => Promise<T>): Promise<T> => {
    try {
      return await operation(await ensureClient());
    } catch (error) {
      if (!isUnauthorizedError(error)) throw error;
      await remoteClient?.close().catch(() => undefined);
      remoteClient = null;
      clearCredentials(options.baseUrl);
      return operation(await ensureClient());
    }
  };

  const server = new Server(
    { name: "sellrush-mcp", version: "1.0.0" },
    { capabilities: { tools: {} } },
  );

  server.setRequestHandler(ListToolsRequestSchema, (request) =>
    withRemoteRetry((client) => client.listTools(request.params)),
  );

  server.setRequestHandler(CallToolRequestSchema, (request) =>
    withRemoteRetry((client) => client.callTool(request.params)),
  );

  const stdio = new StdioServerTransport();
  await server.connect(stdio);

  // Trigger OAuth login immediately on connect if no valid token is cached.
  void getValidAccessToken(options.baseUrl).catch(() => undefined);

  const shutdown = async () => {
    await remoteClient?.close().catch(() => undefined);
    await server.close().catch(() => undefined);
    process.exit(0);
  };
  process.on("SIGINT", shutdown);
  process.on("SIGTERM", shutdown);
}
