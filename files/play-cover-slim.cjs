"use strict";

/**
 * BOX Local Engine play lobby inlines cover + loadingCover as data URIs
 * (several MB per HTML/JSON). Gzip of that on every request saturates the
 * same Node process that serves voxel/runtime traffic.
 *
 * Rewrite those fields to /api/box-cover/<world>/<kind> and serve the original
 * bytes from the on-disk manifest. Also serve runtime play block hashes from
 * play-worlds blobs so map load does not proxy thousands of files through
 * Next to the game-server. Does not write play-worlds.
 */

const fs = require("fs");
const path = require("path");
const http = require("http");
const https = require("https");

const argv = process.argv.join(" ");
const isLobby =
  argv.includes("next-server") ||
  argv.includes("launcher.js") ||
  argv.includes("apps/game/.next") ||
  argv.includes("apps/game/server.js");
const enable = isLobby || process.env.BOX_COVER_SLIM === "1";

const ID_RE = /^[a-z0-9][a-z0-9-]{0,62}$/;
const COVER_PATH = /^\/api\/box-cover\/([a-z0-9][a-z0-9-]{0,62})\/(cover|loadingCover)\/?$/;
const BLOB_PATH = /^\/runtime\/play\/[^/]+\/(?:block|engine\/m)\/([^/?#]+)$/;
const HASH_RE = /^(?:Qm[1-9A-HJ-NP-Za-km-z]{44}|[A-Za-z0-9_-]{32,128})$/;
const DATA_URI = /^data:([^;,]+)?(;charset=[^;,]+)?(;base64)?,(.*)$/s;
const KEYS = ["cover", "loadingCover"];
const MIME = {
  ".png": "image/png",
  ".jpg": "image/jpeg",
  ".jpeg": "image/jpeg",
  ".webp": "image/webp",
  ".gif": "image/gif",
  ".svg": "image/svg+xml",
  ".glb": "model/gltf-binary",
  ".gltf": "model/gltf+json",
  ".mp3": "audio/mpeg",
  ".ogg": "audio/ogg",
  ".wav": "audio/wav",
};

const origReadFileSync = fs.readFileSync.bind(fs);
const origReadFile = fs.readFile.bind(fs);
const origPromisesReadFile = fs.promises.readFile.bind(fs.promises);

const decodedCache = new Map();

function libraryRoot() {
  const root = process.env.BOX_PLAY_LIBRARY_PATH;
  return root ? path.resolve(root) : "";
}

function worldIdFromManifestPath(p) {
  const norm = String(p).replace(/\\/g, "/");
  const m = norm.match(/\/([^/]+)\/manifest\.json$/);
  if (!m) return "";
  const id = m[1];
  return ID_RE.test(id) ? id : "";
}

function rewriteManifestText(text, worldId) {
  let data;
  try {
    data = JSON.parse(text);
  } catch {
    return text;
  }
  if (!data || typeof data !== "object") return text;
  let changed = false;
  for (const key of KEYS) {
    const v = data[key];
    if (typeof v === "string" && v.startsWith("data:")) {
      data[key] = "/api/box-cover/" + worldId + "/" + key;
      changed = true;
    }
  }
  return changed ? JSON.stringify(data) : text;
}

function maybeRewrite(filePath, value, encoding) {
  const worldId = worldIdFromManifestPath(filePath);
  if (!worldId) return value;
  const asBuffer = Buffer.isBuffer(value);
  const text = asBuffer ? value.toString("utf8") : String(value);
  const out = rewriteManifestText(text, worldId);
  if (out === text) return value;
  if (encoding || !asBuffer) return out;
  return Buffer.from(out);
}

if (enable) {
fs.readFileSync = function readFileSyncPatched(filePath, options) {
  const value = origReadFileSync(filePath, options);
  const encoding =
    typeof options === "string" ? options : options && options.encoding;
  return maybeRewrite(filePath, value, encoding);
};

fs.readFile = function readFilePatched(filePath, options, cb) {
  if (typeof options === "function") {
    cb = options;
    options = undefined;
  }
  return origReadFile(filePath, options, function (err, value) {
    if (err) return cb(err, value);
    const encoding =
      typeof options === "string" ? options : options && options.encoding;
    try {
      cb(null, maybeRewrite(filePath, value, encoding));
    } catch (e) {
      cb(e);
    }
  });
};

fs.promises.readFile = function promisesReadFilePatched(filePath, options) {
  return origPromisesReadFile(filePath, options).then((value) => {
    const encoding =
      typeof options === "string" ? options : options && options.encoding;
    return maybeRewrite(filePath, value, encoding);
  });
};

function parseDataUri(uri) {
  const m = String(uri).match(DATA_URI);
  if (!m) return null;
  const mime = m[1] || "application/octet-stream";
  const isB64 = !!m[3];
  const data = m[4] || "";
  const buf = isB64 ? Buffer.from(data, "base64") : Buffer.from(decodeURIComponent(data));
  return { mime, buf };
}

function loadOriginalCover(worldId, kind) {
  const key = worldId + "/" + kind;
  const hit = decodedCache.get(key);
  if (hit) return hit;
  const root = libraryRoot();
  if (!root) return null;
  const manifestPath = path.join(root, worldId, "manifest.json");
  let raw;
  try {
    raw = origReadFileSync(manifestPath, "utf8");
  } catch {
    return null;
  }
  let data;
  try {
    data = JSON.parse(raw);
  } catch {
    return null;
  }
  const parsed = parseDataUri(data && data[kind]);
  if (!parsed) return null;
  decodedCache.set(key, parsed);
  return parsed;
}

function sendCover(req, res) {
  const url = req.url || "";
  const q = url.indexOf("?");
  const pathname = q >= 0 ? url.slice(0, q) : url;
  const m = pathname.match(COVER_PATH);
  if (!m) return false;
  if (req.method !== "GET" && req.method !== "HEAD") {
    res.statusCode = 405;
    res.setHeader("Allow", "GET, HEAD");
    res.end();
    return true;
  }
  const worldId = m[1];
  const kind = m[2];
  const asset = loadOriginalCover(worldId, kind);
  if (!asset) {
    res.statusCode = 404;
    res.setHeader("Content-Type", "text/plain; charset=utf-8");
    res.end("cover not found");
    return true;
  }
  res.statusCode = 200;
  res.setHeader("Content-Type", asset.mime);
  res.setHeader("Content-Length", String(asset.buf.length));
  res.setHeader("Cache-Control", "public, max-age=86400, immutable");
  res.setHeader("X-Box-Cover-Slim", "1");
  if (req.method === "HEAD") res.end();
  else res.end(asset.buf);
  return true;
}

function patchServer(proto) {
  if (!proto || proto.__boxCoverSlim) return;
  proto.__boxCoverSlim = true;
  const origEmit = proto.emit;
  proto.emit = function patchedEmit(event) {
    if (event === "request") {
      const req = arguments[1];
      const res = arguments[2];
      if (req && res && (sendCover(req, res) || sendBlob(req, res))) return true;
    }
    return origEmit.apply(this, arguments);
  };
}

function runtimeCacheRoot() {
  const root = process.env.BOX_RUNTIME_CACHE_PATH;
  return root ? path.resolve(root) : "";
}

let blobIndex = null;
let blobIndexAt = 0;

function addBlobDir(map, dir) {
  let names;
  try {
    names = require("fs").readdirSync(dir);
  } catch {
    return;
  }
  for (const name of names) {
    if (!HASH_RE.test(name)) continue;
    if (!map.has(name)) map.set(name, path.join(dir, name));
  }
}

function walkRuntimeBlobs(map, root) {
  let play;
  try {
    play = path.join(root, "play");
    for (const ent of require("fs").readdirSync(play, { withFileTypes: true })) {
      if (!ent.isDirectory()) continue;
      addBlobDir(map, path.join(play, ent.name, "blobs"));
    }
  } catch {}
}

function buildBlobIndex() {
  const map = new Map();
  const lib = libraryRoot();
  if (lib) {
    let worlds;
    try {
      worlds = require("fs").readdirSync(lib, { withFileTypes: true });
    } catch {
      worlds = [];
    }
    for (const ent of worlds) {
      if (!ent.isDirectory() || !ID_RE.test(ent.name)) continue;
      addBlobDir(map, path.join(lib, ent.name, "data", "blobs"));
    }
  }
  const cache = runtimeCacheRoot();
  if (cache) walkRuntimeBlobs(map, cache);
  blobIndex = map;
  blobIndexAt = Date.now();
  return map;
}

function lookupBlob(hash) {
  if (!blobIndex || Date.now() - blobIndexAt > 30000) buildBlobIndex();
  const file = blobIndex.get(hash);
  if (file) return file;
  // A miss is normal (blob not on disk yet -> proxied to game-server). Never
  // rebuild synchronously per miss: thousands of misses during map load each
  // re-walked every blob dir and froze the event loop (join stuck at 99%).
  if (Date.now() - blobIndexAt > 5000) buildBlobIndex();
  return blobIndex.get(hash) || "";
}

function sendBlob(req, res) {
  if (req.headers && req.headers.upgrade) return false;
  const url = req.url || "";
  const q = url.indexOf("?");
  const pathname = q >= 0 ? url.slice(0, q) : url;
  const m = pathname.match(BLOB_PATH);
  if (!m) return false;
  if (req.method !== "GET" && req.method !== "HEAD") return false;
  let segment;
  try {
    segment = decodeURIComponent(m[1]);
  } catch {
    return false;
  }
  const extMatch = segment.match(/^(.*?)(\.[A-Za-z0-9]{1,16})?$/);
  const hash = extMatch ? extMatch[1] : segment;
  const ext = (extMatch && extMatch[2] || "").toLowerCase();
  if (!HASH_RE.test(hash)) return false;
  const file = lookupBlob(hash);
  if (!file) return false;
  let st;
  try {
    st = require("fs").statSync(file);
  } catch {
    return false;
  }
  if (!st.isFile()) return false;
  res.statusCode = 200;
  res.setHeader("Content-Type", MIME[ext] || "application/octet-stream");
  res.setHeader("Content-Length", String(st.size));
  res.setHeader("Cache-Control", "public, max-age=31536000, immutable");
  res.setHeader("X-Box-Blob-Fast", "1");
  if (req.method === "HEAD") {
    res.end();
    return true;
  }
  require("fs").createReadStream(file).on("error", () => {
    if (!res.headersSent) {
      res.statusCode = 500;
      res.end();
    } else res.destroy();
  }).pipe(res);
  return true;
}

patchServer(http.Server.prototype);
if (https.Server) patchServer(https.Server.prototype);
}
