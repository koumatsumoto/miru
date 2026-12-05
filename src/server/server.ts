import {
  isRecord,
  viewerRequestByteLimit,
  type LineLocation,
  type ViewerOutput,
} from "../shared/viewer-api.js";
import { createServer, type IncomingMessage, type ServerResponse } from "node:http";
import { createHmac, randomBytes, timingSafeEqual } from "node:crypto";
import { readFile, readdir } from "node:fs/promises";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { builtHtmlAssetReferences, isWebAssetPath } from "./web-asset-path.js";
import { missingPath } from "./node-errors.js";
import { UserError } from "./workspace.js";
import { createViewerOperation, type ViewerOptions } from "./viewer-operations.js";
export interface WebAssets {
  readonly index: string;
  readonly assets: ReadonlyMap<string, Buffer>;
}

export interface ServerOptions extends ViewerOptions {
  port?: number;
  // Daemon-private persistent secret; only a domain-separated bearer leaves the server.
  authToken?: string;
  redeemGrant?: (
    grant: string,
  ) => { target?: string; diff: boolean; location?: LineLocation } | undefined;
  webRoot?: string;
  loadedAssets?: WebAssets;
  onActivity?: () => void;
}

const incompleteBundleNotice =
  "表示用ファイルが不完全です。ソース版は再ビルドし、配布版は再インストールしてください。";

function reportMissingBundleFile(error: unknown): never {
  if (missingPath(error)) throw new Error(incompleteBundleNotice);
  throw error;
}

export async function loadWebAssets(
  webRoot = fileURLToPath(new URL("./web/", import.meta.url)),
): Promise<WebAssets> {
  const assets = new Map<string, Buffer>();
  const index = await readFile(path.join(webRoot, "index.html"), "utf8").catch(
    reportMissingBundleFile,
  );
  if (index.split("__EV_SESSION__").length !== 2) throw new Error(incompleteBundleNotice);
  async function walk(directory: string, prefix: string): Promise<void> {
    for (const entry of await readdir(directory, { withFileTypes: true })) {
      if (!isWebAssetPath(entry.name)) continue;
      const filename = path.join(directory, entry.name);
      const url = `${prefix}/${entry.name}`;
      if (entry.isDirectory()) await walk(filename, url);
      else if (entry.isFile()) assets.set(url, await readFile(filename));
    }
  }
  await walk(path.join(webRoot, "assets"), "/assets").catch(reportMissingBundleFile);
  for (const reference of builtHtmlAssetReferences(index)) {
    if (!assets.get(reference)?.length) throw new Error(incompleteBundleNotice);
  }
  return { index, assets };
}

export async function startServer(options: ServerOptions = {}) {
  const secret = options.authToken ?? randomBytes(32).toString("hex");
  if (!/^[a-f0-9]{64}$/u.test(secret)) throw new Error("Invalid Miru session credential.");
  const derive = (purpose: string) =>
    createHmac("sha256", Buffer.from(secret, "hex")).update(purpose).digest();
  const apiKey = derive("miru-api-v1");
  const token = apiKey.toString("hex");
  const operation = createViewerOperation(options, derive("miru-file-ids-v1"));
  const { assets, index: template } =
    options.loadedAssets ?? (await loadWebAssets(options.webRoot));
  // The public, fixed-origin resident shell never contains a launch path, grant
  // or API credential. The temporary, loopback-only foreground viewer retains
  // its own independent bootstrap for direct invocation and testing.
  const index = template.replace("__EV_SESSION__", options.authToken === undefined ? token : "");
  let origin = "";
  let pending = 0;
  const server = createServer((request, response) => {
    const headers = {
      "Cache-Control": "no-store",
      "X-Content-Type-Options": "nosniff",
      "X-Frame-Options": "DENY",
      "Referrer-Policy": "no-referrer",
      "Cross-Origin-Resource-Policy": "same-origin",
      "Content-Security-Policy":
        "default-src 'none'; script-src 'self'; worker-src 'self'; style-src 'self' 'unsafe-inline'; img-src 'self' data: blob:; connect-src 'self'; frame-src 'self' blob:; object-src 'none'; base-uri 'none'; form-action 'none'; frame-ancestors 'none'",
    };
    for (const [key, value] of Object.entries(headers)) response.setHeader(key, value);
    const reject = (status: number) => {
      response.writeHead(status, { "Content-Type": "text/plain; charset=utf-8" });
      response.end("このリクエストは拒否されました。");
    };
    const allowedHost = new URL(origin).host;
    if (
      request.headers.host !== allowedHost ||
      (request.headers.origin && request.headers.origin !== origin) ||
      request.headers["sec-fetch-site"] === "cross-site"
    )
      return reject(403);
    if (request.url === "/api" && request.method !== "POST") return reject(405);
    if (request.url === "/api" && request.method === "POST") {
      const supplied = request.headers["x-ev-session"];
      if (
        request.headers.origin !== origin ||
        typeof supplied !== "string" ||
        !/^[a-f0-9]{64}$/u.test(supplied) ||
        !/^application\/json(?:;|$)/iu.test(request.headers["content-type"] ?? "")
      )
        return reject(403);
      const authenticated = timingSafeEqual(Buffer.from(supplied, "hex"), apiKey);
      if (!authenticated && !options.redeemGrant) return reject(403);
      if (pending >= 32) return reject(429);
      pending++;
      // Scopes and selections are request-local. A slow search in one tab
      // need not queue a read/selection in another tab.
      void (async () => {
        try {
          const body = await readBody(request);
          const { op } = body;
          if (op === "connect") {
            const launch = options.authToken && options.redeemGrant?.(supplied);
            if (!launch) return reject(403);
            const result: ViewerOutput<"connect"> = {
              token,
              diff: launch.diff,
              ...(launch.target !== undefined && { target: launch.target }),
              ...(launch.location && { location: launch.location }),
            };
            return json(response, 200, result);
          }
          if (!authenticated) return reject(403);
          options.onActivity?.();
          const control =
            op === "search" ||
            op === "content-search" ||
            op === "list" ||
            op === "list-batch" ||
            op === "tree-git" ||
            op === "tree-search" ||
            op === "diff-stages" ||
            op === "diff" ||
            op === "read" ||
            op === "resource"
              ? new AbortController()
              : undefined;
          if (control) {
            if (response.destroyed) return;
            response.once("close", () => control.abort());
          }
          const result = await operation(body, control?.signal);
          if (!response.destroyed) json(response, 200, result);
        } catch (error) {
          if (response.destroyed) return;
          if (!authenticated) return reject(403);
          json(response, error instanceof UserError ? 400 : 422, {
            error:
              error instanceof UserError
                ? error.message
                : "この項目を読み込めません。アクセス権を確認し、ページを再読み込みしてください。",
          });
        } finally {
          pending--;
        }
      })();
      return;
    }
    if (request.method !== "GET") return reject(405);
    if (request.url === "/") {
      options.onActivity?.();
      response.writeHead(200, { "Content-Type": "text/html; charset=utf-8" });
      response.end(index);
      return;
    }
    const assetPath = request.url ?? "";
    const asset = assets.get(assetPath);
    if (!asset) return reject(404);
    const type =
      assetPath.endsWith(".js") || assetPath.endsWith(".mjs")
        ? "text/javascript"
        : assetPath.endsWith(".css")
          ? "text/css"
          : assetPath.endsWith(".wasm")
            ? "application/wasm"
            : assetPath.endsWith(".svg")
              ? "image/svg+xml"
              : "application/octet-stream";
    response.writeHead(200, { "Content-Type": type });
    response.end(asset);
  });
  server.requestTimeout = 10000;
  server.headersTimeout = 10000;
  server.maxRequestsPerSocket = 1000;
  await new Promise<void>((resolve, reject) => {
    server.once("error", reject);
    server.listen(options.port ?? 0, "127.0.0.1", () => {
      server.off("error", reject);
      resolve();
    });
  });
  const address = server.address();
  if (!address || typeof address === "string") throw new Error("Could not bind loopback.");
  origin = `http://${options.authToken === undefined ? "localhost" : "127.0.0.1"}:${address.port}`;
  return {
    url: origin,
    close: () =>
      new Promise<void>((resolve, reject) => {
        server.close((error) => (error ? reject(error) : resolve()));
        server.closeAllConnections();
      }),
  };
}
async function readBody(request: IncomingMessage): Promise<Record<string, unknown>> {
  const chunks: Buffer[] = [];
  let bytes = 0;
  for await (const chunk of request) {
    bytes += chunk.length;
    if (bytes > viewerRequestByteLimit) throw new UserError("リクエストが大きすぎます。");
    chunks.push(chunk);
  }
  let value: unknown;
  try {
    // Keep a literal replacement character distinct from malformed input bytes.
    // Preserve any BOM for JSON.parse, as the existing JSON syntax contract does.
    const text = new TextDecoder("utf-8", { fatal: true, ignoreBOM: true }).decode(
      Buffer.concat(chunks),
    );
    value = JSON.parse(text);
  } catch {
    throw new UserError("JSON形式が不正です。");
  }
  if (!isRecord(value)) throw new UserError("リクエストが不正です。");
  return value;
}
function json(response: ServerResponse, status: number, data: unknown) {
  response.writeHead(status, { "Content-Type": "application/json; charset=utf-8" });
  response.end(JSON.stringify(data));
}
