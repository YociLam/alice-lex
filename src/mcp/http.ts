import { randomBytes, timingSafeEqual } from "node:crypto";
import http, { type IncomingMessage, type ServerResponse } from "node:http";
import type { AddressInfo } from "node:net";
import {
  hostHeaderValidation,
  originValidation,
  toNodeHandler,
} from "@modelcontextprotocol/node";
import {
  createMcpHandler,
  validateHostHeader,
  validateOriginHeader,
} from "@modelcontextprotocol/server";
import { sha256Hex } from "../storage/database.js";
import { SessionEvidenceOverlay } from "../storage/session-evidence.js";
import {
  LEGAL_MCP_SERVER_NAME,
  LEGAL_MCP_SERVER_VERSION,
  type LegalMcpServerOptions,
  type LegalSessionIdentity,
  createLegalMcpServer,
} from "./server.js";

export const DEFAULT_LOOPBACK_HOSTNAMES = [
  "localhost",
  "127.0.0.1",
  "[::1]",
] as const;

export interface LegalHttpServerOptions extends LegalMcpServerOptions {
  host?: string;
  port?: number;
  path?: string;
  /**
   * Optional static bearer token for remote HTTP safety.
   * Defaults to `process.env.LEGAL_MCP_HTTP_TOKEN` when unset.
   */
  bearerToken?: string;
  /**
   * Optional list of distinct accepted bearer tokens for multi-tenant HTTP isolation.
   * Each distinct token derives an isolated `bearer:<sha256[:24]>` principal bucket.
   */
  bearerTokens?: string[];
  /**
   * Additional allowed Host/Origin hostnames for DNS-rebinding defense (e.g.
   * behind a TLS reverse proxy). Always merged with default loopback hostnames
   * (`localhost`, `127.0.0.1`, `[::1]`) and `LEGAL_MCP_ALLOWED_HOSTNAMES`.
   */
  allowedHostnames?: string[];
}

export interface LegalHttpServerHandle {
  url: string;
  healthUrl: string;
  host: string;
  port: number;
  path: string;
  allowedHostnames: string[];
  evidenceOverlay: SessionEvidenceOverlay;
  close: () => Promise<void>;
}

export interface LegalHttpFetchHandler {
  fetch: (request: Request) => Promise<Response>;
  allowedHostnames: string[];
  path: string;
  evidenceOverlay: SessionEvidenceOverlay;
  close: () => Promise<void>;
}

/**
 * Parses a comma-separated list of hostnames into trimmed, deduplicated entries.
 */
export function parseAllowedHostnamesCsv(raw?: string | null): string[] {
  if (!raw) return [];
  const seen = new Set<string>();
  const out: string[] = [];
  for (const part of raw.split(",")) {
    const trimmed = part.trim();
    if (trimmed && !seen.has(trimmed)) {
      seen.add(trimmed);
      out.push(trimmed);
    }
  }
  return out;
}

/**
 * Merges default loopback hostnames (`localhost`, `127.0.0.1`, `[::1]`),
 * optional bind host (excluding wildcards `0.0.0.0`/`::`), `LEGAL_MCP_ALLOWED_HOSTNAMES`,
 * and explicitly configured `allowedHostnames` without duplicates.
 */
export function resolveAllowedHostnames(options?: {
  host?: string;
  allowedHostnames?: string[];
  env?: NodeJS.ProcessEnv;
}): string[] {
  const env = options?.env ?? process.env;
  const seen = new Set<string>();
  const result: string[] = [];

  const add = (hostname: string | undefined) => {
    if (!hostname) return;
    const trimmed = hostname.trim();
    if (!trimmed) return;
    const formatted =
      trimmed.includes(":") && !trimmed.startsWith("[") && !trimmed.includes("://")
        ? `[${trimmed}]`
        : trimmed;
    if (!seen.has(formatted)) {
      seen.add(formatted);
      result.push(formatted);
    }
  };

  for (const h of DEFAULT_LOOPBACK_HOSTNAMES) {
    add(h);
  }

  const host = options?.host?.trim();
  if (host && host !== "0.0.0.0" && host !== "::" && host !== "[::]") {
    add(host);
  }

  for (const h of parseAllowedHostnamesCsv(env.LEGAL_MCP_ALLOWED_HOSTNAMES)) {
    add(h);
  }

  for (const h of options?.allowedHostnames ?? []) {
    add(h);
  }

  return result;
}

function constantTimeEquals(a: string, b: string): boolean {
  const bufA = Buffer.from(a, "utf8");
  const bufB = Buffer.from(b, "utf8");
  if (bufA.length !== bufB.length) return false;
  return timingSafeEqual(bufA, bufB);
}

function extractBearerToken(
  rawHeader: string | string[] | null | undefined,
): string | null {
  if (!rawHeader || typeof rawHeader !== "string") return null;
  const match = /^Bearer\s+(.+)$/i.exec(rawHeader.trim());
  if (!match || !match[1]) return null;
  const token = match[1].trim();
  return token.length > 0 ? token : null;
}

function collectAcceptedBearerTokens(options: LegalHttpServerOptions): string[] {
  const tokens: string[] = [];
  const seen = new Set<string>();
  const push = (t?: string) => {
    const trimmed = t?.trim();
    if (trimmed && !seen.has(trimmed)) {
      seen.add(trimmed);
      tokens.push(trimmed);
    }
  };

  const single = options.bearerToken ?? process.env.LEGAL_MCP_HTTP_TOKEN;
  push(single);
  for (const extra of options.bearerTokens ?? []) {
    push(extra);
  }
  return tokens;
}

function verifyBearerHeader(
  rawHeader: string | string[] | null | undefined,
  acceptedTokens: readonly string[],
): boolean {
  const presented = extractBearerToken(rawHeader);
  if (!presented) return false;
  let matched = false;
  for (const expected of acceptedTokens) {
    if (constantTimeEquals(presented, expected)) {
      matched = true;
    }
  }
  return matched;
}

function verifyBearerTokenReq(
  req: IncomingMessage,
  acceptedTokens: readonly string[],
): boolean {
  return verifyBearerHeader(req.headers.authorization, acceptedTokens);
}

function isLoopbackHostname(hostname: string | null | undefined): boolean {
  if (!hostname) return false;
  const lower = hostname.trim().toLowerCase();
  const bare = lower.replace(/:\d+$/, "");
  return (
    bare === "127.0.0.1" ||
    bare === "localhost" ||
    bare === "[::1]" ||
    bare === "::1"
  );
}

/**
 * Derives strict multi-tenant `(principalKey, sessionKey)` for HTTP requests:
 * - Bearer auth configured (or Bearer token present): `principalKey = "bearer:" + sha256Hex(token).slice(0, 24)`
 *   + optional `mcp-session-id` / `x-mcp-session-id` header (`"sid:<hash>"` or `"stateless"`).
 * - Unauthenticated loopback (`127.0.0.1` / `localhost` / `[::1]`): `"loopback:local"` so local
 *   stateless clients enjoy zero-`evidence_ref` session bridging seamlessly.
 * - Unauthenticated non-loopback: isolated per `mcp-session-id` or ephemeral random principal
 *   (NEVER shares an implicit bucket across anonymous remote callers).
 */
export function deriveHttpSessionIdentity(
  request: Request | undefined,
  context: {
    authConfigured: boolean;
    bindHost: string;
  },
): LegalSessionIdentity {
  const token = extractBearerToken(request?.headers.get("authorization"));
  const rawSessionId =
    request?.headers.get("mcp-session-id")?.trim() ||
    request?.headers.get("x-mcp-session-id")?.trim() ||
    "";

  if (context.authConfigured || token) {
    const principalKey = token
      ? `bearer:${sha256Hex(token).slice(0, 24)}`
      : `anon:${randomBytes(16).toString("hex")}`;
    const sessionKey = rawSessionId
      ? `sid:${sha256Hex(rawSessionId).slice(0, 24)}`
      : "stateless";
    return { principalKey, sessionKey };
  }

  let reqHost = context.bindHost;
  if (request) {
    const hdrHost = request.headers.get("host");
    if (hdrHost) {
      reqHost = hdrHost;
    } else {
      try {
        reqHost = new URL(request.url).hostname;
      } catch {
        reqHost = context.bindHost;
      }
    }
  }

  if (isLoopbackHostname(reqHost) && isLoopbackHostname(context.bindHost)) {
    return {
      principalKey: "loopback:local",
      sessionKey: rawSessionId
        ? `sid:${sha256Hex(rawSessionId).slice(0, 24)}`
        : "loopback:local",
    };
  }

  // Non-loopback unauthenticated traffic: never share a global implicit session bucket
  if (rawSessionId) {
    return {
      principalKey: "remote:sid",
      sessionKey: `sid:${sha256Hex(rawSessionId).slice(0, 24)}`,
    };
  }
  return {
    principalKey: `anon:${randomBytes(16).toString("hex")}`,
    sessionKey: "ephemeral",
  };
}

function sendJson(
  res: ServerResponse,
  statusCode: number,
  body: Record<string, unknown>,
  extraHeaders?: Record<string, string>,
): void {
  const payload = JSON.stringify(body);
  res.writeHead(statusCode, {
    "content-type": "application/json; charset=utf-8",
    "content-length": String(Buffer.byteLength(payload)),
    ...extraHeaders,
  });
  res.end(payload);
}

function webJsonResponse(
  status: number,
  body: Record<string, unknown>,
  extraHeaders?: Record<string, string>,
): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: {
      "content-type": "application/json; charset=utf-8",
      ...extraHeaders,
    },
  });
}

/**
 * Creates a Web Standard `fetch(Request) => Promise<Response>` handler implementing
 * `/health`, `Host`/`Origin` DNS-rebinding guards, static/multi-tenant Bearer auth,
 * and `@modelcontextprotocol/server` Streamable HTTP with a process-level singleton
 * `SessionEvidenceOverlay` owned OUTSIDE the per-request `createMcpHandler` factory.
 */
export function createLegalHttpFetchHandler(
  options: LegalHttpServerOptions,
): LegalHttpFetchHandler {
  const host = options.host ?? "127.0.0.1";
  const mcpPath = options.path ?? "/mcp";
  const acceptedTokens = collectAcceptedBearerTokens(options);
  const authConfigured = acceptedTokens.length > 0;
  const allowedHosts = resolveAllowedHostnames({
    host,
    allowedHostnames: options.allowedHostnames,
  });

  // Process/handler-level singleton SessionEvidenceOverlay owned OUTSIDE createMcpHandler
  const evidenceOverlay = options.evidenceOverlay ?? new SessionEvidenceOverlay();

  const mcpHandler = createMcpHandler(
    (reqCtx) =>
      createLegalMcpServer({
        ...options,
        evidenceOverlay,
        sessionIdentity: deriveHttpSessionIdentity(reqCtx.requestInfo, {
          authConfigured,
          bindHost: host,
        }),
      }),
    {
      onerror: (err) => {
        process.stderr.write(`[global-legal-mcp:http] MCP error: ${err.message}\n`);
      },
    },
  );

  return {
    allowedHostnames: allowedHosts,
    path: mcpPath,
    evidenceOverlay,
    fetch: async (request: Request): Promise<Response> => {
      const reqUrl = new URL(request.url);

      if (reqUrl.pathname === "/health" && request.method === "GET") {
        return webJsonResponse(200, {
          status: "ok",
          server: LEGAL_MCP_SERVER_NAME,
          version: LEGAL_MCP_SERVER_VERSION,
          mcp_path: mcpPath,
          auth_required: authConfigured,
        });
      }

      if (reqUrl.pathname !== mcpPath) {
        return webJsonResponse(404, {
          error: "not_found",
          message: `MCP endpoint is mounted at ${mcpPath}`,
        });
      }

      const hostHeader = request.headers.get("host") ?? reqUrl.host;
      const hostCheck = validateHostHeader(hostHeader, allowedHosts);
      if (!hostCheck.ok) {
        return webJsonResponse(403, {
          jsonrpc: "2.0",
          error: { code: -32000, message: hostCheck.message },
          id: null,
        });
      }

      const originCheck = validateOriginHeader(
        request.headers.get("origin"),
        allowedHosts,
      );
      if (!originCheck.ok) {
        return webJsonResponse(403, {
          jsonrpc: "2.0",
          error: { code: -32000, message: originCheck.message },
          id: null,
        });
      }

      if (
        authConfigured &&
        !verifyBearerHeader(request.headers.get("authorization"), acceptedTokens)
      ) {
        return webJsonResponse(
          401,
          {
            error: "unauthorized",
            message: "Valid Bearer token required.",
          },
          { "www-authenticate": 'Bearer realm="global-legal-mcp"' },
        );
      }

      return mcpHandler.fetch(request);
    },
    close: async () => {
      await mcpHandler.close();
    },
  };
}

/**
 * Starts the Global Legal MCP server over Streamable HTTP using `@modelcontextprotocol/server`
 * (`createMcpHandler`) and `@modelcontextprotocol/node` (`toNodeHandler`), owning a
 * process-level singleton `SessionEvidenceOverlay` outside the per-request factory for
 * seamless zero-`evidence_ref` local & multi-tenant-isolated session bridging.
 */
export async function startHttpServer(
  options: LegalHttpServerOptions,
): Promise<LegalHttpServerHandle> {
  const host = options.host ?? "127.0.0.1";
  const requestedPort = options.port ?? 3333;
  const mcpPath = options.path ?? "/mcp";
  const acceptedTokens = collectAcceptedBearerTokens(options);
  const authConfigured = acceptedTokens.length > 0;

  const allowedHosts = resolveAllowedHostnames({
    host,
    allowedHostnames: options.allowedHostnames,
  });

  const validateHost = hostHeaderValidation(allowedHosts);
  const validateOrigin = originValidation(allowedHosts);

  // Process-level singleton SessionEvidenceOverlay owned OUTSIDE createMcpHandler
  const evidenceOverlay = options.evidenceOverlay ?? new SessionEvidenceOverlay();

  const mcpHandler = createMcpHandler(
    (reqCtx) =>
      createLegalMcpServer({
        ...options,
        evidenceOverlay,
        sessionIdentity: deriveHttpSessionIdentity(reqCtx.requestInfo, {
          authConfigured,
          bindHost: host,
        }),
      }),
    {
      onerror: (err) => {
        process.stderr.write(`[global-legal-mcp:http] MCP error: ${err.message}\n`);
      },
    },
  );

  const nodeMcpHandler = toNodeHandler(mcpHandler, {
    onerror: (err) => {
      process.stderr.write(
        `[global-legal-mcp:http] Adapter error: ${err.message}\n`,
      );
    },
  });

  const server = http.createServer((req, res) => {
    const reqUrl = new URL(req.url ?? "/", `http://${host}`);

    if (reqUrl.pathname === "/health" && requestMethod(req) === "GET") {
      sendJson(res, 200, {
        status: "ok",
        server: LEGAL_MCP_SERVER_NAME,
        version: LEGAL_MCP_SERVER_VERSION,
        mcp_path: mcpPath,
        auth_required: authConfigured,
      });
      return;
    }

    if (reqUrl.pathname !== mcpPath) {
      sendJson(res, 404, {
        error: "not_found",
        message: `MCP endpoint is mounted at ${mcpPath}`,
      });
      return;
    }

    if (!validateHost(req, res)) return;
    if (!validateOrigin(req, res)) return;

    if (authConfigured && !verifyBearerTokenReq(req, acceptedTokens)) {
      sendJson(
        res,
        401,
        {
          error: "unauthorized",
          message: "Valid Bearer token required.",
        },
        { "www-authenticate": 'Bearer realm="global-legal-mcp"' },
      );
      return;
    }

    void nodeMcpHandler(req, res);
  });

  await new Promise<void>((resolve, reject) => {
    server.once("error", reject);
    server.listen(requestedPort, host, () => {
      server.off("error", reject);
      resolve();
    });
  });

  const address = server.address() as AddressInfo;
  const boundPort = address.port;
  const displayHost = host.includes(":") && !host.startsWith("[") ? `[${host}]` : host;
  const baseUrl = `http://${displayHost}:${boundPort}`;

  return {
    url: `${baseUrl}${mcpPath}`,
    healthUrl: `${baseUrl}/health`,
    host,
    port: boundPort,
    path: mcpPath,
    allowedHostnames: allowedHosts,
    evidenceOverlay,
    close: async () => {
      await mcpHandler.close();
      await new Promise<void>((resolve, reject) => {
        server.close((err) => {
          if (err) reject(err);
          else resolve();
        });
        server.closeAllConnections?.();
      });
    },
  };
}

function requestMethod(req: IncomingMessage): string {
  return (req.method ?? "GET").toUpperCase();
}
