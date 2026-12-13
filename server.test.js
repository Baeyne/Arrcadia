"use strict";

const assert = require("node:assert/strict");
const crypto = require("node:crypto");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const { after, test } = require("node:test");

const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), "arrcadia-dashboard-test-"));
process.env.DATA_DIR = dataDir;
process.env.ARRCADIA_MASTER_KEY = "ab".repeat(32);

const { loadDashboard, sendLibraryPoster, sendTmdbPoster, writeConnections, server } = require("./server");
const originalWebSocket = global.WebSocket;
const trueNASRequests = [];
const trueNASUsedBytes = 17.79 * 1024 ** 4;
const trueNASAvailableBytes = 8.23 * 1024 ** 4;
class FakeWebSocket extends EventTarget {
  constructor(url) {
    super();
    this.url = url;
    this.readyState = 0;
    queueMicrotask(() => {
      this.readyState = 1;
      this.dispatchEvent(new Event("open"));
    });
  }

  send(serialized) {
    const request = JSON.parse(serialized);
    trueNASRequests.push(request);
    assert.equal(request.jsonrpc, "2.0");
    assert.equal(request.msg, undefined);
    let result;
    if (request.method === "auth.login_ex") {
      assert.deepEqual(request.params, [{
        mechanism: "API_KEY_PLAIN",
        username: "storage-admin",
        api_key: "truenas-api-key"
      }]);
      assert.equal(new URL(this.url).pathname, "/api/current");
      result = { response_type: "SUCCESS" };
    } else {
      assert.equal(request.method, "pool.query");
      assert.deepEqual(request.params, [[["name", "=", "MainStorage"]]]);
      result = [{
        name: "MainStorage",
        allocated: trueNASUsedBytes,
        free: trueNASAvailableBytes
      }];
    }
    queueMicrotask(() => this.dispatchEvent(new MessageEvent("message", {
      data: JSON.stringify({ jsonrpc: "2.0", id: request.id, result })
    })));
  }

  close() {
    this.readyState = 3;
  }
}
global.WebSocket = FakeWebSocket;
after(() => {
  global.WebSocket = originalWebSocket;
  fs.rmSync(dataDir, { recursive: true, force: true });
});
const sonarrDeletedFiles = [];
const sonarrCommands = [];
let expectedQbittorrentPassword = "qbit-password";
let qbittorrentLoginStatus = 204;
const credentials = {
  sonarr: { url: "http://sonarr.test:8989", credentials: { secret: "sonarr-secret" } },
  radarr: { url: "http://radarr.test:7878", credentials: { secret: "radarr-secret" } },
  seerr: { url: "http://seerr.test:5055", credentials: { secret: "seerr-secret" } },
  sabnzbd: { url: "http://sabnzbd.test:8080", credentials: { secret: "sabnzbd-secret" } },
  qbittorrent: { url: "http://qbittorrent.test:8081", credentials: { username: "qbit-user", password: "qbit-password" } },
  truenas: { url: "https://truenas.test", credentials: { username: "storage-admin", secret: "truenas-api-key" } }
};

function jsonResponse(value) {
  return new Response(JSON.stringify(value), { headers: { "Content-Type": "application/json" } });
}

async function fakeServiceFetch(input, options = {}) {
  const url = new URL(input);
  if (url.hostname === "image.tmdb.org") {
    assert.equal(url.pathname, "/t/p/w500/requested-movie.jpg");
    return new Response(Buffer.from([255, 216, 255]), {
      headers: { "Content-Type": "image/jpeg", "Content-Length": "3" }
    });
  }
  if (url.hostname === "sonarr.test") {
    assert.equal(url.searchParams.get("apikey"), "sonarr-secret");
    if (url.pathname === "/api/v3/episode") {
      return jsonResponse([
        { id: 101, seriesId: 1, seasonNumber: 1, episodeNumber: 1, title: "Pilot", airDate: "2026-05-04", airDateUtc: "2026-05-04T20:00:00Z", overview: "The first episode.", runtime: 45, episodeFileId: 501, hasFile: true, monitored: true },
        { id: 102, seriesId: 1, seasonNumber: 1, episodeNumber: 2, title: "Episode 2", airDate: "2026-05-11", airDateUtc: "2026-05-11T20:00:00Z", runtime: 45, episodeFileId: 502, hasFile: true, monitored: true },
        { id: 103, seriesId: 1, seasonNumber: 2, episodeNumber: 1, title: "Season 2 premiere", airDate: "2026-06-01", airDateUtc: "2026-06-01T20:00:00Z", runtime: 45, episodeFileId: 503, hasFile: true, monitored: true },
        { id: 104, seriesId: 1, seasonNumber: 2, episodeNumber: 2, title: "Missing episode", airDate: "2026-06-08", airDateUtc: "2026-06-08T20:00:00Z", runtime: 45, episodeFileId: 0, hasFile: false, monitored: true }
      ]);
    }
    if (url.pathname === "/api/v3/calendar") {
      assert.equal(url.searchParams.get("includeSeries"), "true");
      assert.ok(url.searchParams.get("start"));
      assert.ok(url.searchParams.get("end"));
      return jsonResponse([{
        id: 101,
        seriesId: 1,
        seasonNumber: 1,
        episodeNumber: 1,
        title: "Pilot",
        airDate: "2026-05-04",
        airDateUtc: "2026-05-04T20:00:00Z",
        hasFile: true,
        monitored: true,
        series: { id: 1, title: "Under the Dome" }
      }]);
    }
    if (url.pathname === "/api/v3/episodefile" && options.method !== "DELETE") {
      assert.equal(url.searchParams.get("seriesId"), "1");
      return jsonResponse([
        { id: 501, relativePath: "Season 01/Under the Dome - S01E01.mkv", size: 1073741824, quality: { quality: { name: "WEBDL-1080p" } } },
        { id: 502, relativePath: "Season 01/Under the Dome - S01E02.mkv", size: 1073741824, quality: { quality: { name: "WEBDL-1080p" } } },
        { id: 503, relativePath: "Season 02/Under the Dome - S02E01.mkv", size: 1073741824, quality: { quality: { name: "WEBDL-1080p" } } }
      ]);
    }
    if (/\/api\/v3\/episodefile\/\d+$/.test(url.pathname) && options.method === "DELETE") {
      sonarrDeletedFiles.push(Number(url.pathname.split("/").pop()));
      return new Response(null, { status: 200 });
    }
    if (url.pathname === "/api/v3/command" && options.method === "POST") {
      sonarrCommands.push(JSON.parse(options.body));
      return jsonResponse({ id: sonarrCommands.length });
    }
    if (url.pathname === "/MediaCover/1/poster.jpg") {
      return new Response(Buffer.from([255, 216, 255]), {
        headers: { "Content-Type": "image/jpeg", "Content-Length": "3" }
      });
    }
    if (url.pathname === "/api/v3/rootfolder") return jsonResponse([{ path: "/series" }]);
    if (url.pathname === "/api/v3/qualityprofile") return jsonResponse([{ id: 1, name: "HD" }]);
    if (url.pathname === "/api/v3/languageprofile") return jsonResponse([{ id: 1, name: "English" }]);
    if (url.pathname === "/api/v3/series/lookup") {
      return jsonResponse([{
        title: "Test Series",
        titleSlug: "test-series",
        year: 2024,
        tmdbId: 456,
        tvdbId: 123,
        seasons: [{ seasonNumber: 1 }, { seasonNumber: 0 }]
      }]);
    }
    if (url.pathname === "/api/v3/series" && options.method === "POST") {
      const payload = JSON.parse(options.body);
      assert.equal(payload.tvdbId, 123);
      assert.equal(payload.rootFolderPath, "/series");
      assert.equal(payload.qualityProfileId, 1);
      assert.equal(payload.languageProfileId, 1);
      assert.equal(payload.addOptions.searchForMissingEpisodes, true);
      return jsonResponse({ id: 10 });
    }
    if (url.pathname === "/api/v3/series/1" && options.method === "DELETE") {
      assert.equal(url.searchParams.get("deleteFiles"), "true");
      assert.equal(url.searchParams.get("addImportListExclusion"), "false");
      return new Response(null, { status: 200 });
    }
    return url.pathname.endsWith("/system/status")
      ? jsonResponse({ version: "4.0" })
      : jsonResponse([{
        id: 1,
        title: "Under the Dome",
        year: 2020,
        tmdbId: 1,
        tvdbId: 44,
        overview: "A series overview.",
        seasonCount: 2,
        statistics: { episodeFileCount: 12, episodeCount: 14 }
      }]);
  }
  if (url.hostname === "radarr.test") {
    assert.equal(url.searchParams.get("apikey"), "radarr-secret");
    if (url.pathname === "/api/v3/rootfolder") return jsonResponse([{ path: "/movies" }]);
    if (url.pathname === "/api/v3/qualityprofile") return jsonResponse([{ id: 2, name: "HD Movies" }]);
    if (url.pathname === "/api/v3/movie/lookup") {
      return jsonResponse([{
        title: "Test Movie",
        titleSlug: "test-movie",
        year: 2025,
        tmdbId: 789
      }]);
    }
    if (url.pathname === "/api/v3/movie" && options.method === "POST") {
      const payload = JSON.parse(options.body);
      assert.equal(payload.tmdbId, 789);
      assert.equal(payload.rootFolderPath, "/movies");
      assert.equal(payload.qualityProfileId, 2);
      assert.equal(payload.addOptions.searchForMovie, true);
      return jsonResponse({ id: 20 });
    }
    if (url.pathname === "/api/v3/movie/2" && options.method === "DELETE") {
      assert.equal(url.searchParams.get("deleteFiles"), "true");
      assert.equal(url.searchParams.get("addImportExclusion"), "false");
      return new Response(null, { status: 200 });
    }
    return url.pathname.endsWith("/system/status")
      ? jsonResponse({ version: "5.0" })
      : jsonResponse([{
        id: 2,
        title: "Live Movie",
        year: 2024,
        tmdbId: 2,
        images: [{ coverType: "poster", remoteUrl: "https://image.tmdb.org/t/p/original/live-movie.jpg" }],
        overview: "A movie overview.",
        runtime: 120,
        hasFile: true
      }, {
        id: 3,
        title: "Local Poster Fallback",
        tmdbId: 3,
        images: [{ coverType: "poster", remoteUrl: "https://example.invalid/poster.jpg" }]
      }]);
  }
  if (url.hostname === "seerr.test") {
    assert.equal(options.headers["X-Api-Key"], "seerr-secret");
    if (/\/api\/v1\/request\/\d+\/(approve|decline)$/.test(url.pathname)) {
      assert.equal(options.method, "POST");
      return new Response(null, { status: 200 });
    }
    if (/\/api\/v1\/request\/\d+$/.test(url.pathname) && options.method === "DELETE") {
      return new Response(null, { status: 200 });
    }
    if (url.pathname === "/api/v1/movie/99") {
      return jsonResponse({ title: "Requested Movie", releaseDate: "2025-01-01", posterPath: "/requested-movie.jpg", overview: "A movie synopsis." });
    }
    if (url.pathname === "/api/v1/movie/2") {
      return jsonResponse({ title: "Live Movie", releaseDate: "2024-01-01" });
    }
    if (url.pathname === "/api/v1/tv/101") {
      return jsonResponse({ name: "Failed Series", firstAirDate: "2022-04-03", posterPath: "/failed-series.jpg", overview: "A series synopsis." });
    }
    return jsonResponse({
      results: [{
        id: 3,
        status: 1,
        type: "movie",
        media: { tmdbId: 99, mediaType: "movie" },
        requestedBy: { username: "viewer" },
        createdAt: "2025-01-01T00:00:00.000Z"
      }, {
        id: 4,
        status: 4,
        type: "tv",
        media: { tmdbId: 101, mediaType: "tv" }
      }, {
        id: 5,
        status: 5,
        type: "movie",
        media: { tmdbId: 2, mediaType: "movie" }
      }]
    });
  }
  if (url.hostname === "sabnzbd.test") {
    assert.equal(url.searchParams.get("apikey"), "sabnzbd-secret");
    return url.searchParams.get("mode") === "queue"
      ? jsonResponse({ queue: { speed: "1.5 MB/s", slots: [{ nzo_id: "nzo-1", filename: "Under.The.Dome.S01E07.MULTi.VFF.1080p.WEBrip.10.bits.EAC3.5.1.x265-Group", cat: "tv", percentage: "50", timeleft: "00:30:00", status: "Downloading" }] } })
      : jsonResponse({ history: { slots: [{ nzo_id: "nzo-2", name: "Live.Movie.2024.1080p.WEB-DL", nzb_name: "live-movie.nzb", category: "movies", status: "Completed" }] } });
  }
  if (url.hostname === "qbittorrent.test") {
    if (url.pathname.endsWith("/auth/login")) {
      const body = new URLSearchParams(options.body);
      assert.equal(body.get("username"), "qbit-user");
      assert.equal(body.get("password"), expectedQbittorrentPassword);
      return qbittorrentLoginStatus === 204
        ? new Response(null, { status: 204, headers: { "Set-Cookie": "SID=test-session; Path=/" } })
        : new Response("Ok.", { headers: { "Set-Cookie": "SID=test-session; Path=/" } });
    }
    if (url.pathname === "/api/v2/transfer/info") {
      assert.equal(options.headers.Cookie, "SID=test-session");
      return jsonResponse({ dl_info_speed: 2048 });
    }
    assert.equal(options.headers.Cookie, "SID=test-session");
    return jsonResponse([{ hash: "torrent-1", name: "Live Torrent", progress: 0.25, dlspeed: 1024, eta: 600, state: "downloading" }]);
  }
  throw new Error(`Unexpected service request: ${url.href}`);
}

test("dashboard aggregates live service data without returning credentials", async (t) => {
  const originalFetch = global.fetch;
  t.after(() => {
    global.fetch = originalFetch;
  });
  writeConnections(credentials);
  global.fetch = fakeServiceFetch;

  const dashboard = await loadDashboard();
  assert.equal(dashboard.services.every((service) => service.ok), true);
  assert.deepEqual(dashboard.storage, {
    pool: "MainStorage",
    totalBytes: trueNASUsedBytes + trueNASAvailableBytes,
    usedBytes: trueNASUsedBytes,
    availableBytes: trueNASAvailableBytes,
    usedPercent: 68.4
  });
  assert.deepEqual(trueNASRequests.map(request => request.method), ["auth.login_ex", "pool.query"]);
  assert.deepEqual(dashboard.library.map((item) => item.title), ["Under the Dome", "Live Movie", "Local Poster Fallback"]);
  assert.equal(dashboard.library[0].posterUrl, "/api/library/sonarr/1/poster");
  assert.equal(dashboard.library[0].overview, "A series overview.");
  assert.equal(dashboard.library[1].posterUrl, "/api/tmdb-poster/live-movie.jpg");
  assert.equal(dashboard.library[1].overview, "A movie overview.");
  assert.equal(dashboard.library[2].posterUrl, "/api/library/radarr/3/poster");
  assert.equal(dashboard.requests[0].title, "Requested Movie");
  assert.equal(dashboard.requests[0].meta, "Movie · 2025");
  assert.equal(dashboard.requests[0].posterUrl, "/api/tmdb-poster/requested-movie.jpg");
  assert.equal(dashboard.requests[0].overview, "A movie synopsis.");
  assert.equal(dashboard.requests[0].status, "pending");
  assert.equal(dashboard.requests[1].title, "Failed Series");
  assert.equal(dashboard.requests[1].meta, "TV Series · 2022");
  assert.equal(dashboard.requests[1].posterUrl, "/api/tmdb-poster/failed-series.jpg");
  assert.equal(dashboard.requests[1].overview, "A series synopsis.");
  assert.equal(dashboard.requests[1].kind, "Series");
  assert.equal(dashboard.requests[1].status, "failed");
  assert.equal(dashboard.requests[2].title, "Live Movie");
  assert.equal(dashboard.requests[2].meta, "Movie · 2024");
  assert.equal(dashboard.requests[2].posterUrl, dashboard.library[1].posterUrl);
  assert.equal(dashboard.requests[2].status, "completed");
  assert.deepEqual(dashboard.downloads.map((item) => item.title), [
    "Under the Dome",
    "Live Movie",
    "Live Torrent"
  ]);
  assert.equal(dashboard.downloads[0].releaseTitle, "Under.The.Dome.S01E07.MULTi.VFF.1080p.WEBrip.10.bits.EAC3.5.1.x265-Group");
  assert.equal(dashboard.downloads[0].detail, "S01E07 · tv");
  assert.equal(dashboard.downloads[0].posterUrl, dashboard.library[0].posterUrl);
  assert.equal(dashboard.downloads[1].releaseTitle, "Live.Movie.2024.1080p.WEB-DL");
  assert.equal(dashboard.downloads[1].posterUrl, dashboard.library[1].posterUrl);
  assert.equal(dashboard.downloads[1].progress, 100);
  assert.equal(dashboard.downloads[1].detail, "2024 · movies");
  assert.equal(dashboard.summary.activeDownloads, 2);
  assert.equal(dashboard.summary.libraryCount, 3);
  assert.equal(dashboard.summary.requestCount, 3);
  const posterResponse = {};
  await sendLibraryPoster({
    writeHead(status, headers) {
      posterResponse.status = status;
      posterResponse.headers = headers;
    },
    end(body) {
      posterResponse.body = body;
    }
  }, "sonarr", credentials.sonarr, "1");
  assert.equal(posterResponse.status, 200);
  assert.equal(posterResponse.headers["Content-Type"], "image/jpeg");
  assert.deepEqual(posterResponse.body, Buffer.from([255, 216, 255]));
  const tmdbPosterResponse = {};
  await sendTmdbPoster({
    writeHead(status, headers) {
      tmdbPosterResponse.status = status;
      tmdbPosterResponse.headers = headers;
    },
    end(body) {
      tmdbPosterResponse.body = body;
    }
  }, "/requested-movie.jpg");
  assert.equal(tmdbPosterResponse.status, 200);
  assert.equal(tmdbPosterResponse.headers["Content-Type"], "image/jpeg");
  assert.deepEqual(tmdbPosterResponse.body, Buffer.from([255, 216, 255]));
  const serializedDashboard = JSON.stringify(dashboard);
  for (const secret of ["sonarr-secret", "radarr-secret", "seerr-secret", "sabnzbd-secret", "qbit-password", "truenas-api-key"]) {
    assert.equal(serializedDashboard.includes(secret), false);
  }

  global.fetch = async (input, options) => {
    if (new URL(input).hostname === "radarr.test") return new Response("Unauthorized", { status: 401 });
    return fakeServiceFetch(input, options);
  };
  const partialDashboard = await loadDashboard();
  assert.equal(partialDashboard.services.find((service) => service.id === "radarr").ok, false);
  assert.deepEqual(partialDashboard.library.map((item) => item.title), ["Under the Dome"]);
  assert.equal(partialDashboard.requests[2].title, "Live Movie");
});

test("accounts enforce roles, redact requester identities, and authorize media actions", async (t) => {
  const originalFetch = global.fetch;
  global.fetch = fakeServiceFetch;
  sonarrDeletedFiles.length = 0;
  sonarrCommands.length = 0;
  await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
  t.after(async () => {
    global.fetch = originalFetch;
    if (server.listening) await new Promise((resolve) => server.close(resolve));
  });

  const baseUrl = `http://127.0.0.1:${server.address().port}`;
  async function request(pathname, { method = "GET", body, cookie } = {}) {
    const headers = { Origin: baseUrl };
    if (cookie) headers.Cookie = cookie;
    if (body !== undefined) headers["Content-Type"] = "application/json";
    const response = await originalFetch(`${baseUrl}${pathname}`, {
      method,
      headers,
      body: body === undefined ? undefined : JSON.stringify(body)
    });
    const result = await response.json().catch(() => ({}));
    const setCookie = response.headers.get("set-cookie");
    return {
      status: response.status,
      result,
      cookie: setCookie ? setCookie.split(";")[0] : ""
    };
  }

  const indexResponse = await originalFetch(`${baseUrl}/`);
  assert.equal(indexResponse.status, 200);
  const indexHtml = await indexResponse.text();
  const scriptPath = indexHtml.match(/<script src="(app\.js\?v=([^"]+))"><\/script>/);
  const stylePath = indexHtml.match(/<link rel="stylesheet" href="styles\.css\?v=([^"]+)">/);
  assert.ok(scriptPath, "index.html should reference a versioned app script");
  assert.ok(stylePath, "index.html should reference versioned styles");
  assert.equal(stylePath[1], scriptPath[2]);
  const appResponse = await originalFetch(`${baseUrl}/${scriptPath[1]}`);
  assert.equal(appResponse.status, 200);
  assert.match(await appResponse.text(), /searchParams\.get\("v"\)/);

  const setup = await request("/api/setup", {
    method: "POST",
    body: { username: "admin", password: "admin-password-12345" }
  });
  assert.equal(setup.status, 201);
  assert.equal(setup.result.user.role, "admin");
  const adminCookie = setup.cookie;

  const updatedQbittorrentPassword = "new & rotated=password";
  const savedQbittorrent = await request("/api/services/qbittorrent", {
    method: "PUT",
    cookie: adminCookie,
    body: { url: "http://qbittorrent.test:8081", password: updatedQbittorrentPassword }
  });
  assert.equal(savedQbittorrent.status, 200);
  expectedQbittorrentPassword = updatedQbittorrentPassword;
  const testedQbittorrent = await request("/api/services/qbittorrent/test", {
    method: "POST",
    cookie: adminCookie
  });
  assert.equal(testedQbittorrent.status, 200);
  qbittorrentLoginStatus = 200;
  const testedLegacyQbittorrent = await request("/api/services/qbittorrent/test", {
    method: "POST",
    cookie: adminCookie
  });
  assert.equal(testedLegacyQbittorrent.status, 200);
  qbittorrentLoginStatus = 204;

  const createdModerator = await request("/api/users", {
    method: "POST",
    cookie: adminCookie,
    body: { username: "moderator", displayName: "Media Mod", role: "moderator", password: "moderator-password-1234" }
  });
  assert.equal(createdModerator.status, 201);
  const createdViewer = await request("/api/users", {
    method: "POST",
    cookie: adminCookie,
    body: { username: "viewer", role: "viewer", password: "viewer-password-123456" }
  });
  assert.equal(createdViewer.status, 201);
  const userList = await request("/api/users", { cookie: adminCookie });
  assert.equal(userList.status, 200);
  assert.equal("hash" in userList.result.users[0], false);
  assert.equal("salt" in userList.result.users[0], false);

  const moderatorLogin = await request("/api/login", {
    method: "POST",
    body: { username: "moderator", password: "moderator-password-1234" }
  });
  const viewerLogin = await request("/api/login", {
    method: "POST",
    body: { username: "viewer", password: "viewer-password-123456" }
  });
  assert.equal(moderatorLogin.status, 200);
  assert.equal(viewerLogin.status, 200);

  const calendar = await request("/api/calendar?start=2026-05-01&end=2026-06-11", {
    cookie: viewerLogin.cookie
  });
  assert.equal(calendar.status, 200);
  assert.deepEqual(calendar.result.events[0], {
    id: 101,
    seriesId: 1,
    seasonNumber: 1,
    episodeNumber: 1,
    seriesTitle: "Under the Dome",
    title: "Pilot",
    airDate: "2026-05-04",
    airDateUtc: "2026-05-04T20:00:00Z",
    hasFile: true,
    monitored: true
  });
  assert.equal((await request("/api/calendar?start=2026-02-30&end=2026-03-01", {
    cookie: viewerLogin.cookie
  })).status, 400);

  const savedTrueNAS = await request("/api/services/truenas", {
    method: "PUT",
    cookie: adminCookie,
    body: { url: "https://truenas.test", username: "storage-admin", secret: "truenas-api-key" }
  });
  assert.equal(savedTrueNAS.status, 200);
  const publicServices = await request("/api/services", { cookie: adminCookie });
  const publicTrueNAS = publicServices.result.services.find((service) => service.id === "truenas");
  assert.equal(publicTrueNAS.configured, true);
  assert.equal(JSON.stringify(publicTrueNAS).includes("truenas-api-key"), false);

  const adminDashboard = await request("/api/dashboard", { cookie: adminCookie });
  assert.equal(adminDashboard.status, 200);
  assert.equal(adminDashboard.result.requests[0].requester, "viewer");
  assert.ok(adminDashboard.result.services[0].url);
  assert.deepEqual(adminDashboard.result.storage, {
    pool: "MainStorage",
    totalBytes: trueNASUsedBytes + trueNASAvailableBytes,
    usedBytes: trueNASUsedBytes,
    availableBytes: trueNASAvailableBytes,
    usedPercent: 68.4
  });
  const adminDownloads = await request("/api/downloads", { cookie: adminCookie });
  assert.equal(adminDownloads.status, 200);
  assert.equal(adminDownloads.result.summary.downloadSpeed, 1502048);
  assert.equal(adminDownloads.result.downloads[0].title, "Under the Dome");
  assert.ok(adminDownloads.result.services.find((service) => service.id === "sabnzbd").url);
  const moderatorDashboard = await request("/api/dashboard", { cookie: moderatorLogin.cookie });
  const viewerDashboard = await request("/api/dashboard", { cookie: viewerLogin.cookie });
  const moderatorDownloads = await request("/api/downloads", { cookie: moderatorLogin.cookie });
  assert.deepEqual(Object.keys(moderatorDownloads.result.services[0]).sort(), ["configured", "id", "name", "ok"]);
  assert.equal(JSON.stringify(moderatorDownloads.result).includes("sabnzbd.test"), false);
  for (const dashboard of [moderatorDashboard.result, viewerDashboard.result]) {
    assert.equal("requester" in dashboard.requests[0], false);
    assert.deepEqual(dashboard.storage, adminDashboard.result.storage);
    assert.equal(JSON.stringify(dashboard).includes("truenas.test"), false);
    assert.equal(JSON.stringify(dashboard).includes("truenas-api-key"), false);
    for (const service of dashboard.services) {
      assert.deepEqual(Object.keys(service).sort(), ["configured", "id", "name", "ok"]);
      assert.equal(service.configured, true);
    }
  }
  assert.equal((await request("/api/services", { cookie: moderatorLogin.cookie })).status, 403);
  assert.equal((await request("/api/requests/3/approve", {
    method: "POST",
    cookie: viewerLogin.cookie,
    body: {}
  })).status, 403);
  assert.equal((await request("/api/library/sonarr/1", {
    method: "DELETE",
    cookie: viewerLogin.cookie,
    body: { deleteFiles: true }
  })).status, 403);
  assert.equal((await request("/api/library/sonarr/defaults", {
    method: "PUT",
    cookie: moderatorLogin.cookie,
    body: { rootFolderPath: "/series", qualityProfileId: 1 }
  })).status, 403);
  assert.equal((await request("/api/library/sonarr/defaults", { cookie: viewerLogin.cookie })).status, 403);

  assert.equal((await request("/api/requests/3/approve", {
    method: "POST",
    cookie: moderatorLogin.cookie,
    body: {}
  })).status, 200);
  assert.equal((await request("/api/requests/5", {
    method: "DELETE",
    cookie: moderatorLogin.cookie,
    body: { confirm: true }
  })).status, 403);
  assert.equal((await request("/api/requests/5", {
    method: "DELETE",
    cookie: adminCookie,
    body: { confirm: true }
  })).status, 200);
  assert.equal((await request("/api/library/sonarr/options", { cookie: moderatorLogin.cookie })).status, 409);
  const sonarrDefaults = await request("/api/library/sonarr/defaults", {
    method: "PUT",
    cookie: adminCookie,
    body: { rootFolderPath: "/series", qualityProfileId: 1 }
  });
  assert.equal(sonarrDefaults.status, 200);
  assert.deepEqual((await request("/api/library/sonarr/defaults", { cookie: adminCookie })).result.defaults, {
    rootFolderPath: "/series",
    qualityProfileId: 1
  });
  const radarrDefaults = await request("/api/library/radarr/defaults", {
    method: "PUT",
    cookie: adminCookie,
    body: { rootFolderPath: "/movies", qualityProfileId: 2 }
  });
  assert.equal(radarrDefaults.status, 200);
  const sonarrOptions = await request("/api/library/sonarr/options", { cookie: moderatorLogin.cookie });
  assert.equal(sonarrOptions.status, 200);
  assert.deepEqual(sonarrOptions.result.rootFolders, [{ path: "/series" }]);
  assert.deepEqual(sonarrOptions.result.qualityProfiles, [{ id: 1, name: "HD" }]);
  assert.equal(sonarrOptions.result.selectionLocked, true);
  const sonarrSearch = await request("/api/library/sonarr/search?term=Test", { cookie: moderatorLogin.cookie });
  assert.equal(sonarrSearch.result.results[0].title, "Test Series");
  assert.equal((await request("/api/library/sonarr", {
    method: "POST",
    cookie: moderatorLogin.cookie,
    body: { tvdbId: 123, rootFolderPath: "/wrong", qualityProfileId: 1, languageProfileId: 1 }
  })).status, 403);
  assert.equal((await request("/api/library/sonarr", {
    method: "POST",
    cookie: moderatorLogin.cookie,
    body: { tvdbId: 123, rootFolderPath: "/series", qualityProfileId: 2, languageProfileId: 1 }
  })).status, 403);
  const sonarrAdd = await request("/api/library/sonarr", {
    method: "POST",
    cookie: moderatorLogin.cookie,
    body: { tvdbId: 123, rootFolderPath: "/series", qualityProfileId: 1, languageProfileId: 1 }
  });
  assert.equal(sonarrAdd.status, 201);
  assert.equal(sonarrAdd.result.title, "Test Series");
  const sonarrEpisodes = await request("/api/library/sonarr/1/episodes", { cookie: moderatorLogin.cookie });
  assert.equal(sonarrEpisodes.status, 200);
  assert.equal(sonarrEpisodes.result.episodes.length, 4);
  assert.equal(sonarrEpisodes.result.episodes[0].airDate, "2026-05-04");
  assert.deepEqual(sonarrEpisodes.result.episodes[0].file, {
    name: "Under the Dome - S01E01.mkv",
    quality: "WEBDL-1080p",
    size: 1073741824
  });
  const sonarrDelete = await request("/api/library/sonarr/1/files", {
    method: "DELETE",
    cookie: moderatorLogin.cookie,
    body: { scope: "series", confirm: true }
  });
  assert.equal(sonarrDelete.status, 200);
  assert.equal(sonarrDelete.result.deletedFiles, 3);
  assert.deepEqual(sonarrDeletedFiles, [501, 502, 503]);
  sonarrDeletedFiles.length = 0;
  const seasonDelete = await request("/api/library/sonarr/1/files", {
    method: "DELETE",
    cookie: moderatorLogin.cookie,
    body: { scope: "season", seasonNumber: 1, confirm: true }
  });
  assert.equal(seasonDelete.result.deletedFiles, 2);
  assert.deepEqual(sonarrDeletedFiles, [501, 502]);
  sonarrDeletedFiles.length = 0;
  const episodeDelete = await request("/api/library/sonarr/1/files", {
    method: "DELETE",
    cookie: moderatorLogin.cookie,
    body: { scope: "episode", episodeId: 103, confirm: true }
  });
  assert.equal(episodeDelete.result.deletedFiles, 1);
  assert.deepEqual(sonarrDeletedFiles, [503]);
  assert.equal((await request("/api/library/sonarr/1", {
    method: "DELETE",
    cookie: moderatorLogin.cookie,
    body: { deleteFiles: true }
  })).status, 409);
  const seriesSearch = await request("/api/library/sonarr/1/search", {
    method: "POST",
    cookie: moderatorLogin.cookie,
    body: { scope: "series" }
  });
  assert.equal(seriesSearch.result.command, "SeriesSearch");
  const seasonSearch = await request("/api/library/sonarr/1/search", {
    method: "POST",
    cookie: moderatorLogin.cookie,
    body: { scope: "season", seasonNumber: 2 }
  });
  assert.equal(seasonSearch.result.command, "SeasonSearch");
  const episodeSearch = await request("/api/library/sonarr/1/search", {
    method: "POST",
    cookie: moderatorLogin.cookie,
    body: { scope: "episode", episodeId: 102 }
  });
  assert.equal(episodeSearch.result.command, "EpisodeSearch");
  assert.deepEqual(sonarrCommands, [
    { name: "SeriesSearch", seriesId: 1 },
    { name: "SeasonSearch", seriesId: 1, seasonNumber: 2 },
    { name: "EpisodeSearch", episodeIds: [102] }
  ]);

  const radarrOptions = await request("/api/library/radarr/options", { cookie: moderatorLogin.cookie });
  assert.equal(radarrOptions.status, 200);
  assert.deepEqual(radarrOptions.result.rootFolders, [{ path: "/movies" }]);
  assert.equal(radarrOptions.result.selectionLocked, true);
  const adminRadarrOptions = await request("/api/library/radarr/options", { cookie: adminCookie });
  assert.equal(adminRadarrOptions.result.selectionLocked, false);
  const radarrAdd = await request("/api/library/radarr", {
    method: "POST",
    cookie: moderatorLogin.cookie,
    body: { tmdbId: 789, rootFolderPath: "/movies", qualityProfileId: 2 }
  });
  assert.equal(radarrAdd.status, 201);
  const radarrDelete = await request("/api/library/radarr/2", {
    method: "DELETE",
    cookie: moderatorLogin.cookie,
    body: { deleteFiles: true }
  });
  assert.equal(radarrDelete.status, 200);
  assert.equal((await request("/api/library/sonarr/1", {
    method: "DELETE",
    cookie: moderatorLogin.cookie,
    body: {}
  })).status, 409);
  assert.equal((await request("/api/library/radarr/defaults", {
    method: "DELETE",
    cookie: adminCookie
  })).status, 200);
  assert.equal((await request("/api/library/radarr/options", { cookie: moderatorLogin.cookie })).status, 409);

  const admin = userList.result.users.find((item) => item.role === "admin");
  assert.equal((await request(`/api/users/${admin.id}`, {
    method: "PUT",
    cookie: adminCookie,
    body: { role: "viewer" }
  })).status, 409);
  assert.equal((await request(`/api/users/${admin.id}`, {
    method: "DELETE",
    cookie: adminCookie
  })).status, 409);

  const legacyPassword = "existing-admin-password-1234";
  const salt = crypto.randomBytes(16);
  const hash = crypto.scryptSync(legacyPassword, salt, 64);
  fs.writeFileSync(path.join(dataDir, "admin.json"), JSON.stringify({
    salt: salt.toString("hex"),
    hash: hash.toString("hex")
  }));
  const migratedLogin = await request("/api/login", {
    method: "POST",
    body: { username: "admin", password: legacyPassword }
  });
  assert.equal(migratedLogin.status, 200);
  const migrated = JSON.parse(fs.readFileSync(path.join(dataDir, "admin.json"), "utf8"));
  assert.equal(migrated.version, 2);
  assert.equal(migrated.users[0].username, "admin");
  assert.equal(migrated.users[0].role, "admin");
});
