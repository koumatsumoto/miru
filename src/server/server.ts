import { isRecord, viewerRequestByteLimit, type ViewerOutput } from "../shared/viewer-api.js";
import { createServer, type IncomingMessage, type ServerResponse } from "node:http";
import { createHmac, randomBytes, timingSafeEqual } from "node:crypto";
import { readFile, readdir, realpath } from "node:fs/promises";
import path from "node:path";
import { setTimeout as delay } from "node:timers/promises";
import { fileURLToPath } from "node:url";
import {
  builtViewerSessionMarker,
  hasBuiltViewerSessionMarker,
  inspectBuiltViewerHtml,
  isWebAssetPath,
} from "./web-asset-path.js";
import { missingPath } from "./node-errors.js";
import { UserError } from "./workspace.js";
import { createViewerOperation, type ViewerOptions } from "./viewer-operations.js";
export interface WebAssets {
  readonly index: string;
  readonly assets: ReadonlyMap<string, Buffer>;
}

type LaunchSelection = Pick<ViewerOptions, "target" | "diff" | "location">;

type ResidentHost = {
  // Daemon-private persistent secret; only a domain-separated bearer leaves the server.
  secret: string;
  redeemGrant: (grant: string) => (LaunchSelection & { diff: boolean }) | undefined;
};

export type ServerOptions = Omit<ViewerOptions, keyof LaunchSelection> & {
  port?: number;
  webRoot?: string;
  loadedAssets?: WebAssets;
} & (
    | (LaunchSelection & { resident?: never })
    | ({ resident: ResidentHost } & { [K in keyof LaunchSelection]?: never })
  );

const incompleteBundleNotice =
  "表示用ファイルが不完全です。ソース版は再ビルドし、配布版は再インストールしてください。";

function reportMissingBundleFile(error: unknown): never {
  if (missingPath(error)) throw new Error(incompleteBundleNotice);
  throw error;
}

export async function loadWebAssets(webRoot?: string): Promise<WebAssets> {
  // npm's POSIX bin aliases can remain symlinks in the module URL when Node
  // preserves the main path. Assets always live beside the physical bundle.
  const root =
    webRoot ??
    path.join(
      path.dirname(await realpath(fileURLToPath(import.meta.url)).catch(reportMissingBundleFile)),
      "web",
    );
  const assets = new Map<string, Buffer>();
  const index = await readFile(path.join(root, "index.html"), "utf8").catch(
    reportMissingBundleFile,
  );
  if (!hasBuiltViewerSessionMarker(index)) throw new Error(incompleteBundleNotice);
  const { assetReferences, hasJavaScriptEntry } = inspectBuiltViewerHtml(index);
  if (!hasJavaScriptEntry) throw new Error(incompleteBundleNotice);
  async function walk(directory: string, prefix: string): Promise<void> {
    for (const entry of await readdir(directory, { withFileTypes: true })) {
      if (!isWebAssetPath(entry.name)) continue;
      const filename = path.join(directory, entry.name);
      const url = `${prefix}/${entry.name}`;
      if (entry.isDirectory()) await walk(filename, url);
      else if (entry.isFile()) assets.set(url, await readFile(filename));
    }
  }
  await walk(path.join(root, "assets"), "/assets").catch(reportMissingBundleFile);
  for (const reference of assetReferences) {
    if (!assets.get(reference)?.length) throw new Error(incompleteBundleNotice);
  }
  return { index, assets };
}

export async function startServer(options: ServerOptions = {}) {
  const { resident } = options;
  const secret = resident?.secret ?? randomBytes(32).toString("hex");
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
  const index = template.replace(builtViewerSessionMarker, resident ? "" : token);
  let origin = "";
  let pending = 0;
  let draining = false;
  const foregroundWrites = resident ? undefined : new Set<Promise<unknown>>();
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
    const route = request.url ?? "";
    const method = route === "/api" ? "POST" : "GET";
    if (request.method !== method) {
      if (route !== "/api" && route !== "/" && !assets.has(route)) return reject(404);
      response.setHeader("Allow", method);
      return reject(405);
    }
    if (route === "/api") {
      const supplied = request.headers["x-ev-session"];
      if (
        request.headers.origin !== origin ||
        typeof supplied !== "string" ||
        !/^[a-f0-9]{64}$/u.test(supplied) ||
        !/^application\/json(?:;|$)/iu.test(request.headers["content-type"] ?? "")
      )
        return reject(403);
      const authenticated = timingSafeEqual(Buffer.from(supplied, "hex"), apiKey);
      if (!authenticated && !resident) return reject(403);
      if (pending >= 32) return reject(429);
      pending++;
      // Scopes and selections are request-local. A slow search in one tab
      // need not queue a read/selection in another tab.
      void (async () => {
        try {
          const body = await readBody(request);
          if (draining) return;
          const { op } = body;
          if (op === "connect") {
            const launch = resident?.redeemGrant(supplied);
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
          const control = new AbortController();
          const cancel = () => control.abort();
          if (response.destroyed) cancel();
          else response.once("close", cancel);
          const running = operation(body, control.signal);
          if (op === "set-theme" || op === "create-entry" || op === "delete-entry")
            foregroundWrites?.add(running);
          try {
            // The transport owns the lifetime. Only handlers that use the
            // signal can stop work; an accepted write is not interrupted.
            const result = await running;
            if (!response.destroyed) json(response, 200, result);
          } finally {
            foregroundWrites?.delete(running);
            response.off("close", cancel);
          }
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
    if (route === "/") {
      response.writeHead(200, { "Content-Type": "text/html; charset=utf-8" });
      response.end(index);
      return;
    }
    const asset = assets.get(route);
    if (!asset) return reject(404);
    const type =
      route.endsWith(".js") || route.endsWith(".mjs")
        ? "text/javascript"
        : route.endsWith(".css")
          ? "text/css"
          : route.endsWith(".wasm")
            ? "application/wasm"
            : route.endsWith(".svg")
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
  origin = `http://${resident ? "127.0.0.1" : "localhost"}:${address.port}`;
  return {
    url: origin,
    close: async (shutdown?: { writeGraceMs: number }) => {
      if (shutdown) draining = true;
      const disconnected = new Promise<void>((resolve, reject) => {
        server.close((error) => (error ? reject(error) : resolve()));
        server.closeAllConnections();
      });
      if (!shutdown || !foregroundWrites?.size) return disconnected;
      // The foreground CLI explicitly exits after closing its sockets. Give
      // already accepted filesystem changes time to settle, but not tab reads.
      const timer = new AbortController();
      try {
        const drained = Promise.allSettled(foregroundWrites).then((writes) =>
          writes.every((write) => write.status === "fulfilled"),
        );
        const deadline = delay(shutdown.writeGraceMs, false, { signal: timer.signal });
        const [complete] = await Promise.all([Promise.race([drained, deadline]), disconnected]);
        if (!complete)
          throw new Error(
            "終了前にファイルまたは設定の変更完了を確認できませんでした。再起動して結果を確認してください。",
          );
      } finally {
        timer.abort();
      }
    },
  };
}
async function readBody(request: IncomingMessage): Promise<Record<string, unknown>> {
  const chunks: Buffer[] = [];
  let bytes = 0;
  const input: AsyncIterable<unknown> = request;
  for await (const chunk of input) {
    if (!Buffer.isBuffer(chunk)) throw new UserError("リクエストが不正です。");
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
