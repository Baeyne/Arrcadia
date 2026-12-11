"use strict";

const crypto = require("node:crypto");
const fs = require("node:fs");
const http = require("node:http");
const path = require("node:path");
const { promisify } = require("node:util");

const scrypt = promisify(crypto.scrypt);
const root = __dirname;
const dataDir = process.env.DATA_DIR || path.join(root, "data");
const authFile = path.join(dataDir, "admin.json");
const connectionsFile = path.join(dataDir, "connections.enc");
const lockFile = path.join(dataDir, "setup.lock");
const port = Number(process.env.PORT || 8787);
const sessionLifetimeMs = 8 * 60 * 60 * 1000;
const maxBodyBytes = 32 * 1024;
const serviceInfo = {
  sonarr: { name: "Sonarr", credentialMode: "apiKey" },
  radarr: { name: "Radarr", credentialMode: "apiKey" },
  seerr: { name: "Seerr", credentialMode: "apiKey" },
  sabnzbd: { name: "SABnzbd", credentialMode: "apiKey" },
  qbittorrent: { name: "qBittorrent", credentialMode: "usernamePassword" },
  crafty: { name: "Crafty", credentialMode: "apiToken" }
};
const staticFiles = new Set(["index.html", "styles.css", "app.js"]);
const sessions = new Map();
const loginAttempts = new Map();

function getMasterKey() {
  const keyFile = process.env.ARRCADIA_MASTER_KEY_FILE || "";
  const configured = keyFile
    ? fs.readFileSync(keyFile, "utf8").trim()
    : process.env.ARRCADIA_MASTER_KEY || "";
  if (!/^[a-f0-9]{64}$/i.test(configured)) {
    throw new Error("Provide a 64-character hexadecimal key using ARRCADIA_MASTER_KEY or ARRCADIA_MASTER_KEY_FILE.");
  }
  return Buffer.from(configured, "hex");
}

const masterKey = getMasterKey();
fs.mkdirSync(dataDir, { recursive: true, mode: 0o700 });
try { fs.chmodSync(dataDir, 0o700); } catch {}

class HttpError extends Error {
  constructor(status, message) {
    super(message);
    this.status = status;
  }
}

function sendJson(response, status, data, extraHeaders = {}) {
  const body = JSON.stringify(data);
  response.writeHead(status, {
    "Content-Type": "application/json; charset=utf-8",
    "Content-Length": Buffer.byteLength(body),
    "Cache-Control": "no-store",
    ...extraHeaders
  });
  response.end(body);
}

function setSecurityHeaders(response) {
  response.setHeader("X-Content-Type-Options", "nosniff");
  response.setHeader("X-Frame-Options", "DENY");
  response.setHeader("Referrer-Policy", "no-referrer");
  response.setHeader("Permissions-Policy", "camera=(), microphone=(), geolocation=()");
  response.setHeader("Content-Security-Policy", "default-src 'self'; script-src 'self'; style-src 'self' 'unsafe-inline' https://fonts.googleapis.com; font-src 'self' https://fonts.gstatic.com; img-src 'self' data:; connect-src 'self'; object-src 'none'; base-uri 'self'; frame-ancestors 'none'");
}

function parseCookies(header = "") {
  return Object.fromEntries(header.split(";").map((part) => {
    const index = part.indexOf("=");
    return index < 0 ? ["", ""] : [part.slice(0, index).trim(), decodeURIComponent(part.slice(index + 1).trim())];
  }).filter(([key]) => key));
}

function sessionFor(request) {
  const token = parseCookies(request.headers.cookie).arrcadia_session;
  if (!token) return null;
  const expiresAt = sessions.get(token);
  if (!expiresAt || expiresAt <= Date.now()) {
    sessions.delete(token);
    return null;
  }
  return token;
}

function requireSession(request) {
  if (!sessionFor(request)) throw new HttpError(401, "Please sign in again.");
}

function requireSameOrigin(request) {
  const origin = request.headers.origin;
  if (!origin) throw new HttpError(403, "Origin header required.");
  let parsedOrigin;
  try { parsedOrigin = new URL(origin); } catch { throw new HttpError(403, "Invalid request origin."); }
  const forwardedHost = String(request.headers["x-forwarded-host"] || "").split(",")[0].trim();
  const acceptedHosts = [request.headers.host, forwardedHost].filter(Boolean);
  if (!["http:", "https:"].includes(parsedOrigin.protocol) || !acceptedHosts.includes(parsedOrigin.host)) {
    throw new HttpError(403, "Cross-origin request rejected.");
  }
}

async function readJson(request) {
  let size = 0;
  const chunks = [];
  for await (const chunk of request) {
    size += chunk.length;
    if (size > maxBodyBytes) throw new HttpError(413, "Request body too large.");
    chunks.push(chunk);
  }
  try {
    const body = JSON.parse(Buffer.concat(chunks).toString("utf8"));
    if (!body || typeof body !== "object" || Array.isArray(body)) throw new Error("Expected an object.");
    return body;
  }
  catch { throw new HttpError(400, "Invalid JSON request."); }
}

function readAuth() {
  try { return JSON.parse(fs.readFileSync(authFile, "utf8")); }
  catch (error) {
    if (error.code === "ENOENT") return null;
    throw error;
  }
}

function readConnections() {
  let envelope;
  try { envelope = JSON.parse(fs.readFileSync(connectionsFile, "utf8")); }
  catch (error) {
    if (error.code === "ENOENT") return {};
    throw new Error("Unable to read encrypted service connections.");
  }
  try {
    const decipher = crypto.createDecipheriv("aes-256-gcm", masterKey, Buffer.from(envelope.iv, "hex"));
    decipher.setAuthTag(Buffer.from(envelope.tag, "hex"));
    const plaintext = Buffer.concat([
      decipher.update(Buffer.from(envelope.data, "hex")),
      decipher.final()
    ]).toString("utf8");
    const parsed = JSON.parse(plaintext);
    if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) throw new Error("Invalid encrypted data.");
    return parsed;
  } catch {
    throw new Error("Unable to decrypt service connections. Check the master key and data volume.");
  }
}

function writeConnections(connections) {
  const iv = crypto.randomBytes(12);
  const cipher = crypto.createCipheriv("aes-256-gcm", masterKey, iv);
  const ciphertext = Buffer.concat([
    cipher.update(JSON.stringify(connections), "utf8"),
    cipher.final()
  ]);
  const envelope = JSON.stringify({
    version: 1,
    iv: iv.toString("hex"),
    tag: cipher.getAuthTag().toString("hex"),
    data: ciphertext.toString("hex")
  });
  const temporary = `${connectionsFile}.${crypto.randomBytes(8).toString("hex")}.tmp`;
  fs.writeFileSync(temporary, envelope, { mode: 0o600, flag: "wx" });
  fs.renameSync(temporary, connectionsFile);
  fs.chmodSync(connectionsFile, 0o600);
}

function validateServiceUrl(value) {
  if (typeof value !== "string" || value.length > 2048) throw new HttpError(400, "Enter a valid service URL.");
  let url;
  try { url = new URL(value); } catch { throw new HttpError(400, "Enter a valid service URL."); }
  if (!["http:", "https:"].includes(url.protocol) || url.username || url.password || url.search || url.hash) {
    throw new HttpError(400, "Use an HTTP(S) URL without embedded credentials, query parameters, or fragments.");
  }
  return url.toString().replace(/\/+$/, "");
}

function publicConnections(connections) {
  return Object.entries(serviceInfo).map(([id, info]) => {
    const current = connections[id] || {};
    const credentials = current.credentials || {};
    const hasCredentials = info.credentialMode === "usernamePassword"
      ? Boolean(credentials.username && credentials.password)
      : Boolean(credentials.secret);
    return {
      id,
      name: info.name,
      credentialMode: info.credentialMode,
      url: current.url || "",
      configured: Boolean(current.url && hasCredentials)
    };
  });
}

function getLoginAttemptState(ip) {
  const now = Date.now();
  const entry = loginAttempts.get(ip);
  if (!entry || entry.resetAt <= now) return { count: 0, resetAt: now + 15 * 60 * 1000 };
  return entry;
}

async function verifyPassword(password, record) {
  const candidate = await scrypt(password, Buffer.from(record.salt, "hex"), 64);
  const expected = Buffer.from(record.hash, "hex");
  return candidate.length === expected.length && crypto.timingSafeEqual(candidate, expected);
}

function makeSessionCookie(token, maxAge) {
  return `arrcadia_session=${encodeURIComponent(token)}; Path=/; HttpOnly; Secure; SameSite=Strict; Max-Age=${maxAge}`;
}

async function testService(id, entry) {
  if (!entry || !entry.url || !entry.credentials) throw new HttpError(400, "Save this service URL and credentials before testing.");
  try {
    const base = new URL(`${entry.url}/`);
    const timeout = AbortSignal.timeout(8000);
    let response;
    if (id === "sonarr" || id === "radarr") {
      if (!entry.credentials.secret) throw new HttpError(400, "Save an API key before testing.");
      const endpoint = new URL("api/v3/system/status", base);
      endpoint.searchParams.set("apikey", entry.credentials.secret);
      response = await fetch(endpoint, { signal: timeout, redirect: "manual" });
    } else if (id === "sabnzbd") {
      if (!entry.credentials.secret) throw new HttpError(400, "Save an API key before testing.");
      const endpoint = new URL("api", base);
      endpoint.searchParams.set("mode", "version");
      endpoint.searchParams.set("output", "json");
      endpoint.searchParams.set("apikey", entry.credentials.secret);
      response = await fetch(endpoint, { signal: timeout, redirect: "manual" });
    } else if (id === "seerr") {
      if (!entry.credentials.secret) throw new HttpError(400, "Save an API key before testing.");
      response = await fetch(new URL("api/v1/status", base), {
        headers: { "X-Api-Key": entry.credentials.secret },
        signal: timeout,
        redirect: "manual"
      });
    } else if (id === "qbittorrent") {
      if (!entry.credentials.username || !entry.credentials.password) throw new HttpError(400, "Save the qBittorrent username and password before testing.");
      const body = new URLSearchParams({ username: entry.credentials.username, password: entry.credentials.password });
      response = await fetch(new URL("api/v2/auth/login", base), {
        method: "POST",
        headers: { "Content-Type": "application/x-www-form-urlencoded" },
        body,
        signal: timeout,
        redirect: "manual"
      });
      if (response.ok && (await response.text()).trim() !== "Ok.") throw new HttpError(502, "qBittorrent rejected the login. Check its Web UI credentials.");
    } else if (id === "crafty") {
      if (!entry.credentials.secret) throw new HttpError(400, "Save an API token before testing.");
      response = await fetch(new URL("api/v2/servers", base), {
        headers: { Authorization: `Bearer ${entry.credentials.secret}` },
        signal: timeout,
        redirect: "manual"
      });
    } else {
      throw new HttpError(404, "Unknown service.");
    }
    if (!response.ok) throw new HttpError(502, `Service test failed (HTTP ${response.status}). Check the URL and credentials.`);
    return { ok: true, message: `${serviceInfo[id].name} responded successfully.` };
  } catch (error) {
    if (error instanceof HttpError) throw error;
    throw new HttpError(502, "Could not reach the service. Check the URL and that it is reachable from the Docker container.");
  }
}

const mimeTypes = {
  ".css": "text/css; charset=utf-8",
  ".html": "text/html; charset=utf-8",
  ".js": "text/javascript; charset=utf-8",
  ".json": "application/json; charset=utf-8",
  ".svg": "image/svg+xml"
};

async function handleApi(request, response, url) {
  const pathname = url.pathname;
  if (pathname === "/api/health" && request.method === "GET") return sendJson(response, 200, { ok: true });

  if (pathname === "/api/session" && request.method === "GET") {
    return sendJson(response, 200, { setupRequired: !readAuth(), authenticated: Boolean(sessionFor(request)) });
  }

  if (pathname === "/api/setup" && request.method === "POST") {
    requireSameOrigin(request);
    if (readAuth()) throw new HttpError(409, "Initial setup is already complete.");
    const body = await readJson(request);
    if (typeof body.password !== "string" || body.password.length < 14 || body.password.length > 1024) {
      throw new HttpError(400, "Choose a password with at least 14 characters.");
    }
    let lock;
    try { lock = fs.openSync(lockFile, "wx", 0o600); }
    catch { throw new HttpError(409, "Initial setup is already in progress or complete."); }
    try {
      if (readAuth()) throw new HttpError(409, "Initial setup is already complete.");
      const salt = crypto.randomBytes(16);
      const hash = await scrypt(body.password, salt, 64);
      fs.writeFileSync(authFile, JSON.stringify({ salt: salt.toString("hex"), hash: hash.toString("hex") }), { mode: 0o600, flag: "wx" });
      sessions.clear();
      const token = crypto.randomBytes(32).toString("base64url");
      sessions.set(token, Date.now() + sessionLifetimeMs);
      return sendJson(response, 201, { ok: true }, { "Set-Cookie": makeSessionCookie(token, sessionLifetimeMs / 1000) });
    } finally {
      fs.closeSync(lock);
      try { fs.unlinkSync(lockFile); } catch {}
    }
  }

  if (pathname === "/api/login" && request.method === "POST") {
    requireSameOrigin(request);
    const ip = request.socket.remoteAddress || "unknown";
    const attempts = getLoginAttemptState(ip);
    if (attempts.count >= 10) throw new HttpError(429, "Too many sign-in attempts. Try again later.");
    const body = await readJson(request);
    const auth = readAuth();
    if (!auth) throw new HttpError(409, "Complete initial setup first.");
    const valid = typeof body.password === "string" && await verifyPassword(body.password, auth);
    if (!valid) {
      attempts.count += 1;
      loginAttempts.set(ip, attempts);
      throw new HttpError(401, "Incorrect password.");
    }
    loginAttempts.delete(ip);
    const token = crypto.randomBytes(32).toString("base64url");
    sessions.set(token, Date.now() + sessionLifetimeMs);
    return sendJson(response, 200, { ok: true }, { "Set-Cookie": makeSessionCookie(token, sessionLifetimeMs / 1000) });
  }

  if (pathname === "/api/logout" && request.method === "POST") {
    requireSameOrigin(request);
    const token = sessionFor(request);
    if (token) sessions.delete(token);
    return sendJson(response, 200, { ok: true }, { "Set-Cookie": makeSessionCookie("", 0) });
  }

  if (!pathname.startsWith("/api/")) throw new HttpError(404, "Not found.");
  requireSession(request);

  if (pathname === "/api/services" && request.method === "GET") {
    return sendJson(response, 200, { services: publicConnections(readConnections()) });
  }

  const serviceRoute = pathname.match(/^\/api\/services\/([a-z]+)(?:\/(test))?$/);
  if (serviceRoute) {
    const [, id, action] = serviceRoute;
    if (!serviceInfo[id]) throw new HttpError(404, "Unknown service.");
    if (request.method === "PUT" && !action) {
      requireSameOrigin(request);
      const body = await readJson(request);
      const urlValue = validateServiceUrl(body.url);
      const connections = readConnections();
      const current = connections[id] || {};
      let credentials;
      if (serviceInfo[id].credentialMode === "usernamePassword") {
        const username = typeof body.username === "string" ? body.username.trim() : "";
        const password = typeof body.password === "string" ? body.password : "";
        credentials = username && password ? { username, password } : current.credentials;
        if (Boolean(username) !== Boolean(password)) throw new HttpError(400, "Enter both qBittorrent username and password.");
      } else {
        const secret = typeof body.secret === "string" ? body.secret : "";
        credentials = secret ? { secret } : current.credentials;
      }
      if (!credentials) throw new HttpError(400, "Enter service credentials before saving.");
      connections[id] = { url: urlValue, credentials };
      writeConnections(connections);
      return sendJson(response, 200, { ok: true });
    }
    if (request.method === "DELETE" && !action) {
      requireSameOrigin(request);
      const connections = readConnections();
      delete connections[id];
      writeConnections(connections);
      return sendJson(response, 200, { ok: true });
    }
    if (request.method === "POST" && action === "test") {
      requireSameOrigin(request);
      const connections = readConnections();
      return sendJson(response, 200, await testService(id, connections[id]));
    }
  }

  throw new HttpError(404, "Not found.");
}

async function handle(request, response) {
  setSecurityHeaders(response);
  const url = new URL(request.url, `http://${request.headers.host || "localhost"}`);
  try {
    if (url.pathname.startsWith("/api/")) return await handleApi(request, response, url);
    if (request.method !== "GET" && request.method !== "HEAD") throw new HttpError(405, "Method not allowed.");
    const decodedPath = decodeURIComponent(url.pathname);
    const relativePath = decodedPath === "/" ? "index.html" : decodedPath.replace(/^\/+/, "");
    if (!staticFiles.has(relativePath)) throw new HttpError(404, "Not found.");
    const filePath = path.resolve(root, relativePath);
    if (!filePath.startsWith(`${root}${path.sep}`)) throw new HttpError(404, "Not found.");
    const stat = fs.statSync(filePath);
    if (!stat.isFile()) throw new HttpError(404, "Not found.");
    response.writeHead(200, {
      "Content-Type": mimeTypes[path.extname(filePath)] || "application/octet-stream",
      "Content-Length": stat.size,
      "Cache-Control": filePath.endsWith(".html") ? "no-cache" : "public, max-age=3600"
    });
    if (request.method === "HEAD") return response.end();
    fs.createReadStream(filePath).pipe(response);
  } catch (error) {
    if (response.headersSent) return response.destroy();
    const status = error instanceof HttpError ? error.status : 500;
    const message = error instanceof HttpError ? error.message : "The server could not complete the request.";
    if (!(error instanceof HttpError)) console.error("Request failed:", error.message);
    sendJson(response, status, { error: message });
  }
}

const server = http.createServer((request, response) => {
  handle(request, response).catch((error) => {
    if (!response.headersSent) sendJson(response, 500, { error: "The server could not complete the request." });
    console.error("Unhandled request error:", error.message);
  });
});

server.listen(port, "0.0.0.0", () => {
  console.log(`Arrcadia listening on port ${port}.`);
});
