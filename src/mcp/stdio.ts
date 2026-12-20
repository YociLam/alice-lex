import { randomBytes } from "node:crypto";
import {
  type StdioServerHandle,
  StdioServerTransport,
  serveStdio,
} from "@modelcontextprotocol/server/stdio";
import { SessionEvidenceOverlay } from "../storage/session-evidence.js";
import {
  type LegalMcpServerOptions,
  type LegalSessionIdentity,
  createLegalMcpServer,
} from "./server.js";

export interface StartedStdioServer {
  handle: StdioServerHandle;
  evidenceOverlay: SessionEvidenceOverlay;
  sessionIdentity: LegalSessionIdentity;
  close: () => Promise<void>;
}

function createStdioSessionIdentity(
  override?: LegalSessionIdentity,
): LegalSessionIdentity {
  if (override) return override;
  const connId = randomBytes(12).toString("hex");
  return {
    principalKey: `stdio:${connId}`,
    sessionKey: `stdio:${connId}`,
  };
}

/**
 * Starts the Global Legal MCP server over process stdin/stdout using SDK v2 `serveStdio`
 * (supporting both 2026-era and 2025-era MCP stdio clients seamlessly).
 *
 * Owns a connection-scoped singleton `SessionEvidenceOverlay` and unique `"stdio:" + connId`
 * identity outside the factory so dependent tools share live evidence automatically even
 * when `evidence_ref` is omitted.
 *
 * All diagnostics are strictly written to `process.stderr` so `stdout` carries
 * pure JSON-RPC framing only.
 */
export function startStdioServer(
  options: LegalMcpServerOptions,
): StartedStdioServer {
  const evidenceOverlay = options.evidenceOverlay ?? new SessionEvidenceOverlay();
  const sessionIdentity = createStdioSessionIdentity(options.sessionIdentity);

  const handle = serveStdio(
    () =>
      createLegalMcpServer({
        ...options,
        evidenceOverlay,
        sessionIdentity,
      }),
    {
      onerror: (err) => {
        process.stderr.write(`[global-legal-mcp:stdio] error: ${err.message}\n`);
      },
    },
  );

  process.stderr.write(
    "[global-legal-mcp:stdio] MCP server listening on stdio (deterministic mode, zero server-side LLM calls)\n",
  );

  return {
    handle,
    evidenceOverlay,
    sessionIdentity,
    close: async () => {
      await handle.close();
    },
  };
}

/**
 * Connects a single McpServer instance directly to a custom or default StdioServerTransport,
 * owning a connection-scoped `SessionEvidenceOverlay` and unique `"stdio:" + connId` identity.
 */
export async function connectStdioTransport(
  options: LegalMcpServerOptions,
  transport: StdioServerTransport = new StdioServerTransport(),
): Promise<{
  evidenceOverlay: SessionEvidenceOverlay;
  sessionIdentity: LegalSessionIdentity;
  close: () => Promise<void>;
}> {
  const evidenceOverlay = options.evidenceOverlay ?? new SessionEvidenceOverlay();
  const sessionIdentity = createStdioSessionIdentity(options.sessionIdentity);
  const server = createLegalMcpServer({
    ...options,
    evidenceOverlay,
    sessionIdentity,
  });
  await server.connect(transport);
  return {
    evidenceOverlay,
    sessionIdentity,
    close: async () => {
      await server.close();
    },
  };
}
