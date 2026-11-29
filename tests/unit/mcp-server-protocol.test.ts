/// <reference types="bun" />
import { describe, it, expect, afterAll, mock } from "bun:test";

// Mock electron before importing mcp-server so it can run in plain Bun
mock.module("electron", () => ({
  app: {
    getPath: () => process.cwd(),
  },
  BrowserWindow: {
    getAllWindows: () => [],
  },
  ipcMain: {
    handle: () => {},
  },
  dialog: {
    showOpenDialog: async () => ({ canceled: true, filePaths: [] }),
  },
  shell: {
    showItemInFolder: () => {},
    openExternal: async () => {},
  },
  safeStorage: {
    isEncryptionAvailable: () => false,
    encryptString: (s: string) => Buffer.from(s),
    decryptString: (b: Buffer) => b.toString(),
  },
}));

const { startMcpServer, stopMcpServer } = await import("../../electron/mcp-server");

function parseSseOrJson(body: string, contentType: string | null) {
  if (contentType?.includes("text/event-stream")) {
    const dataLine = body
      .split(/\r?\n/)
      .find((line) => line.startsWith("data: "));
    if (!dataLine) throw new Error(`No SSE data line found in: ${body}`);
    return JSON.parse(dataLine.slice("data: ".length));
  }
  return JSON.parse(body);
}

describe("MCP Server protocol — Streamable HTTP (/mcp)", () => {
  const testPort = 39871;

  afterAll(async () => {
    await stopMcpServer();
  });

  it("completes initialize and returns all tools from tools/list without Zod errors", async () => {
    await startMcpServer(testPort);

    const baseUrl = `http://127.0.0.1:${testPort}/mcp`;
    const headers = {
      "Content-Type": "application/json",
      Accept: "application/json, text/event-stream",
    };

    const initRes = await fetch(baseUrl, {
      method: "POST",
      headers,
      body: JSON.stringify({
        jsonrpc: "2.0",
        id: 1,
        method: "initialize",
        params: {
          protocolVersion: "2025-03-26",
          capabilities: {},
          clientInfo: { name: "test-client", version: "1.0.0" },
        },
      }),
    });

    expect(initRes.status).toBe(200);
    const sessionId = initRes.headers.get("mcp-session-id");
    expect(sessionId).toBeTruthy();

    const initJson = parseSseOrJson(await initRes.text(), initRes.headers.get("content-type"));
    expect(initJson.error).toBeUndefined();
    expect(initJson.result?.serverInfo?.name).toBe("UltraRPC MCP Server");

    const listRes = await fetch(baseUrl, {
      method: "POST",
      headers: {
        ...headers,
        "mcp-session-id": sessionId!,
      },
      body: JSON.stringify({
        jsonrpc: "2.0",
        id: 2,
        method: "tools/list",
        params: {},
      }),
    });

    expect(listRes.status).toBe(200);
    const listJson = parseSseOrJson(await listRes.text(), listRes.headers.get("content-type"));
    expect(listJson.error).toBeUndefined();

    const tools: Array<{ name: string; inputSchema: Record<string, unknown> }> = listJson.result?.tools;
    expect(Array.isArray(tools)).toBe(true);
    const toolNames = tools.map((t) => t.name);
    expect(toolNames).toContain("list_collections");
    expect(toolNames).toContain("add_graphql_request");
    expect(toolNames).toContain("add_rest_request");
    expect(toolNames).toContain("update_rest_request");
    expect(toolNames).toContain("add_grpc_request");
    expect(toolNames).toContain("update_grpc_request");
    expect(toolNames).toContain("add_flow");
    expect(toolNames).toContain("list_environments");

    const graphqlTool = tools.find((t) => t.name === "add_graphql_request");
    expect(graphqlTool?.inputSchema).toBeDefined();
    expect((graphqlTool?.inputSchema as any)?.properties?.headers?.type).toBe("object");
  });
});
