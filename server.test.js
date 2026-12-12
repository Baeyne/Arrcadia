"use strict";

const assert = require("node:assert/strict");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const test = require("node:test");

const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), "arrcadia-dashboard-test-"));
process.env.DATA_DIR = dataDir;
process.env.ARRCADIA_MASTER_KEY = "ab".repeat(32);

const { loadDashboard, sendLibraryPoster, sendTmdbPoster, writeConnections } = require("./server");
const credentials = {
  sonarr: { url: "http://sonarr.test:8989", credentials: { secret: "sonarr-secret" } },
  radarr: { url: "http://radarr.test:7878", credentials: { secret: "radarr-secret" } },
  seerr: { url: "http://seerr.test:5055", credentials: { secret: "seerr-secret" } },
  sabnzbd: { url: "http://sabnzbd.test:8080", credentials: { secret: "sabnzbd-secret" } },
  qbittorrent: { url: "http://qbittorrent.test:8081", credentials: { username: "qbit-user", password: "qbit-password" } },
  crafty: { url: "http://crafty.test:8443", credentials: { secret: "crafty-secret" } }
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
    if (url.pathname === "/MediaCover/1/poster.jpg") {
      return new Response(Buffer.from([255, 216, 255]), {
        headers: { "Content-Type": "image/jpeg", "Content-Length": "3" }
      });
    }
    return url.pathname.endsWith("/system/status")
      ? jsonResponse({ version: "4.0" })
      : jsonResponse([{
        id: 1,
        title: "Under the Dome",
        year: 2020,
        tmdbId: 1,
        overview: "A series overview.",
        seasonCount: 2,
        statistics: { episodeFileCount: 12, episodeCount: 14 }
      }]);
  }
  if (url.hostname === "radarr.test") {
    assert.equal(url.searchParams.get("apikey"), "radarr-secret");
    return url.pathname.endsWith("/system/status")
      ? jsonResponse({ version: "5.0" })
      : jsonResponse([{
        id: 2,
        title: "Live Movie",
        year: 2024,
        tmdbId: 2,
        overview: "A movie overview.",
        runtime: 120,
        hasFile: true
      }]);
  }
  if (url.hostname === "seerr.test") {
    assert.equal(options.headers["X-Api-Key"], "seerr-secret");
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
      assert.match(String(options.body), /username=qbit-user/);
      return new Response("Ok.", { headers: { "Set-Cookie": "SID=test-session; Path=/" } });
    }
    assert.equal(options.headers.Cookie, "SID=test-session");
    return jsonResponse([{ hash: "torrent-1", name: "Live Torrent", progress: 0.25, dlspeed: 1024, eta: 600, state: "downloading" }]);
  }
  if (url.hostname === "crafty.test") {
    assert.equal(options.headers.Authorization, "Bearer crafty-secret");
    return jsonResponse({ data: [{ server_name: "Minecraft", stats: { running: true } }] });
  }
  throw new Error(`Unexpected service request: ${url.href}`);
}

test("dashboard aggregates live service data without returning credentials", async (t) => {
  const originalFetch = global.fetch;
  t.after(() => {
    global.fetch = originalFetch;
    fs.rmSync(dataDir, { recursive: true, force: true });
  });
  writeConnections(credentials);
  global.fetch = fakeServiceFetch;

  const dashboard = await loadDashboard();
  assert.equal(dashboard.services.every((service) => service.ok), true);
  assert.deepEqual(dashboard.library.map((item) => item.title), ["Under the Dome", "Live Movie"]);
  assert.equal(dashboard.library[0].posterUrl, "/api/library/sonarr/1/poster");
  assert.equal(dashboard.library[0].overview, "A series overview.");
  assert.equal(dashboard.library[1].posterUrl, "/api/library/radarr/2/poster");
  assert.equal(dashboard.library[1].overview, "A movie overview.");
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
  assert.equal(dashboard.summary.libraryCount, 2);
  assert.equal(dashboard.summary.requestCount, 1);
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
  for (const secret of ["sonarr-secret", "radarr-secret", "seerr-secret", "sabnzbd-secret", "qbit-password", "crafty-secret"]) {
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
