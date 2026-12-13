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
const libraryDefaultsFile = path.join(dataDir, "library-defaults.json");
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
  truenas: { name: "TrueNAS", credentialMode: "usernameApiKey" }
};
const staticFiles = new Set(["index.html", "styles.css", "app.js"]);
const sessions = new Map();
const loginAttempts = new Map();
const requestMetadataCache = new Map();
let downloadMetadata = { library: [], requests: [] };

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
  const session = sessions.get(token);
  if (!session || session.expiresAt <= Date.now()) {
    sessions.delete(token);
    return null;
  }
  const user = readUsers().find((item) => item.id === session.userId);
  if (!user) {
    sessions.delete(token);
    return null;
  }
  return { token, user: publicUser(user) };
}

function requireSession(request) {
  const session = sessionFor(request);
  if (!session) throw new HttpError(401, "Please sign in again.");
  return session.user;
}

function requireRole(request, roles) {
  const user = requireSession(request);
  if (!roles.includes(user.role)) throw new HttpError(403, "You do not have permission to do that.");
  return user;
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

function readUsers() {
  const stored = readAuth();
  if (!stored) return [];
  if (Array.isArray(stored.users)) return stored.users;
  if (typeof stored.salt === "string" && typeof stored.hash === "string") {
    return [{
      id: "legacy-admin",
      username: "admin",
      displayName: "Admin",
      role: "admin",
      salt: stored.salt,
      hash: stored.hash,
      createdAt: ""
    }];
  }
  throw new Error("Unable to read user accounts.");
}

function publicUser(user) {
  return {
    id: user.id,
    username: user.username,
    displayName: user.displayName,
    role: user.role,
    createdAt: user.createdAt || ""
  };
}

function writeUsers(users) {
  const temporary = `${authFile}.${crypto.randomBytes(8).toString("hex")}.tmp`;
  fs.writeFileSync(temporary, JSON.stringify({ version: 2, users }), { mode: 0o600, flag: "wx" });
  fs.renameSync(temporary, authFile);
  fs.chmodSync(authFile, 0o600);
}

function validateUsername(value) {
  if (typeof value !== "string" || !/^[a-zA-Z0-9._-]{3,32}$/.test(value)) {
    throw new HttpError(400, "Usernames must be 3–32 letters, numbers, dots, underscores, or hyphens.");
  }
  return value.toLowerCase();
}

function validateRole(value) {
  if (typeof value !== "string" || !["admin", "moderator", "viewer"].includes(value)) {
    throw new HttpError(400, "Choose Admin, Moderator, or Viewer.");
  }
  return value;
}

function validatePassword(value) {
  if (typeof value !== "string" || value.length < 14 || value.length > 1024) {
    throw new HttpError(400, "Choose a password with at least 14 characters.");
  }
}

async function passwordRecord(password) {
  const salt = crypto.randomBytes(16);
  const hash = await scrypt(password, salt, 64);
  return { salt: salt.toString("hex"), hash: hash.toString("hex") };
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

function readLibraryDefaults() {
  try { return JSON.parse(fs.readFileSync(libraryDefaultsFile, "utf8")); }
  catch (error) {
    if (error.code === "ENOENT") return {};
    throw new Error("Unable to read library defaults.");
  }
}

function writeLibraryDefaults(defaults) {
  const temporary = `${libraryDefaultsFile}.${crypto.randomBytes(8).toString("hex")}.tmp`;
  fs.writeFileSync(temporary, JSON.stringify(defaults), { mode: 0o600, flag: "wx" });
  fs.renameSync(temporary, libraryDefaultsFile);
  fs.chmodSync(libraryDefaultsFile, 0o600);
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
      : info.credentialMode === "usernameApiKey"
        ? Boolean(credentials.username && credentials.secret)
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

async function validateQbittorrentLogin(response) {
  if (response.status === 204) return;
  if (response.status === 200 && (await response.text()).trim() === "Ok.") return;
  throw new HttpError(502, "qBittorrent rejected the login. Check its Web UI credentials.");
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
      if (response.ok) await validateQbittorrentLogin(response);
    } else if (id === "truenas") {
      if (!entry.credentials.username || !entry.credentials.secret) throw new HttpError(400, "Save the TrueNAS username and API key before testing.");
      await truenasStorageData(entry);
      return { ok: true, message: "TrueNAS responded successfully." };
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

function serviceUrl(entry, pathname) {
  return new URL(pathname.replace(/^\/+/, ""), `${entry.url.replace(/\/+$/, "")}/`);
}

function truenasRpc(entry, method, params) {
  return new Promise((resolve, reject) => {
    const endpoint = serviceUrl(entry, "api/current");
    endpoint.protocol = endpoint.protocol === "https:" ? "wss:" : "ws:";
    let socket;
    try {
      socket = new WebSocket(endpoint.toString());
    } catch {
      reject(new HttpError(502, "Could not open the TrueNAS API connection. Check its URL."));
      return;
    }

    let nextId = 0;
    let settled = false;
    const pending = new Map();
    const timeout = setTimeout(() => {
      finish(new HttpError(502, "TrueNAS API request timed out."));
    }, 10000);

    function finish(error, result) {
      if (settled) return;
      settled = true;
      clearTimeout(timeout);
      pending.clear();
      if (socket.readyState === 1) socket.close();
      if (error) reject(error);
      else resolve(result);
    }

    function call(methodName, callParams) {
      return new Promise((resolveCall, rejectCall) => {
        const id = ++nextId;
        pending.set(id, { resolve: resolveCall, reject: rejectCall });
        try {
          socket.send(JSON.stringify({ jsonrpc: "2.0", id, method: methodName, params: callParams }));
        } catch (error) {
          pending.delete(id);
          rejectCall(error);
        }
      });
    }

    socket.addEventListener("message", event => {
      let message;
      try {
        message = JSON.parse(String(event.data));
      } catch {
        finish(new HttpError(502, "TrueNAS returned an invalid API response."));
        return;
      }
      if (!message || !pending.has(message.id)) return;
      const request = pending.get(message.id);
      pending.delete(message.id);
      if (message.error) {
        const detail = typeof message.error.message === "string" ? message.error.message.trim() : "";
        request.reject(new HttpError(502, detail
          ? `TrueNAS API rejected the request: ${detail}`
          : "TrueNAS API rejected the request."));
      } else {
        request.resolve(message.result);
      }
    });

    socket.addEventListener("open", () => {
      (async () => {
        const auth = await call("auth.login_ex", [{
          mechanism: "API_KEY_PLAIN",
          username: entry.credentials.username,
          api_key: entry.credentials.secret
        }]);
        if (!auth || auth.response_type !== "SUCCESS") {
          throw new HttpError(502, "TrueNAS authentication failed. Check the username and API key.");
        }
        const result = await call(method, params);
        finish(null, result);
      })().catch(error => {
        finish(error instanceof HttpError
          ? error
          : new HttpError(502, "TrueNAS API request failed. Check the URL, credentials, and read permissions."));
      });
    }, { once: true });

    socket.addEventListener("error", () => {
      finish(new HttpError(502, "Could not reach TrueNAS. Check its URL and TLS certificate."));
    }, { once: true });
    socket.addEventListener("close", () => {
      if (!settled) finish(new HttpError(502, "TrueNAS closed the API connection."));
    }, { once: true });
  });
}

async function truenasStorageData(entry) {
  const pools = await truenasRpc(entry, "pool.query", [[["name", "=", "MainStorage"]]]);
  const pool = Array.isArray(pools)
    ? pools.find(item => item && item.name === "MainStorage")
    : null;
  const usedBytes = Number(pool && pool.allocated);
  const availableBytes = Number(pool && pool.free);
  const totalBytes = usedBytes + availableBytes;
  if (!pool || pool.allocated == null || pool.free == null ||
      !Number.isFinite(usedBytes) || usedBytes < 0 ||
      !Number.isFinite(availableBytes) || availableBytes < 0 ||
      !Number.isFinite(totalBytes) || totalBytes <= 0) {
    throw new HttpError(502, "TrueNAS returned invalid MainStorage capacity data.");
  }
  return {
    pool: "MainStorage",
    totalBytes,
    usedBytes,
    availableBytes,
    usedPercent: Math.min(100, Math.round(usedBytes / totalBytes * 1000) / 10)
  };
}

async function serviceResponse(id, entry, pathname, options = {}) {
  const endpoint = serviceUrl(entry, pathname);
  const headers = { ...(options.headers || {}) };
  if (id === "sonarr" || id === "radarr") {
    endpoint.searchParams.set("apikey", entry.credentials.secret);
  } else if (id === "seerr") {
    headers["X-Api-Key"] = entry.credentials.secret;
  }
  let response;
  try {
    response = await fetch(endpoint, {
      ...options,
      headers,
      signal: AbortSignal.timeout(10000),
      redirect: "manual"
    });
  } catch {
    throw new HttpError(502, `Could not reach ${serviceInfo[id].name}. Check its URL and that it is reachable from the Arrcadia container.`);
  }
  if (!response.ok) {
    throw new HttpError(502, `${serviceInfo[id].name} returned HTTP ${response.status}. Check its URL and credentials.`);
  }
  return response;
}

async function serviceJson(id, entry, pathname, options) {
  const response = await serviceResponse(id, entry, pathname, options);
  try { return await response.json(); }
  catch { throw new HttpError(502, `${serviceInfo[id].name} returned an invalid response.`); }
}

async function libraryOptions(serviceId, entry) {
  const resource = serviceId === "sonarr" ? "series" : "movie";
  const requests = [
    serviceJson(serviceId, entry, "api/v3/rootfolder"),
    serviceJson(serviceId, entry, "api/v3/qualityprofile")
  ];
  if (serviceId === "sonarr") requests.push(serviceJson(serviceId, entry, "api/v3/languageprofile"));
  const [folders, profiles, languages = []] = await Promise.all(requests);
  return {
    resource,
    rootFolders: listFrom(folders).map((item) => ({ path: String(item.path || "") })).filter((item) => item.path),
    qualityProfiles: listFrom(profiles).map((item) => ({ id: Number(item.id), name: String(item.name || "") }))
      .filter((item) => Number.isSafeInteger(item.id) && item.id > 0),
    languageProfiles: listFrom(languages).map((item) => ({ id: Number(item.id), name: String(item.name || "") }))
      .filter((item) => Number.isSafeInteger(item.id) && item.id > 0)
  };
}

function libraryCandidate(item, serviceId) {
  return {
    title: String(item.title || ""),
    year: Number(item.year) || null,
    tmdbId: Number(item.tmdbId) || null,
    tvdbId: Number(item.tvdbId) || null,
    titleSlug: String(item.titleSlug || ""),
    seriesType: String(item.seriesType || "standard"),
    seasons: Array.isArray(item.seasons)
      ? item.seasons.map((season) => ({
        seasonNumber: Number(season.seasonNumber),
        monitored: Number(season.seasonNumber) > 0
      })).filter((season) => Number.isSafeInteger(season.seasonNumber) && season.seasonNumber >= 0)
      : [],
    overview: String(item.overview || ""),
    source: serviceId
  };
}

async function searchLibrary(serviceId, entry, term) {
  if (typeof term !== "string" || !term.trim() || term.trim().length > 120) {
    throw new HttpError(400, "Enter a title to search for (up to 120 characters).");
  }
  const resource = serviceId === "sonarr" ? "series" : "movie";
  const result = await serviceJson(serviceId, entry, `api/v3/${resource}/lookup?term=${encodeURIComponent(term.trim())}`);
  return listFrom(result).map((item) => libraryCandidate(item, serviceId)).filter((item) => item.title);
}

async function addLibraryItem(serviceId, entry, body, user) {
  const isSeries = serviceId === "sonarr";
  const mediaIdName = isSeries ? "tvdbId" : "tmdbId";
  const mediaId = Number(body[mediaIdName]);
  const qualityProfileId = Number(body.qualityProfileId);
  const languageProfileId = Number(body.languageProfileId);
  if (!Number.isSafeInteger(mediaId) || mediaId <= 0 ||
      !Number.isSafeInteger(qualityProfileId) || qualityProfileId <= 0) {
    throw new HttpError(400, "Choose a title and quality profile.");
  }
  if (user.role === "moderator") {
    const defaults = readLibraryDefaults()[serviceId];
    if (!defaults) {
      throw new HttpError(409, `An Admin must set ${serviceInfo[serviceId].name} Root Folder and Quality Profile defaults before Moderators can add titles.`);
    }
    if (body.rootFolderPath !== defaults.rootFolderPath || qualityProfileId !== defaults.qualityProfileId) {
      throw new HttpError(403, "Moderators must use the Root Folder and Quality Profile selected by an Admin.");
    }
  }
  const options = await libraryOptions(serviceId, entry);
  if (!options.rootFolders.some((folder) => folder.path === body.rootFolderPath)) {
    throw new HttpError(400, "Choose a valid root folder.");
  }
  if (!options.qualityProfiles.some((profile) => profile.id === qualityProfileId)) {
    throw new HttpError(400, "Choose a valid quality profile.");
  }
  if (isSeries && !options.languageProfiles.some((profile) => profile.id === languageProfileId)) {
    throw new HttpError(400, "Choose a valid language profile.");
  }

  const lookup = isSeries ? `tvdb:${mediaId}` : `tmdb:${mediaId}`;
  const candidates = await searchLibrary(serviceId, entry, lookup);
  const candidate = candidates.find((item) => item[mediaIdName] === mediaId);
  if (!candidate) throw new HttpError(404, "That title could not be found in the service catalog.");

  const payload = isSeries
    ? {
      title: candidate.title,
      titleSlug: candidate.titleSlug,
      ...(candidate.year ? { year: candidate.year } : {}),
      tvdbId: candidate.tvdbId,
      ...(candidate.tmdbId ? { tmdbId: candidate.tmdbId } : {}),
      seriesType: candidate.seriesType,
      qualityProfileId,
      languageProfileId,
      rootFolderPath: body.rootFolderPath,
      seasonFolder: true,
      monitored: true,
      seasons: candidate.seasons,
      addOptions: { monitor: "all", searchForMissingEpisodes: true }
    }
    : {
      title: candidate.title,
      titleSlug: candidate.titleSlug,
      ...(candidate.year ? { year: candidate.year } : {}),
      tmdbId: candidate.tmdbId,
      qualityProfileId,
      rootFolderPath: body.rootFolderPath,
      monitored: true,
      minimumAvailability: "released",
      addOptions: { searchForMovie: true }
    };
  const resource = isSeries ? "series" : "movie";
  await serviceResponse(serviceId, entry, `api/v3/${resource}`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(payload)
  });
  return { ok: true, title: candidate.title };
}

async function removeLibraryItem(serviceId, entry, mediaId) {
  if (serviceId !== "radarr") {
    throw new HttpError(409, "Choose a series, season, or episode in Manage episodes.");
  }
  if (!Number.isSafeInteger(Number(mediaId)) || Number(mediaId) <= 0) {
    throw new HttpError(400, "Invalid library item ID.");
  }
  await serviceResponse("radarr", entry, `api/v3/movie/${mediaId}?deleteFiles=true&addImportExclusion=false`, {
    method: "DELETE"
  });
  return { ok: true };
}

async function sonarrEpisodes(entry, seriesId) {
  const result = await serviceJson("sonarr", entry, `api/v3/episode?seriesId=${seriesId}`);
  return listFrom(result).map((episode) => ({
    id: Number(episode.id),
    seriesId: Number(episode.seriesId || seriesId),
    seasonNumber: Number(episode.seasonNumber),
    episodeNumber: Number(episode.episodeNumber),
    title: String(episode.title || "Untitled episode"),
    airDate: String(episode.airDate || ""),
    airDateUtc: String(episode.airDateUtc || ""),
    overview: String(episode.overview || ""),
    runtime: Number(episode.runtime) || 0,
    episodeFileId: Number(episode.episodeFileId) || 0,
    hasFile: Boolean(episode.hasFile || Number(episode.episodeFileId) > 0),
    monitored: Boolean(episode.monitored)
  })).filter((episode) =>
    Number.isSafeInteger(episode.id) && episode.id > 0 &&
    episode.seriesId === seriesId &&
    Number.isSafeInteger(episode.seasonNumber) && episode.seasonNumber >= 0 &&
    Number.isSafeInteger(episode.episodeNumber) && episode.episodeNumber >= 0);
}

function selectSonarrEpisodes(episodes, body) {
  if (body.scope === "series") return episodes;
  if (body.scope === "season") {
    const seasonNumber = Number(body.seasonNumber);
    if (!Number.isSafeInteger(seasonNumber) || seasonNumber < 0) {
      throw new HttpError(400, "Choose a valid season.");
    }
    const selected = episodes.filter((episode) => episode.seasonNumber === seasonNumber);
    if (!selected.length) throw new HttpError(404, "No episodes found for that season.");
    return selected;
  }
  if (body.scope === "episode") {
    const episodeId = Number(body.episodeId);
    if (!Number.isSafeInteger(episodeId) || episodeId <= 0) {
      throw new HttpError(400, "Choose a valid episode.");
    }
    const selected = episodes.filter((episode) => episode.id === episodeId);
    if (!selected.length) throw new HttpError(404, "Episode not found in this series.");
    return selected;
  }
  throw new HttpError(400, "Choose a series, season, or episode.");
}

async function deleteSonarrEpisodeFiles(entry, seriesId, body) {
  const episodes = selectSonarrEpisodes(await sonarrEpisodes(entry, seriesId), body);
  const fileIds = [...new Set(episodes.map((episode) => episode.episodeFileId)
    .filter((id) => Number.isSafeInteger(id) && id > 0))];
  if (!fileIds.length) throw new HttpError(409, "There are no downloaded episode files in this selection.");
  for (const fileId of fileIds) {
    await serviceResponse("sonarr", entry, `api/v3/episodefile/${fileId}`, { method: "DELETE" });
  }
  return { ok: true, deletedFiles: fileIds.length };
}

async function searchSonarrSelection(entry, seriesId, body) {
  const episodes = await sonarrEpisodes(entry, seriesId);
  const selected = selectSonarrEpisodes(episodes, body);
  const command = body.scope === "series"
    ? { name: "SeriesSearch", seriesId }
    : body.scope === "season"
      ? { name: "SeasonSearch", seriesId, seasonNumber: Number(body.seasonNumber) }
      : { name: "EpisodeSearch", episodeIds: selected.map((episode) => episode.id) };
  await serviceResponse("sonarr", entry, "api/v3/command", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(command)
  });
  return { ok: true, command: command.name };
}

async function qbittorrentCookie(entry) {
  const response = await serviceResponse("qbittorrent", entry, "api/v2/auth/login", {
    method: "POST",
    headers: { "Content-Type": "application/x-www-form-urlencoded" },
    body: new URLSearchParams({
      username: entry.credentials.username,
      password: entry.credentials.password
    })
  });
  await validateQbittorrentLogin(response);
  const setCookie = response.headers.get("set-cookie") || "";
  const cookie = setCookie.split(";")[0];
  if (!cookie.includes("=")) throw new HttpError(502, "qBittorrent did not return a session cookie.");
  return cookie;
}

function listFrom(value, keys = []) {
  if (Array.isArray(value)) return value;
  for (const key of keys) {
    if (Array.isArray(value && value[key])) return value[key];
  }
  return [];
}

function tmdbPosterUrl(posterPath) {
  if (typeof posterPath !== "string" || !/^\/[a-z0-9._/-]+$/i.test(posterPath) || posterPath.includes("..")) return "";
  return `/api/tmdb-poster${posterPath}`;
}

function tmdbPosterUrlFromRemote(remoteUrl) {
  if (typeof remoteUrl !== "string") return "";
  let url;
  try { url = new URL(remoteUrl); } catch { return ""; }
  if (url.origin !== "https://image.tmdb.org") return "";
  const match = url.pathname.match(/^\/t\/p\/[^/]+(\/[a-z0-9._/-]+)$/i);
  return match ? tmdbPosterUrl(match[1]) : "";
}

function libraryPosterUrl(item, source) {
  if (source === "Radarr") {
    const poster = listFrom(item.images).find((image) =>
      String(image.coverType).toLowerCase() === "poster" || Number(image.coverType) === 1);
    const remotePosterUrl = tmdbPosterUrlFromRemote(poster && poster.remoteUrl || item.remotePoster);
    if (remotePosterUrl) return remotePosterUrl;
  }
  const mediaId = Number(item.id);
  return Number.isSafeInteger(mediaId) && mediaId > 0
    ? `/api/library/${source.toLowerCase()}/${mediaId}/poster`
    : "";
}

function mediaLibraryEntry(item, kind, source) {
  const statistics = item.statistics || {};
  const episodeFiles = Number(statistics.episodeFileCount || 0);
  const episodes = Number(statistics.episodeCount || 0);
  const seasons = Number(item.seasonCount || 0);
  const detail = kind === "series"
    ? `${seasons} seasons · ${episodeFiles} of ${episodes} episodes`
    : item.runtime ? `${item.runtime} min · ${item.hasFile ? "Downloaded" : "Missing"}` : item.hasFile ? "Downloaded" : "Missing";
  return {
    id: `${source}-${item.id}`,
    serviceItemId: Number(item.id),
    title: String(item.title || "Untitled"),
    kind,
    year: String(item.year || ""),
    tmdbId: Number(item.tmdbId) || null,
    tvdbId: Number(item.tvdbId) || null,
    posterUrl: libraryPosterUrl(item, source),
    overview: String(item.overview || ""),
    aliases: Array.isArray(item.alternateTitles)
      ? item.alternateTitles.map((alias) => String(typeof alias === "string" ? alias : alias && alias.title || "")).filter(Boolean)
      : [],
    detail,
    quality: source,
    source
  };
}

async function sonarrData(entry) {
  const [series, status] = await Promise.all([
    serviceJson("sonarr", entry, "api/v3/series"),
    serviceJson("sonarr", entry, "api/v3/system/status")
  ]);
  return {
    library: listFrom(series).map((item) => mediaLibraryEntry(item, "series", "Sonarr")),
    version: String(status.version || "")
  };
}

async function sonarrCalendarData(entry, startDate, endDate) {
  const result = await serviceJson("sonarr", entry,
    `api/v3/calendar?start=${encodeURIComponent(startDate)}&end=${encodeURIComponent(endDate)}&includeSeries=true`);
  return listFrom(result).map((episode) => {
    const series = episode.series || {};
    return {
      id: Number(episode.id),
      seriesId: Number(episode.seriesId || series.id),
      seasonNumber: Number(episode.seasonNumber),
      episodeNumber: Number(episode.episodeNumber),
      seriesTitle: String(series.title || episode.seriesTitle || "Unknown series"),
      title: String(episode.title || "Untitled episode"),
      airDate: String(episode.airDate || ""),
      airDateUtc: String(episode.airDateUtc || ""),
      hasFile: Boolean(episode.hasFile || Number(episode.episodeFileId) > 0),
      monitored: Boolean(episode.monitored)
    };
  }).filter((episode) =>
    Number.isSafeInteger(episode.id) && episode.id > 0 &&
    Number.isSafeInteger(episode.seriesId) && episode.seriesId > 0 &&
    Number.isSafeInteger(episode.seasonNumber) && episode.seasonNumber >= 0 &&
    Number.isSafeInteger(episode.episodeNumber) && episode.episodeNumber >= 0 &&
    (episode.airDate || episode.airDateUtc));
}

function validCalendarDate(value) {
  if (typeof value !== "string" || !/^\d{4}-\d{2}-\d{2}$/.test(value)) return false;
  const timestamp = Date.parse(`${value}T00:00:00.000Z`);
  return Number.isFinite(timestamp) && new Date(timestamp).toISOString().slice(0, 10) === value;
}

async function radarrData(entry) {
  const [movies, status] = await Promise.all([
    serviceJson("radarr", entry, "api/v3/movie"),
    serviceJson("radarr", entry, "api/v3/system/status")
  ]);
  return {
    library: listFrom(movies).map((item) => mediaLibraryEntry(item, "movies", "Radarr")),
    version: String(status.version || "")
  };
}

function normalizeRequest(item, metadata = {}) {
  const media = item.media || {};
  const requestedBy = item.requestedBy || item.requestedByUser || {};
  const rawStatus = Number(item.status);
  const statusValue = String(item.status || "").toLowerCase();
  const mediaType = String(item.type || media.mediaType || item.mediaType || "").toLowerCase();
  const kind = mediaType === "movie" ? "Movie" : "Series";
  const tmdbId = Number(media.tmdbId || item.tmdbId) || null;
  const releaseDate = metadata.releaseDate || metadata.firstAirDate || media.releaseDate || media.firstAirDate || "";
  const year = String(metadata.year || releaseDate).slice(0, 4);
  const title = metadata.title || media.title || media.name || item.title ||
    (tmdbId ? `${kind} #${tmdbId}` : "Untitled");
  const date = item.createdAt ? new Date(item.createdAt).toLocaleDateString("en", { month: "short", day: "numeric" }) : "";
  return {
    id: String(item.id),
    title: String(title),
    meta: `${kind === "Movie" ? "Movie" : "TV Series"}${year ? ` · ${year}` : tmdbId ? ` · TMDB ${tmdbId}` : ""}`,
    requester: String(requestedBy.displayName || requestedBy.username || "User"),
    date,
    kind,
    tmdbId,
    posterUrl: metadata.posterUrl || tmdbPosterUrl(media.posterPath),
    overview: String(metadata.overview || media.overview || (metadata.error ? `Metadata lookup failed: ${metadata.error}` : "")),
    status: rawStatus === 1 || statusValue === "pending"
      ? "pending"
      : rawStatus === 2 || statusValue === "approved"
        ? "approved"
        : rawStatus === 3 || statusValue === "declined"
          ? "declined"
          : rawStatus === 4 || statusValue === "failed"
            ? "failed"
            : rawStatus === 5 || statusValue === "completed" || statusValue === "available"
              ? "completed"
              : "other"
  };
}

async function seerrData(entry) {
  const response = await serviceJson("seerr", entry, "api/v1/request?take=100&skip=0&filter=all");
  return {
    rawRequests: listFrom(response, ["results", "requests"])
  };
}

function cacheRequestMetadata(key, value, ttl) {
  if (requestMetadataCache.size >= 500) {
    requestMetadataCache.delete(requestMetadataCache.keys().next().value);
  }
  requestMetadataCache.set(key, { value, expiresAt: Date.now() + ttl });
}

async function fetchRequestMetadata(entry, request) {
  if (!request.tmdbId) return { error: "TMDB ID is missing." };
  const mediaType = request.kind === "Movie" ? "movie" : "tv";
  const cacheKey = `${mediaType}:${request.tmdbId}`;
  const cached = requestMetadataCache.get(cacheKey);
  if (cached && cached.expiresAt > Date.now()) return cached.value;

  try {
    const details = await serviceJson("seerr", entry, `api/v1/${mediaType}/${request.tmdbId}`);
    const metadata = {
      title: String(details.title || details.name || ""),
      year: String(details.releaseDate || details.firstAirDate || "").slice(0, 4),
      posterUrl: tmdbPosterUrl(details.posterPath),
      overview: String(details.overview || "")
    };
    if (!metadata.title) throw new HttpError(502, "Seerr returned no title for this TMDB item.");
    cacheRequestMetadata(cacheKey, metadata, 6 * 60 * 60 * 1000);
    return metadata;
  } catch (error) {
    const metadata = { error: error instanceof Error ? error.message : "Metadata lookup failed." };
    cacheRequestMetadata(cacheKey, metadata, 5 * 60 * 1000);
    return metadata;
  }
}

async function enrichSeerrRequests(entry, rawRequests, library) {
  const normalized = rawRequests.map((item) => normalizeRequest(item));
  const libraryByTmdbId = new Map(library
    .filter((item) => item.tmdbId)
    .map((item) => [`${item.kind}:${item.tmdbId}`, item]));
  let nextIndex = 0;
  const worker = async () => {
    while (nextIndex < normalized.length) {
      const index = nextIndex++;
      const request = normalized[index];
      if (!request.tmdbId) continue;
      const hasTitle = request.title !== `${request.kind} #${request.tmdbId}` && request.title !== "Untitled";
      const hasYear = /^\d{4}$/.test(request.meta.split(" · ").pop());
      if (hasTitle && hasYear && request.posterUrl) continue;
      const libraryKind = request.kind === "Movie" ? "movies" : "series";
      const match = libraryByTmdbId.get(`${libraryKind}:${request.tmdbId}`);
      const matchedYear = match && (match.year || (hasYear ? request.meta.split(" · ").pop() : ""));
      const matchedPosterUrl = (match && match.posterUrl) || request.posterUrl;
      if (match && match.title !== "Untitled" && matchedYear && matchedPosterUrl) {
        normalized[index] = {
          ...request,
          title: hasTitle ? request.title : match.title,
          meta: `${request.kind === "Movie" ? "Movie" : "TV Series"}${matchedYear ? ` · ${matchedYear}` : ""}`,
          posterUrl: matchedPosterUrl,
          overview: request.overview || match.overview || match.detail
        };
        continue;
      }
      const metadata = await fetchRequestMetadata(entry, request);
      if (match) {
        metadata.title = metadata.title || (match.title !== "Untitled" ? match.title : "");
        metadata.year = metadata.year || match.year;
        metadata.posterUrl = metadata.posterUrl || match.posterUrl;
        metadata.overview = metadata.overview || match.overview || match.detail;
      }
      normalized[index] = normalizeRequest(rawRequests[index], metadata);
    }
  };
  await Promise.all(Array.from({ length: Math.min(8, normalized.length) }, worker));
  return normalized;
}

function sabDownload(slot, state) {
  const percentage = Number(slot.percentage);
  const title = slot.filename || slot.name || slot.nzb_name || slot.title || slot.url ||
    (slot.nzo_id ? `NZB ${slot.nzo_id}` : "Untitled download");
  return {
    id: String(slot.nzo_id || slot.id || slot.filename || slot.name || slot.nzb_name || `${slot.timeleft || ""}-${slot.status || state}`),
    title: String(title),
    detail: String(slot.cat || slot.category || slot.status || state),
    client: "SABnzbd",
    progress: Number.isFinite(percentage)
      ? Math.max(0, Math.min(100, percentage))
      : String(state).toLowerCase() === "completed" ? 100 : 0,
    eta: String(slot.timeleft || (state === "Completed" ? "Done" : "—")),
    state
  };
}

async function sabnzbdData(entry) {
  const queueUrl = serviceUrl(entry, "api");
  queueUrl.searchParams.set("mode", "queue");
  queueUrl.searchParams.set("output", "json");
  queueUrl.searchParams.set("apikey", entry.credentials.secret);
  const historyUrl = serviceUrl(entry, "api");
  historyUrl.searchParams.set("mode", "history");
  historyUrl.searchParams.set("limit", "10");
  historyUrl.searchParams.set("output", "json");
  historyUrl.searchParams.set("apikey", entry.credentials.secret);
  const [queueResponse, historyResponse] = await Promise.all([
    fetch(queueUrl, { signal: AbortSignal.timeout(10000), redirect: "manual" }),
    fetch(historyUrl, { signal: AbortSignal.timeout(10000), redirect: "manual" })
  ]);
  if (!queueResponse.ok || !historyResponse.ok) {
    throw new HttpError(502, `SABnzbd returned HTTP ${!queueResponse.ok ? queueResponse.status : historyResponse.status}. Check its URL and API key.`);
  }
  let queue;
  let history;
  try {
    [queue, history] = await Promise.all([queueResponse.json(), historyResponse.json()]);
  } catch {
    throw new HttpError(502, "SABnzbd returned an invalid response.");
  }
  if (queue.error || history.error) {
    throw new HttpError(502, `SABnzbd error: ${String(queue.error || history.error)}`);
  }
  const queueData = queue.queue || {};
  const historyData = history.history || {};
  const active = listFrom(queueData.slots).map((slot) => sabDownload(slot, String(slot.status || "Downloading")));
  const recent = listFrom(historyData.slots).map((slot) => sabDownload(slot, String(slot.status || "Completed")));
  return {
    downloads: [...active, ...recent.slice(0, Math.max(0, 20 - active.length))],
    activeCount: active.length,
    speed: speedToBytesPerSecond(queueData.speed),
    completedCount: recent.filter((item) => item.state.toLowerCase() === "completed").length
  };
}

function speedToBytesPerSecond(value) {
  const match = String(value || "").match(/([\d.]+)\s*(b|kb|kib|mb|mib|gb|gib)?\/s/i);
  if (!match) return 0;
  const amount = Number(match[1]);
  const unit = (match[2] || "b").toLowerCase();
  const power = unit.startsWith("g") ? 3 : unit.startsWith("m") ? 2 : unit.startsWith("k") ? 1 : 0;
  return Math.round(amount * (unit.endsWith("i") ? 1024 : 1000) ** power);
}

function qbitState(state) {
  return ({
    downloading: "Downloading",
    uploading: "Seeding",
    stalledDL: "Stalled",
    stalledUP: "Seeding",
    queuedDL: "Queued",
    queuedUP: "Queued",
    pausedDL: "Paused",
    pausedUP: "Paused",
    checkingDL: "Checking",
    checkingUP: "Checking",
    error: "Error",
    missingFiles: "Missing files",
    moving: "Moving"
  })[state] || String(state || "Unknown");
}

async function qbittorrentData(entry) {
  const cookie = await qbittorrentCookie(entry);
  const [torrents, transferInfo] = await Promise.all([
    serviceJson("qbittorrent", entry, "api/v2/torrents/info?limit=100", {
      headers: { Cookie: cookie }
    }),
    serviceJson("qbittorrent", entry, "api/v2/transfer/info", {
      headers: { Cookie: cookie }
    })
  ]);
  const reportedSpeed = Number(transferInfo.dl_info_speed);
  const downloads = listFrom(torrents).map((torrent) => ({
    id: String(torrent.hash || torrent.name),
    title: String(torrent.name || "Untitled torrent"),
    detail: String(torrent.category || torrent.save_path || ""),
    client: "qBittorrent",
    progress: Math.max(0, Math.min(100, Number(torrent.progress || 0) * 100)),
    eta: Number(torrent.eta) >= 0 ? `${Math.ceil(Number(torrent.eta) / 60)} min` : "—",
    state: qbitState(torrent.state),
    downloadSpeed: Number(torrent.dlspeed || 0)
  }));
  return {
    downloads,
    activeCount: downloads.filter((item) => ["Downloading", "Stalled", "Queued"].includes(item.state)).length,
    speed: Number.isFinite(reportedSpeed) && reportedSpeed >= 0
      ? reportedSpeed
      : downloads.reduce((total, item) => total + item.downloadSpeed, 0)
  };
}

function mediaNameKey(value) {
  return String(value || "")
    .normalize("NFKD")
    .replace(/[\u0300-\u036f]/g, "")
    .toLowerCase()
    .replace(/&/g, " and ")
    .replace(/[^a-z0-9]+/g, " ")
    .trim()
    .replace(/\s+/g, " ");
}

function downloadKindHint(download) {
  const releaseTitle = String(download.releaseTitle || download.title || "");
  if (/\bS\d{1,2}E\d{1,3}\b|\b\d{1,2}x\d{1,3}\b/i.test(releaseTitle)) return "series";
  const category = String(download.detail || "");
  if (/(^|[^a-z])(tv|series|sonarr)(?=$|[^a-z])/i.test(category)) return "series";
  if (/(^|[^a-z])(movie|movies|radarr)(?=$|[^a-z])/i.test(category)) return "movies";
  if (/\b(?:19|20)\d{2}\b/.test(releaseTitle)) return "movies";
  return "";
}

function enrichDownloads(downloads, library, requests) {
  const catalog = [
    ...library,
    ...requests.map((request) => ({
      ...request,
      kind: request.kind === "Movie" ? "movies" : "series"
    }))
  ];
  const candidates = catalog
    .flatMap((item) => [item.title, ...(item.aliases || [])].map((name) => ({
      item,
      name: mediaNameKey(name)
    })))
    .filter((candidate) => candidate.name)
    .sort((left, right) => right.name.length - left.name.length);

  return downloads.map((download) => {
    const releaseTitle = String(download.releaseTitle || download.title || "");
    const normalizedRelease = mediaNameKey(releaseTitle);
    const kindHint = downloadKindHint(download);
    const match = candidates.find((candidate) =>
      (!kindHint || candidate.item.kind === kindHint) &&
      (normalizedRelease === candidate.name || normalizedRelease.startsWith(`${candidate.name} `))
    );
    if (!match) return { ...download, releaseTitle };

    const episode = releaseTitle.match(/\bS\d{1,2}E\d{1,3}\b|\b\d{1,2}x\d{1,3}\b/i);
    const detail = [
      episode ? episode[0].toUpperCase() : "",
      match.item.year && match.item.kind === "movies" ? match.item.year : "",
      download.detail
    ].filter(Boolean).join(" · ");
    return {
      ...download,
      title: match.item.title,
      releaseTitle,
      posterUrl: match.item.posterUrl || download.posterUrl || "",
      detail
    };
  });
}

async function loadServiceData(id, entry) {
  const info = serviceInfo[id];
  const credentials = entry && entry.credentials || {};
  const configured = Boolean(entry && entry.url && (
    info.credentialMode === "usernamePassword"
      ? credentials.username && credentials.password
      : info.credentialMode === "usernameApiKey"
        ? credentials.username && credentials.secret
        : credentials.secret
  ));
  if (!configured) return { id, name: info.name, configured: false, ok: false, url: "", error: "Not configured." };

  const startedAt = Date.now();
  try {
    let data;
    if (id === "sonarr") data = await sonarrData(entry);
    else if (id === "radarr") data = await radarrData(entry);
    else if (id === "seerr") data = await seerrData(entry);
    else if (id === "sabnzbd") data = await sabnzbdData(entry);
    else if (id === "qbittorrent") data = await qbittorrentData(entry);
    else if (id === "truenas") data = { storage: await truenasStorageData(entry) };
    else throw new HttpError(404, "Unknown service.");
    return { id, name: info.name, configured: true, ok: true, url: entry.url, latencyMs: Date.now() - startedAt, data };
  } catch (error) {
    return {
      id,
      name: info.name,
      configured: true,
      ok: false,
      url: entry.url,
      latencyMs: Date.now() - startedAt,
      error: error instanceof Error ? error.message : "Unable to load service data."
    };
  }
}

async function loadDashboard() {
  const connections = readConnections();
  const services = await Promise.all(Object.keys(serviceInfo).map((id) => loadServiceData(id, connections[id])));
  const byId = Object.fromEntries(services.map((service) => [service.id, service]));
  const library = [
    ...(byId.sonarr.data && byId.sonarr.data.library || []),
    ...(byId.radarr.data && byId.radarr.data.library || [])
  ];
  let requests = [];
  if (byId.seerr.data) {
    requests = await enrichSeerrRequests(connections.seerr, byId.seerr.data.rawRequests, library);
    byId.seerr.data.requests = requests;
    delete byId.seerr.data.rawRequests;
  }
  downloadMetadata = {
    library: library.map(({ title, aliases, kind, posterUrl, year }) => ({ title, aliases, kind, posterUrl, year })),
    requests: requests.map(({ title, aliases, kind, posterUrl, year }) => ({ title, aliases, kind, posterUrl, year }))
  };
  const rawDownloads = [
    ...(byId.sabnzbd.data && byId.sabnzbd.data.downloads || []),
    ...(byId.qbittorrent.data && byId.qbittorrent.data.downloads || [])
  ];
  const downloads = enrichDownloads(rawDownloads, library, requests);
  return {
    services,
    storage: byId.truenas.data && byId.truenas.data.storage || null,
    library,
    requests,
    downloads,
    summary: {
      libraryCount: library.length,
      activeDownloads: (byId.sabnzbd.data && byId.sabnzbd.data.activeCount || 0) +
        (byId.qbittorrent.data && byId.qbittorrent.data.activeCount || 0),
      downloadSpeed: (byId.qbittorrent.data && byId.qbittorrent.data.speed || 0) +
        (byId.sabnzbd.data && byId.sabnzbd.data.speed || 0),
      completedDownloads: (byId.sabnzbd.data && byId.sabnzbd.data.completedCount || 0) +
        (byId.qbittorrent.data && byId.qbittorrent.data.downloads.filter((item) => item.progress === 100).length || 0),
      requestCount: requests.length
    }
  };
}

async function loadDownloads(user) {
  const connections = readConnections();
  const services = await Promise.all(["sabnzbd", "qbittorrent"].map((id) => loadServiceData(id, connections[id])));
  const byId = Object.fromEntries(services.map((service) => [service.id, service]));
  const rawDownloads = [
    ...(byId.sabnzbd.data && byId.sabnzbd.data.downloads || []),
    ...(byId.qbittorrent.data && byId.qbittorrent.data.downloads || [])
  ];
  const completedDownloads = (byId.sabnzbd.data && byId.sabnzbd.data.completedCount || 0) +
    (byId.qbittorrent.data && byId.qbittorrent.data.downloads.filter((item) => item.progress === 100).length || 0);
  return {
    downloads: enrichDownloads(rawDownloads, downloadMetadata.library, downloadMetadata.requests),
    summary: {
      activeDownloads: (byId.sabnzbd.data && byId.sabnzbd.data.activeCount || 0) +
        (byId.qbittorrent.data && byId.qbittorrent.data.activeCount || 0),
      downloadSpeed: (byId.sabnzbd.data && byId.sabnzbd.data.speed || 0) +
        (byId.qbittorrent.data && byId.qbittorrent.data.speed || 0),
      completedDownloads
    },
    services: services.map((service) => user.role === "admin"
      ? {
        id: service.id,
        name: service.name,
        configured: service.configured,
        ok: service.ok,
        url: service.url,
        latencyMs: service.latencyMs,
        error: service.error
      }
      : { id: service.id, name: service.name, configured: true, ok: Boolean(service.ok) })
  };
}

function dashboardForUser(dashboard, user) {
  if (user.role === "admin") return dashboard;
  const withoutRequester = (request) => {
    const { requester, ...publicRequest } = request;
    return publicRequest;
  };
  const serviceStatuses = dashboard.services.map((service) => ({
    id: service.id,
    name: service.name,
    configured: true,
    ok: Boolean(service.ok)
  }));
  return {
    ...dashboard,
    requests: dashboard.requests.map(withoutRequester),
    services: serviceStatuses
  };
}

const mimeTypes = {
  ".css": "text/css; charset=utf-8",
  ".html": "text/html; charset=utf-8",
  ".js": "text/javascript; charset=utf-8",
  ".json": "application/json; charset=utf-8",
  ".svg": "image/svg+xml"
};

async function writePosterImage(response, imageResponse, source) {
  const contentType = String(imageResponse.headers.get("content-type") || "").split(";")[0].toLowerCase();
  if (!/^image\/(?:jpeg|png|webp|avif|gif)$/.test(contentType)) {
    throw new HttpError(502, `${source} returned an invalid poster image.`);
  }
  const contentLength = Number(imageResponse.headers.get("content-length"));
  const maxImageBytes = 8 * 1024 * 1024;
  if (Number.isFinite(contentLength) && contentLength > maxImageBytes) {
    throw new HttpError(502, "Poster image is too large.");
  }
  const image = Buffer.from(await imageResponse.arrayBuffer());
  if (image.length > maxImageBytes) throw new HttpError(502, "Poster image is too large.");
  response.writeHead(200, {
    "Content-Type": contentType,
    "Content-Length": image.length,
    "Cache-Control": "private, max-age=3600"
  });
  response.end(image);
}

async function sendLibraryPoster(response, serviceId, entry, mediaId) {
  const imageResponse = await serviceResponse(serviceId, entry, `MediaCover/${mediaId}/poster.jpg`);
  return writePosterImage(response, imageResponse, serviceInfo[serviceId].name);
}

async function sendTmdbPoster(response, posterPath) {
  if (!tmdbPosterUrl(posterPath)) throw new HttpError(404, "Invalid poster path.");
  let imageResponse;
  try {
    imageResponse = await fetch(new URL(`/t/p/w500${posterPath}`, "https://image.tmdb.org"), {
      signal: AbortSignal.timeout(10000),
      redirect: "manual"
    });
  } catch {
    throw new HttpError(502, "Could not reach the poster image service.");
  }
  if (!imageResponse.ok) throw new HttpError(502, `Poster image service returned HTTP ${imageResponse.status}.`);
  return writePosterImage(response, imageResponse, "TMDB");
}

async function handleApi(request, response, url) {
  const pathname = url.pathname;
  if (pathname === "/api/health" && request.method === "GET") return sendJson(response, 200, { ok: true });

  if (pathname === "/api/session" && request.method === "GET") {
    const session = sessionFor(request);
    return sendJson(response, 200, {
      setupRequired: readUsers().length === 0,
      authenticated: Boolean(session),
      user: session && session.user
    });
  }

  if (pathname === "/api/setup" && request.method === "POST") {
    requireSameOrigin(request);
    if (readUsers().length) throw new HttpError(409, "Initial setup is already complete.");
    const body = await readJson(request);
    const username = validateUsername(body.username);
    validatePassword(body.password);
    let lock;
    try { lock = fs.openSync(lockFile, "wx", 0o600); }
    catch { throw new HttpError(409, "Initial setup is already in progress or complete."); }
    try {
      if (readUsers().length) throw new HttpError(409, "Initial setup is already complete.");
      const displayName = typeof body.displayName === "string" && body.displayName.trim()
        ? body.displayName.trim()
        : username;
      if (displayName.length > 50) throw new HttpError(400, "Display names must be 50 characters or fewer.");
      const user = {
        id: crypto.randomUUID(),
        username,
        displayName,
        role: "admin",
        ...(await passwordRecord(body.password)),
        createdAt: new Date().toISOString()
      };
      writeUsers([user]);
      sessions.clear();
      const token = crypto.randomBytes(32).toString("base64url");
      sessions.set(token, { userId: user.id, expiresAt: Date.now() + sessionLifetimeMs });
      return sendJson(response, 201, { ok: true, user: publicUser(user) }, { "Set-Cookie": makeSessionCookie(token, sessionLifetimeMs / 1000) });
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
    const username = validateUsername(body.username);
    const users = readUsers();
    if (!users.length) throw new HttpError(409, "Complete initial setup first.");
    const account = users.find((item) => item.username.toLowerCase() === username);
    const password = typeof body.password === "string" ? body.password : "";
    let valid = false;
    if (account) valid = await verifyPassword(password, account);
    else await scrypt(password, Buffer.alloc(16), 64);
    if (!valid) {
      attempts.count += 1;
      loginAttempts.set(ip, attempts);
      throw new HttpError(401, "Incorrect username or password.");
    }
    loginAttempts.delete(ip);
    const stored = readAuth();
    if (!Array.isArray(stored.users)) writeUsers(users);
    const token = crypto.randomBytes(32).toString("base64url");
    sessions.set(token, { userId: account.id, expiresAt: Date.now() + sessionLifetimeMs });
    return sendJson(response, 200, { ok: true, user: publicUser(account) }, { "Set-Cookie": makeSessionCookie(token, sessionLifetimeMs / 1000) });
  }

  if (pathname === "/api/logout" && request.method === "POST") {
    requireSameOrigin(request);
    const session = sessionFor(request);
    if (session) sessions.delete(session.token);
    return sendJson(response, 200, { ok: true }, { "Set-Cookie": makeSessionCookie("", 0) });
  }

  if (!pathname.startsWith("/api/")) throw new HttpError(404, "Not found.");
  const user = requireSession(request);

  if (pathname === "/api/users" && request.method === "GET") {
    requireRole(request, ["admin"]);
    return sendJson(response, 200, { users: readUsers().map(publicUser) });
  }

  if (pathname === "/api/users" && request.method === "POST") {
    requireRole(request, ["admin"]);
    requireSameOrigin(request);
    const body = await readJson(request);
    const username = validateUsername(body.username);
    validatePassword(body.password);
    const users = readUsers();
    if (users.some((item) => item.username.toLowerCase() === username)) {
      throw new HttpError(409, "That username is already in use.");
    }
    const displayName = typeof body.displayName === "string" && body.displayName.trim()
      ? body.displayName.trim()
      : username;
    if (displayName.length > 50) throw new HttpError(400, "Display names must be 50 characters or fewer.");
    const newUser = {
      id: crypto.randomUUID(),
      username,
      displayName,
      role: validateRole(body.role),
      ...(await passwordRecord(body.password)),
      createdAt: new Date().toISOString()
    };
    users.push(newUser);
    writeUsers(users);
    return sendJson(response, 201, { user: publicUser(newUser) });
  }

  const userRoute = pathname.match(/^\/api\/users\/([a-z0-9-]+)$/i);
  if (userRoute && request.method === "PUT") {
    requireRole(request, ["admin"]);
    requireSameOrigin(request);
    const body = await readJson(request);
    const users = readUsers();
    const index = users.findIndex((item) => item.id === userRoute[1]);
    if (index < 0) throw new HttpError(404, "User not found.");
    const existing = users[index];
    const username = body.username === undefined ? existing.username : validateUsername(body.username);
    if (users.some((item, itemIndex) => itemIndex !== index && item.username.toLowerCase() === username)) {
      throw new HttpError(409, "That username is already in use.");
    }
    if (body.displayName !== undefined && typeof body.displayName !== "string") {
      throw new HttpError(400, "Display names must be text.");
    }
    const displayName = body.displayName === undefined ? existing.displayName : body.displayName.trim();
    if (!displayName || displayName.length > 50) throw new HttpError(400, "Display names must be 1–50 characters.");
    const role = body.role === undefined ? existing.role : validateRole(body.role);
    const updated = { ...existing, username, displayName, role };
    const passwordChanged = body.password !== undefined && body.password !== "";
    if (passwordChanged) {
      validatePassword(body.password);
      Object.assign(updated, await passwordRecord(body.password));
    }
    if (existing.id === user.id && role !== "admin") {
      throw new HttpError(409, "You cannot change your own Admin role.");
    }
    if (existing.role === "admin" && role !== "admin" &&
        users.filter((item) => item.role === "admin").length === 1) {
      throw new HttpError(409, "The last Admin account cannot be demoted.");
    }
    users[index] = updated;
    writeUsers(users);
    if (passwordChanged) {
      const currentToken = sessionFor(request).token;
      for (const [token, session] of sessions) {
        if (session.userId === updated.id && token !== currentToken) sessions.delete(token);
      }
    }
    return sendJson(response, 200, { user: publicUser(updated) });
  }

  if (userRoute && request.method === "DELETE") {
    requireRole(request, ["admin"]);
    requireSameOrigin(request);
    const users = readUsers();
    const index = users.findIndex((item) => item.id === userRoute[1]);
    if (index < 0) throw new HttpError(404, "User not found.");
    if (users[index].id === user.id) throw new HttpError(409, "You cannot delete your own account.");
    if (users[index].role === "admin" && users.filter((item) => item.role === "admin").length === 1) {
      throw new HttpError(409, "The last Admin account cannot be deleted.");
    }
    users.splice(index, 1);
    writeUsers(users);
    for (const [token, session] of sessions) {
      if (session.userId === userRoute[1]) sessions.delete(token);
    }
    return sendJson(response, 200, { ok: true });
  }

  if (pathname === "/api/services" && request.method === "GET") {
    requireRole(request, ["admin"]);
    return sendJson(response, 200, { services: publicConnections(readConnections()) });
  }

  if (pathname === "/api/calendar" && request.method === "GET") {
    const startDate = url.searchParams.get("start");
    const endDate = url.searchParams.get("end");
    if (!validCalendarDate(startDate) || !validCalendarDate(endDate)) {
      throw new HttpError(400, "Choose a valid calendar date range.");
    }
    const startTime = Date.parse(`${startDate}T00:00:00.000Z`);
    const endTime = Date.parse(`${endDate}T00:00:00.000Z`);
    if (endTime < startTime || endTime - startTime > 42 * 24 * 60 * 60 * 1000) {
      throw new HttpError(400, "The calendar date range must be no more than 43 days.");
    }
    const entry = readConnections().sonarr;
    if (!entry || !entry.url || !entry.credentials || !entry.credentials.secret) {
      throw new HttpError(404, "Sonarr is not configured.");
    }
    return sendJson(response, 200, {
      events: await sonarrCalendarData(entry, startDate, endDate)
    });
  }

  if (pathname === "/api/dashboard" && request.method === "GET") {
    return sendJson(response, 200, dashboardForUser(await loadDashboard(), user));
  }

  if (pathname === "/api/downloads" && request.method === "GET") {
    return sendJson(response, 200, await loadDownloads(user));
  }

  if (pathname === "/api/account/password" && request.method === "PUT") {
    requireSameOrigin(request);
    const body = await readJson(request);
    validatePassword(body.password);
    const users = readUsers();
    const index = users.findIndex((item) => item.id === user.id);
    if (index < 0 || typeof body.currentPassword !== "string" ||
        !await verifyPassword(body.currentPassword, users[index])) {
      throw new HttpError(401, "Current password is incorrect.");
    }
    Object.assign(users[index], await passwordRecord(body.password));
    writeUsers(users);
    const currentToken = sessionFor(request).token;
    for (const [token, session] of sessions) {
      if (session.userId === user.id && token !== currentToken) sessions.delete(token);
    }
    return sendJson(response, 200, { ok: true });
  }

  const requestActionRoute = pathname.match(/^\/api\/requests\/(\d+)\/(approve|decline)$/);
  if (requestActionRoute && request.method === "POST") {
    requireRole(request, ["admin", "moderator"]);
    requireSameOrigin(request);
    if (!Number.isSafeInteger(Number(requestActionRoute[1])) || Number(requestActionRoute[1]) <= 0) {
      throw new HttpError(400, "Invalid Seerr request ID.");
    }
    const connections = readConnections();
    const entry = connections.seerr;
    if (!entry || !entry.url || !entry.credentials || !entry.credentials.secret) {
      throw new HttpError(404, "Seerr is not configured.");
    }
    await serviceResponse("seerr", entry, `api/v1/request/${requestActionRoute[1]}/${requestActionRoute[2]}`, {
      method: "POST"
    });
    return sendJson(response, 200, { ok: true });
  }

  const requestDeleteRoute = pathname.match(/^\/api\/requests\/(\d+)$/);
  if (requestDeleteRoute && request.method === "DELETE") {
    requireRole(request, ["admin"]);
    requireSameOrigin(request);
    if (!Number.isSafeInteger(Number(requestDeleteRoute[1])) || Number(requestDeleteRoute[1]) <= 0) {
      throw new HttpError(400, "Invalid Seerr request ID.");
    }
    const body = await readJson(request);
    if (body.confirm !== true) throw new HttpError(400, "Confirm that the Seerr request should be removed.");
    const entry = readConnections().seerr;
    if (!entry || !entry.url || !entry.credentials || !entry.credentials.secret) {
      throw new HttpError(404, "Seerr is not configured.");
    }
    await serviceResponse("seerr", entry, `api/v1/request/${requestDeleteRoute[1]}`, { method: "DELETE" });
    return sendJson(response, 200, { ok: true });
  }

  const libraryDefaultsRoute = pathname.match(/^\/api\/library\/(sonarr|radarr)\/defaults$/);
  if (libraryDefaultsRoute && request.method === "GET") {
    requireRole(request, ["admin"]);
    const serviceId = libraryDefaultsRoute[1];
    const entry = readConnections()[serviceId];
    if (!entry) throw new HttpError(404, `${serviceInfo[serviceId].name} is not configured.`);
    return sendJson(response, 200, {
      ...await libraryOptions(serviceId, entry),
      defaults: readLibraryDefaults()[serviceId] || null
    });
  }

  if (libraryDefaultsRoute && request.method === "PUT") {
    requireRole(request, ["admin"]);
    requireSameOrigin(request);
    const body = await readJson(request);
    const serviceId = libraryDefaultsRoute[1];
    const entry = readConnections()[serviceId];
    if (!entry) throw new HttpError(404, `${serviceInfo[serviceId].name} is not configured.`);
    const qualityProfileId = Number(body.qualityProfileId);
    const options = await libraryOptions(serviceId, entry);
    if (typeof body.rootFolderPath !== "string" ||
        !options.rootFolders.some((folder) => folder.path === body.rootFolderPath)) {
      throw new HttpError(400, "Choose a valid root folder.");
    }
    if (!Number.isSafeInteger(qualityProfileId) || qualityProfileId <= 0 ||
        !options.qualityProfiles.some((profile) => profile.id === qualityProfileId)) {
      throw new HttpError(400, "Choose a valid quality profile.");
    }
    const defaults = readLibraryDefaults();
    defaults[serviceId] = { rootFolderPath: body.rootFolderPath, qualityProfileId };
    writeLibraryDefaults(defaults);
    return sendJson(response, 200, { ok: true, defaults: defaults[serviceId] });
  }

  if (libraryDefaultsRoute && request.method === "DELETE") {
    requireRole(request, ["admin"]);
    requireSameOrigin(request);
    const serviceId = libraryDefaultsRoute[1];
    const defaults = readLibraryDefaults();
    delete defaults[serviceId];
    writeLibraryDefaults(defaults);
    return sendJson(response, 200, { ok: true });
  }

  const libraryOptionsRoute = pathname.match(/^\/api\/library\/(sonarr|radarr)\/options$/);
  if (libraryOptionsRoute && request.method === "GET") {
    requireRole(request, ["admin", "moderator"]);
    const serviceId = libraryOptionsRoute[1];
    const entry = readConnections()[serviceId];
    if (!entry) throw new HttpError(404, `${serviceInfo[serviceId].name} is not configured.`);
    const options = await libraryOptions(serviceId, entry);
    if (user.role === "admin") return sendJson(response, 200, { ...options, selectionLocked: false });
    const defaults = readLibraryDefaults()[serviceId];
    if (!defaults) {
      throw new HttpError(409, `An Admin must set ${serviceInfo[serviceId].name} Root Folder and Quality Profile defaults before Moderators can add titles.`);
    }
    const rootFolder = options.rootFolders.find((folder) => folder.path === defaults.rootFolderPath);
    const qualityProfile = options.qualityProfiles.find((profile) => profile.id === defaults.qualityProfileId);
    if (!rootFolder || !qualityProfile) {
      throw new HttpError(409, `The ${serviceInfo[serviceId].name} defaults are no longer available. Ask an Admin to update them.`);
    }
    return sendJson(response, 200, {
      ...options,
      rootFolders: [rootFolder],
      qualityProfiles: [qualityProfile],
      selectionLocked: true
    });
  }

  const librarySearchRoute = pathname.match(/^\/api\/library\/(sonarr|radarr)\/search$/);
  if (librarySearchRoute && request.method === "GET") {
    requireRole(request, ["admin", "moderator"]);
    const entry = readConnections()[librarySearchRoute[1]];
    if (!entry) throw new HttpError(404, `${serviceInfo[librarySearchRoute[1]].name} is not configured.`);
    return sendJson(response, 200, { results: await searchLibrary(librarySearchRoute[1], entry, url.searchParams.get("term")) });
  }

  const libraryAddRoute = pathname.match(/^\/api\/library\/(sonarr|radarr)$/);
  if (libraryAddRoute && request.method === "POST") {
    requireRole(request, ["admin", "moderator"]);
    requireSameOrigin(request);
    const body = await readJson(request);
    const serviceId = libraryAddRoute[1];
    const entry = readConnections()[serviceId];
    if (!entry) throw new HttpError(404, `${serviceInfo[serviceId].name} is not configured.`);
    return sendJson(response, 201, await addLibraryItem(serviceId, entry, body, user));
  }

  const sonarrEpisodesRoute = pathname.match(/^\/api\/library\/sonarr\/(\d+)\/episodes$/);
  if (sonarrEpisodesRoute && request.method === "GET") {
    requireRole(request, ["admin", "moderator"]);
    const seriesId = Number(sonarrEpisodesRoute[1]);
    if (!Number.isSafeInteger(seriesId) || seriesId <= 0) throw new HttpError(400, "Invalid Sonarr series ID.");
    const entry = readConnections().sonarr;
    if (!entry) throw new HttpError(404, "Sonarr is not configured.");
    const episodes = await sonarrEpisodes(entry, seriesId);
    const files = listFrom(await serviceJson("sonarr", entry, `api/v3/episodefile?seriesId=${seriesId}`));
    const filesById = new Map(files.map((file) => {
      const relativePath = String(file.relativePath || file.path || "");
      const quality = file.quality && file.quality.quality || {};
      return [Number(file.id), {
        name: relativePath.split(/[\\/]/).pop(),
        quality: String(quality.name || ""),
        size: Number(file.size) || 0
      }];
    }).filter(([id]) => Number.isSafeInteger(id) && id > 0));
    return sendJson(response, 200, {
      episodes: episodes.map((episode) => ({
        id: episode.id,
        seasonNumber: episode.seasonNumber,
        episodeNumber: episode.episodeNumber,
        title: episode.title,
        airDate: episode.airDate,
        airDateUtc: episode.airDateUtc,
        overview: episode.overview,
        runtime: episode.runtime,
        hasFile: episode.hasFile,
        monitored: episode.monitored,
        file: filesById.get(episode.episodeFileId) || null
      }))
    });
  }

  const sonarrFilesRoute = pathname.match(/^\/api\/library\/sonarr\/(\d+)\/files$/);
  if (sonarrFilesRoute && request.method === "DELETE") {
    requireRole(request, ["admin", "moderator"]);
    requireSameOrigin(request);
    const body = await readJson(request);
    if (body.confirm !== true) throw new HttpError(400, "Confirm that the selected episode files should be deleted.");
    const seriesId = Number(sonarrFilesRoute[1]);
    if (!Number.isSafeInteger(seriesId) || seriesId <= 0) throw new HttpError(400, "Invalid Sonarr series ID.");
    const entry = readConnections().sonarr;
    if (!entry) throw new HttpError(404, "Sonarr is not configured.");
    return sendJson(response, 200, await deleteSonarrEpisodeFiles(entry, seriesId, body));
  }

  const sonarrSearchRoute = pathname.match(/^\/api\/library\/sonarr\/(\d+)\/search$/);
  if (sonarrSearchRoute && request.method === "POST") {
    requireRole(request, ["admin", "moderator"]);
    requireSameOrigin(request);
    const body = await readJson(request);
    const seriesId = Number(sonarrSearchRoute[1]);
    if (!Number.isSafeInteger(seriesId) || seriesId <= 0) throw new HttpError(400, "Invalid Sonarr series ID.");
    const entry = readConnections().sonarr;
    if (!entry) throw new HttpError(404, "Sonarr is not configured.");
    return sendJson(response, 200, await searchSonarrSelection(entry, seriesId, body));
  }

  const libraryDeleteRoute = pathname.match(/^\/api\/library\/(sonarr|radarr)\/(\d+)$/);
  if (libraryDeleteRoute && request.method === "DELETE") {
    requireRole(request, ["admin", "moderator"]);
    requireSameOrigin(request);
    if (libraryDeleteRoute[1] === "sonarr") {
      throw new HttpError(409, "Choose a series, season, or episode in Manage episodes.");
    }
    const body = await readJson(request);
    if (body.deleteFiles !== true) throw new HttpError(400, "Confirm that the media files should be deleted.");
    const serviceId = libraryDeleteRoute[1];
    const entry = readConnections()[serviceId];
    if (!entry) throw new HttpError(404, `${serviceInfo[serviceId].name} is not configured.`);
    return sendJson(response, 200, await removeLibraryItem(serviceId, entry, libraryDeleteRoute[2]));
  }

  const tmdbPosterRoute = pathname.match(/^\/api\/tmdb-poster(\/[a-z0-9._/-]+)$/i);
  if (tmdbPosterRoute) {
    if (request.method !== "GET") throw new HttpError(405, "Method not allowed.");
    if (tmdbPosterUrl(tmdbPosterRoute[1]) !== pathname) throw new HttpError(404, "Invalid poster path.");
    return sendTmdbPoster(response, tmdbPosterRoute[1]);
  }

  const posterRoute = pathname.match(/^\/api\/library\/(sonarr|radarr)\/(\d+)\/poster$/);
  if (posterRoute) {
    if (request.method !== "GET") throw new HttpError(405, "Method not allowed.");
    const [, serviceId, mediaId] = posterRoute;
    const entry = readConnections()[serviceId];
    if (!entry || !entry.url || !entry.credentials || !entry.credentials.secret) {
      throw new HttpError(404, "Library service is not configured.");
    }
    return sendLibraryPoster(response, serviceId, entry, mediaId);
  }

  const serviceRoute = pathname.match(/^\/api\/services\/([a-z]+)(?:\/(test))?$/);
  if (serviceRoute) {
    const [, id, action] = serviceRoute;
    if (!serviceInfo[id]) throw new HttpError(404, "Unknown service.");
    requireRole(request, ["admin"]);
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
        if (username || password) {
          const savedCredentials = current.credentials || {};
          const nextUsername = username || savedCredentials.username || "";
          const nextPassword = password || savedCredentials.password || "";
          if (!nextUsername || !nextPassword) throw new HttpError(400, "Enter both qBittorrent username and password.");
          credentials = { username: nextUsername, password: nextPassword };
        } else {
          credentials = current.credentials;
        }
      } else if (serviceInfo[id].credentialMode === "usernameApiKey") {
        const username = typeof body.username === "string" ? body.username.trim() : "";
        const secret = typeof body.secret === "string" ? body.secret : "";
        credentials = username && secret ? { username, secret } : current.credentials;
        if (Boolean(username) !== Boolean(secret)) throw new HttpError(400, "Enter both the TrueNAS username and API key.");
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

if (require.main === module) {
  server.listen(port, "0.0.0.0", () => {
    console.log(`Arrcadia listening on port ${port}.`);
  });
}

module.exports = { loadDashboard, sendLibraryPoster, sendTmdbPoster, writeConnections, server };
