// Generated from tool/mcp_media/src. Rebuild with npm run build.
"use strict";

// src/cli.ts
var import_promises2 = require("node:fs/promises");
var import_node_path = require("node:path");

// src/metadata.ts
var maxExif = 256 * 1024;
var MetadataReader = class {
  constructor(source, size, includeLocation) {
    this.source = source;
    this.size = size;
    this.includeLocation = includeLocation;
  }
  bytesLeft = maxExif * 2;
  readsLeft = 512;
  async read(start, length) {
    if (!Number.isSafeInteger(start) || !Number.isSafeInteger(length) || start < 0 || length < 0 || length > maxExif || start + length > this.size || (this.bytesLeft -= length) < 0) throw new RangeError();
    const bytes = Buffer.alloc(length);
    for (let done = 0; done < length; ) {
      if (--this.readsLeft < 0) throw new RangeError();
      const { bytesRead } = await this.source.read(bytes, done, length - done, start + done);
      if (!bytesRead) throw new RangeError();
      done += bytesRead;
    }
    return bytes;
  }
  async boxes(start = 0, end = this.size) {
    const boxes = [];
    while (start + 8 <= end) {
      const head = await this.read(start, 8);
      const type = head.toString("latin1", 4, 8);
      let size = head.readUInt32BE();
      let headerSize = 8;
      if (size === 1) {
        if (end - start < 16) break;
        size = Number((await this.read(start + 8, 8)).readBigUInt64BE());
        headerSize = 16;
      } else if (!size) size = end - start;
      if (size < headerSize || size > end - start) break;
      boxes.push({ type, start: start + headerSize, end: start + size });
      start += size;
    }
    return boxes;
  }
};
function zone(value) {
  if (value === "Z") return 0;
  const parts = /^([+-])(\d\d):?(\d\d)$/.exec(value);
  if (!parts || Number(parts[3]) >= 60) return;
  const total = Number(parts[2]) * 60 + Number(parts[3]);
  if (total <= 840) return total && parts[1] === "-" ? -total : total;
}
function stamp(text, separateOffset) {
  const parts = /^(\d{4})([:-])(\d\d)\2(\d\d)[ T]([01]\d|2[0-3]):([0-5]\d):([0-5]\d)(?:\.\d{1,9})?\s*(Z|[+-]\d\d:?\d\d)?$/.exec(text.trim());
  if (!parts || parts[1] === "0000") return;
  const date = [parts[1], parts[3], parts[4]].join("-");
  const time = parts.slice(5, 8).join(":");
  const utc = Date.parse(date + "T" + time + "Z");
  if (!Number.isFinite(utc) || new Date(utc).toISOString().slice(0, 10) !== date) return;
  const offset = separateOffset?.trim() || parts[8];
  if (!offset) return { date, time };
  const offsetMinutes = zone(offset);
  if (offsetMinutes === void 0 || parts[8] && zone(parts[8]) !== offsetMinutes || utc === offsetMinutes * 6e4) return;
  return { date, time, offsetMinutes };
}
function place(latitude, longitude, label) {
  if (!Number.isFinite(latitude) || !Number.isFinite(longitude) || Math.abs(latitude) > 90 || Math.abs(longitude) > 180 || !latitude && !longitude) return;
  const name = label?.replace(/\0+$/, "").trim();
  if (name && name.length <= 200 && new RegExp("\\p{L}", "u").test(name) && !/[\x00-\x1f\x7f-\x9f\u202a-\u202e\u2066-\u2069\ufffd]/.test(name)) {
    return { latitude, longitude, name };
  }
  return { latitude, longitude };
}

// src/photo.ts
var prefix = Buffer.from("Exif\0\0");
function crc32(data) {
  let crc = -1;
  for (const byte of data) {
    crc ^= byte;
    for (let i = 0; i < 8; i++) crc = crc >>> 1 ^ (crc & 1 ? 3988292384 : 0);
  }
  return ~crc >>> 0;
}
async function jpeg(file) {
  let at = 2;
  while (at + 4 <= file.size) {
    const head = await file.read(at, 4);
    const marker = head.readUInt16BE();
    if (marker === 65535) {
      at++;
      continue;
    }
    if (marker < 65281 || marker === 65498 || marker === 65497) return;
    const length = head.readUInt16BE(2);
    if (length < 2 || at + 2 + length > file.size) return;
    if (marker === 65505 && length >= 16 && (await file.read(at + 4, 6)).equals(prefix)) {
      return file.read(at + 10, length - 8);
    }
    at += 2 + length;
  }
}
async function chunks(file, png, end) {
  if (end > file.size) return;
  let at = png ? 8 : 12;
  while (at + 8 <= end) {
    const head = await file.read(at, 8);
    const type = png ? head.toString("latin1", 4) : head.toString("latin1", 0, 4);
    const length = png ? head.readUInt32BE() : head.readUInt32LE(4);
    const next = at + 8 + length + (png ? 4 : length & 1);
    if (next > end || png && type === "IEND") return;
    if (type === (png ? "eXIf" : "EXIF")) {
      const data = await file.read(at + 8, length);
      if (png && crc32(Buffer.concat([head.subarray(4), data])) !== (await file.read(next - 4, 4)).readUInt32BE()) return;
      return data;
    }
    at = next;
  }
}
async function heif(file) {
  const meta = (await file.boxes()).find((b) => b.type === "meta");
  if (!meta) return;
  const children = await file.boxes(meta.start + 4, meta.end);
  const info = children.find((b) => b.type === "iinf");
  const loc = children.find((b) => b.type === "iloc");
  const idat = children.find((b) => b.type === "idat");
  if (!info || !loc || info.end - info.start < 6) return;
  const countSize = (await file.read(info.start, 1))[0] === 0 ? 2 : 4;
  const entries = await file.boxes(info.start + 4 + countSize, info.end);
  let id;
  for (const entry of entries) {
    if (entry.type !== "infe" || entry.end - entry.start < 12) continue;
    const data2 = await file.read(entry.start, Math.min(14, entry.end - entry.start));
    if (data2[0] !== 2 && data2[0] !== 3) continue;
    const width = data2[0] === 2 ? 2 : 4;
    if (data2.readUInt16BE(4 + width) || data2.toString("latin1", 6 + width, 10 + width) !== "Exif") continue;
    if (id !== void 0) return;
    id = data2.readUIntBE(4, width);
  }
  if (id === void 0) return;
  const data = await file.read(loc.start, loc.end - loc.start);
  const version = data[0];
  const offsetSize = data[4] >> 4, lengthSize = data[4] & 15;
  const baseSize = data[5] >> 4, indexSize = version === 0 ? 0 : data[5] & 15;
  if (version > 2 || [offsetSize, lengthSize, baseSize, indexSize].some((n) => ![0, 4, 8].includes(n))) return;
  let cursor = 6;
  function uint(n) {
    if (!n) return 0;
    const value = n === 8 ? Number(data.readBigUInt64BE(cursor)) : data.readUIntBE(cursor, n);
    cursor += n;
    return value;
  }
  const itemWidth = version === 2 ? 4 : 2;
  const count = uint(itemWidth);
  if (count > 1024) return;
  for (let i = 0; i < count; i++) {
    const item = uint(itemWidth);
    const method = version ? uint(2) & 15 : 0;
    const ref = uint(2), base = uint(baseSize), extentCount = uint(2);
    if (item !== id) {
      cursor += extentCount * (indexSize + offsetSize + lengthSize);
      continue;
    }
    if (ref || method > 1 || method && !idat || !extentCount || extentCount > 16) return;
    const list = [];
    let total = 0;
    for (let e = 0; e < extentCount; e++) {
      uint(indexSize);
      const offset = base + uint(offsetSize), length = uint(lengthSize);
      if (!length || (total += length) > maxExif) return;
      if (method && offset + length > idat.end - idat.start) return;
      list.push(await file.read((method ? idat.start : 0) + offset, length));
    }
    const payload = Buffer.concat(list);
    return payload.subarray(4 + payload.readUInt32BE());
  }
}
async function tiff(file, input) {
  const data = input?.subarray(input.subarray(0, 6).equals(prefix) ? 6 : 0);
  async function read(at, size) {
    if (!data) return file.read(at, size);
    if (at + size > data.length) throw new RangeError();
    return data.subarray(at, at + size);
  }
  const header = await read(0, 8);
  const little = header.readUInt16BE() === 18761;
  if (!little && header.readUInt16BE() !== 19789) return {};
  const u16 = (b, at) => little ? b.readUInt16LE(at) : b.readUInt16BE(at);
  const u32 = (b, at) => little ? b.readUInt32LE(at) : b.readUInt32BE(at);
  if (u16(header, 2) !== 42) return {};
  async function directory(at) {
    if (at < 8) throw new RangeError();
    const count = u16(await read(at, 2), 0);
    if (count > 512) throw new RangeError();
    const entries = await read(at + 2, count * 12);
    const tags = /* @__PURE__ */ new Map();
    for (let i = 0; i < entries.length; i += 12) {
      const tag = u16(entries, i);
      if (tags.has(tag)) throw new RangeError();
      tags.set(tag, entries.subarray(i, i + 12));
    }
    return tags;
  }
  function pointer(entry) {
    if (u16(entry, 2) !== 4 || u32(entry, 4) !== 1) throw new RangeError();
    return u32(entry, 8);
  }
  async function value(entry, type, max) {
    const length = u32(entry, 4) * (type === 5 ? 8 : 1);
    if (u16(entry, 2) !== type || !length || length > max) throw new RangeError();
    return length <= 4 ? entry.subarray(8, 8 + length) : read(u32(entry, 8), length);
  }
  async function text(entry) {
    return (await value(entry, 2, 48)).toString("latin1").replace(/\0+$/, "");
  }
  async function degrees(entry, ref, positive2, negative) {
    const bytes = await value(entry, 5, 24);
    if (bytes.length !== 24 || ref !== positive2 && ref !== negative) throw new RangeError();
    const [d, m, s] = [0, 8, 16].map((i) => u32(bytes, i) / u32(bytes, i + 4));
    if (m >= 60 || s >= 60) throw new RangeError();
    return (d + m / 60 + s / 3600) * (ref === negative ? -1 : 1);
  }
  const root = await directory(u32(header, 4));
  const result = {};
  try {
    const exif = root.has(34665) ? await directory(pointer(root.get(34665))) : root;
    const date = exif.get(36867) ?? root.get(36867);
    const offset = exif.get(36881) ?? root.get(36881);
    if (date) {
      const time = stamp(await text(date), offset && await text(offset));
      if (time) result.takenAt = time;
    }
  } catch {
  }
  const gps = root.get(34853);
  if (!file.includeLocation || !gps) return result;
  try {
    const tags = await directory(pointer(gps));
    const latitude = await degrees(tags.get(2), await text(tags.get(1)), "N", "S");
    const longitude = await degrees(tags.get(4), await text(tags.get(3)), "E", "W");
    let label;
    const area = tags.get(28);
    if (area) {
      try {
        const bytes = await value(area, 7, 808);
        const charset = bytes.toString("latin1", 0, 8);
        if (charset === "ASCII\0\0\0") label = bytes.toString("utf8", 8);
        if (charset === "UNICODE\0") {
          const utf16 = bytes.subarray(8);
          const le = utf16.readUInt16BE() === 65534 || utf16.readUInt16BE() !== 65279 && little;
          label = new TextDecoder(le ? "utf-16le" : "utf-16be").decode(utf16);
        }
      } catch {
      }
    }
    const location = place(latitude, longitude, label);
    if (location) result.location = location;
  } catch {
  }
  return result;
}
async function photo(file) {
  const header = await file.read(0, 12);
  if (header.readUInt32BE() === 1229531648 || header.readUInt32BE() === 1296891946) return tiff(file);
  let data;
  if (header.readUInt16BE() === 65496) data = await jpeg(file);
  else if (header.readUInt32BE() === 2303741511 && header.readUInt32BE(4) === 218765834) {
    data = await chunks(file, true, file.size);
  } else if (header.toString("latin1", 0, 4) === "RIFF" && header.toString("latin1", 8) === "WEBP") {
    data = await chunks(file, false, header.readUInt32LE(4) + 8);
  } else if (header.toString("latin1", 4, 8) === "ftyp") data = await heif(file);
  return data ? tiff(file, data) : {};
}

// src/video.ts
function movieTime(data) {
  if (data[0] !== 0 && data[0] !== 1) return;
  const seconds = data[0] === 1 ? Number(data.readBigUInt64BE(4)) : data.readUInt32BE(4);
  if (seconds === 0 || seconds === 4294967295 || seconds === 2082844800 || seconds > 253402300799 + 2082844800) return;
  const date = new Date((seconds - 2082844800) * 1e3);
  return date.getUTCFullYear() > 1904 ? stamp(date.toISOString()) : void 0;
}
function iso6709(value, name) {
  const point = /^([+-]\d{1,2}(?:\.\d+)?)([+-]\d{1,3}(?:\.\d+)?)(?:[+-]\d+(?:\.\d+)?)?\/?$/.exec(value.trim());
  return point ? place(Number(point[1]), Number(point[2]), name) : void 0;
}
function userLocation(type, data) {
  if (type === "\xA9xyz") {
    if (data.length < 5) return;
    const size = data.readUInt16BE();
    if (size && size <= 101 && size + 4 <= data.length) {
      return iso6709(data.toString("utf8", 4, 4 + size).replace(/\0$/, ""));
    }
    return;
  }
  if (data.length < 22 || data.readUInt32BE() !== 0) return;
  const nameEnd = data.indexOf(0, 6);
  const lon = nameEnd + 2, planet = lon + 12;
  if (nameEnd < 0 || planet + 2 > data.length) return;
  const end = data.indexOf(0, planet);
  if (end < 0 || data.indexOf(0, end + 1) < 0) return;
  const body = data.toString("latin1", planet, end).toLowerCase();
  if (body && body !== "earth") return;
  return place(
    data.readInt32BE(lon + 4) / 65536,
    data.readInt32BE(lon) / 65536,
    data.toString("utf8", 6, nameEnd)
  );
}
var creationKey = "com.apple.quicktime.creationdate";
var locationKey = "com.apple.quicktime.location.ISO6709";
var nameKey = "com.apple.quicktime.location.name";
async function keyed(file, meta) {
  if (meta.end - meta.start < 12) return {};
  const fullBox = (await file.read(meta.start, 4)).readUInt32BE() === 0;
  const boxes = await file.boxes(meta.start + (fullBox ? 4 : 0), meta.end);
  const keys = boxes.find((b) => b.type === "keys");
  const ilst = boxes.find((b) => b.type === "ilst");
  if (!keys || !ilst || keys.end - keys.start > 16384) return {};
  const table = await file.read(keys.start, keys.end - keys.start);
  const count = table.readUInt32BE(4);
  if (!count || count > 256) return {};
  const names = /* @__PURE__ */ new Map();
  const wanted = /* @__PURE__ */ new Set([creationKey, "creation_time"]);
  if (file.includeLocation) for (const key of [locationKey, nameKey, "location"]) wanted.add(key);
  let cursor = 8;
  for (let i = 1; i <= count; i++) {
    const size = table.readUInt32BE(cursor);
    if (size < 8 || cursor + size > table.length) return {};
    const key = table.toString("utf8", cursor + 8, cursor + size);
    if (table.toString("latin1", cursor + 4, cursor + 8) === "mdta" && wanted.has(key)) names.set(i, key);
    cursor += size;
  }
  const values = /* @__PURE__ */ new Map();
  for (const item of await file.boxes(ilst.start, ilst.end)) {
    const key = names.get(Buffer.from(item.type, "latin1").readUInt32BE());
    if (!key) continue;
    const data = (await file.boxes(item.start, item.end)).find((b) => b.type === "data");
    if (!data || data.end - data.start < 9 || data.end - data.start > 1024) continue;
    const bytes = await file.read(data.start, data.end - data.start);
    if (bytes.readUInt32BE() !== 1) continue;
    values.set(key, bytes.toString("utf8", 8).replace(/\0+$/, ""));
  }
  const result = {};
  const time = stamp(values.get(creationKey) ?? values.get("creation_time") ?? "");
  if (time && Number(time.date.slice(0, 4)) > 1904) result.takenAt = time;
  const location = iso6709(values.get(locationKey) ?? values.get("location") ?? "", values.get(nameKey));
  if (location) result.location = location;
  return result;
}
async function video(file) {
  const first = (await file.read(0, 8)).toString("latin1", 4);
  if (!["ftyp", "moov", "mdat", "wide", "free"].includes(first)) return {};
  const moov = (await file.boxes()).find((b) => b.type === "moov");
  if (!moov) return {};
  const boxes = await file.boxes(moov.start, moov.end);
  const header = boxes.find((b) => b.type === "mvhd");
  const result = {};
  if (header && header.end - header.start >= 12) {
    const time = movieTime(await file.read(header.start, 12));
    if (time) result.takenAt = time;
  }
  const udta = boxes.find((b) => b.type === "udta");
  const userData = udta ? await file.boxes(udta.start, udta.end) : [];
  for (const box of [...boxes, ...userData]) {
    try {
      if (box.type === "meta") {
        Object.assign(result, await keyed(file, box));
      } else if (file.includeLocation && !result.location && (box.type === "loci" || box.type === "\xA9xyz") && box.end - box.start <= 4096) {
        const point = userLocation(box.type, await file.read(box.start, box.end - box.start));
        if (point) result.location = point;
      }
    } catch {
    }
  }
  return result;
}

// src/inspect.ts
async function inspect(source, size, kind, includeLocation) {
  if (!Number.isSafeInteger(size) || size < 12) return {};
  const reader = new MetadataReader(source, size, includeLocation);
  try {
    if (kind === "image") return await photo(reader);
    if (kind === "video") return await video(reader);
  } catch {
  }
  return {};
}

// src/transport.ts
var import_node_crypto = require("node:crypto");
var import_node_http = require("node:http");
var import_node_net = require("node:net");
var import_promises = require("node:timers/promises");

// src/types.ts
var MediaError = class extends Error {
  constructor(code, retry = false) {
    super(code);
    this.code = code;
    this.retry = retry;
  }
};

// src/transport.ts
var PROTOCOL = "2025-11-25";
var MAX_RESPONSE = 256 * 1024;
var MAX_CHUNK = 16 * 1024 * 1024;
var MAX_IMAGE = 32 * 1024 * 1024;
var MAX_FILE = 512 * 1024 * 1024;
function object(value) {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}
function positive(value) {
  return typeof value === "number" && Number.isSafeInteger(value) && value > 0;
}
function endpoint(value, upload = false) {
  const match = typeof value === "string" && /^http:\/\/([0-9.]{7,15})(?::([1-9]\d{0,4}))?(\/mcp(?:\/uploads\/[A-Za-z0-9_-]{1,512})?)$/.exec(value);
  if (!match) throw new MediaError("UNSAFE_URL");
  const [, host, portString, path] = match;
  const port = Number(portString ?? 80);
  const local = host === "127.0.0.1" && port >= 1024 && process.env.ONELEAF_MCP_URL === "http://127.0.0.1:" + port + "/mcp";
  if (!(0, import_node_net.isIPv4)(host) || !local && !/^(?:10|192\.168|172\.(?:1[6-9]|2\d|3[01]))\./.test(host) || port > 65535 || upload !== path.startsWith("/mcp/uploads/")) {
    throw new MediaError("UNSAFE_URL");
  }
  return { host, port, path };
}
function sameOrigin(a, b) {
  return a.host === b.host && a.port === b.port;
}
function parseResponse(input) {
  try {
    const value = JSON.parse(typeof input === "string" ? input : new TextDecoder("utf-8", { fatal: true }).decode(input));
    if (object(value)) return value;
  } catch {
  }
  throw new MediaError("INVALID_RESPONSE");
}
function captureTime(value) {
  if (value == null) return null;
  if (object(value) && typeof value.date === "string" && typeof value.time === "string" && /^\d{4}-\d\d-\d\d$/.test(value.date) && !value.date.startsWith("0000") && /^(?:[01]\d|2[0-3]):[0-5]\d(?::[0-5]\d)?$/.test(value.time)) {
    const date = /* @__PURE__ */ new Date(value.date + "T00:00:00Z");
    if (Number.isFinite(date.valueOf()) && date.toISOString().slice(0, 10) === value.date) {
      return { date: value.date, time: value.time };
    }
  }
  throw new MediaError("INVALID_CAPTURE_TIME");
}
function receipt(raw, meta) {
  const { kind, size, sha256: sha2562 } = meta;
  if (!object(raw) || raw.size !== size || raw.sha256 !== sha2562) {
    throw new MediaError("UPLOAD_MISMATCH");
  }
  const mediaId = raw.mediaId ?? raw.imageId;
  const { mimeType, expiresAt } = raw;
  if (typeof mediaId !== "string" || !/^[a-zA-Z0-9_-]{1,1500}$/.test(mediaId) || typeof mimeType !== "string" || !/^[a-z0-9.+-]{1,32}\/[a-z0-9.+_-]{1,128}$/.test(mimeType) || kind !== "file" && !mimeType.startsWith(kind + "/") || (raw.kind ?? "image") !== kind || !positive(expiresAt)) {
    throw new MediaError("INVALID_RECEIPT");
  }
  const result = { mediaId, kind, size, sha256: sha2562, mimeType, expiresAt };
  if (kind === "image") {
    if (raw.imageId !== mediaId) throw new MediaError("INVALID_RECEIPT");
    result.imageId = mediaId;
  } else {
    if (raw.fileName !== meta.fileName) throw new MediaError("INVALID_RECEIPT");
    result.fileName = meta.fileName;
  }
  if (kind === "image" || kind === "video") {
    if (!positive(raw.width) || !positive(raw.height)) throw new MediaError("INVALID_RECEIPT");
    result.width = raw.width;
    result.height = raw.height;
    result.takenAt = captureTime(raw.takenAt);
  }
  if (kind === "audio" || kind === "video") {
    if (!positive(raw.durationMs)) throw new MediaError("INVALID_RECEIPT");
    result.durationMs = raw.durationMs;
  }
  return result;
}
async function readExactly(file, buffer, start) {
  let filled = 0;
  while (filled < buffer.length) {
    const { bytesRead } = await file.read(buffer, filled, buffer.length - filled, start + filled);
    if (!bytesRead) throw new MediaError("FILE_CHANGED");
    filled += bytesRead;
  }
}
async function sha256(source, size) {
  if (!positive(size)) throw new MediaError("EMPTY_FILE");
  if (size > MAX_FILE) throw new MediaError("FILE_TOO_LARGE");
  const before = await source.stat();
  if (!before.isFile()) throw new MediaError("NOT_A_FILE");
  if (before.size !== size) throw new MediaError("FILE_CHANGED");
  const hash = (0, import_node_crypto.createHash)("sha256");
  const buffer = Buffer.allocUnsafe(Math.min(1024 * 1024, size));
  for (let offset = 0; offset < size; offset += buffer.length) {
    const chunk = buffer.subarray(0, size - offset);
    await readExactly(source, chunk, offset);
    hash.update(chunk);
  }
  const after = await source.stat();
  if (after.size !== size || after.mtimeMs !== before.mtimeMs) throw new MediaError("FILE_CHANGED");
  return hash.digest("hex");
}
var Phone = class {
  #url;
  #auth;
  #ready = false;
  #nextId = 0;
  constructor(url) {
    const configured = process.env.ONELEAF_MCP_URL;
    this.#url = endpoint(url ?? configured);
    if (url !== void 0 && configured && !sameOrigin(endpoint(configured), this.#url)) {
      throw new MediaError("MCP_ORIGIN_MISMATCH");
    }
    const token = process.env.ONELEAF_MCP_TOKEN ?? "";
    if (!/^[A-Za-z0-9._~+/-]{1,512}={0,2}$/.test(token)) {
      throw new MediaError("MISSING_OR_INVALID_TOKEN");
    }
    this.#auth = "Bearer " + token;
  }
  async send(method, path, data, range) {
    const post = method === "POST";
    const failure = () => new MediaError("CONNECTION_FAILED", true);
    return new Promise((resolve, reject) => {
      const req = (0, import_node_http.request)({
        host: this.#url.host,
        port: this.#url.port,
        agent: false,
        path,
        method,
        headers: {
          Authorization: this.#auth,
          Accept: post ? "application/json, text/event-stream" : "application/json",
          "Content-Type": post ? "application/json" : "application/octet-stream",
          "Content-Length": data.length,
          ...post ? { "MCP-Protocol-Version": PROTOCOL } : {},
          ...range ? { "Content-Range": range } : {}
        }
      }, (res) => {
        const status = res.statusCode ?? 0;
        res.on("error", () => reject(failure()));
        if (status < 200 || status >= 300) {
          const retry = [408, 429, 500, 502, 503, 504].includes(status) || !post && [404, 409, 410].includes(status);
          reject(new MediaError("HTTP_" + status, retry));
          res.destroy();
          return;
        }
        const chunks2 = [];
        let length = 0;
        res.on("data", (chunk) => {
          length += chunk.length;
          if (length > MAX_RESPONSE) {
            reject(new MediaError("INVALID_RESPONSE"));
            res.destroy();
            return;
          }
          chunks2.push(chunk);
        });
        res.on("end", () => resolve(Buffer.concat(chunks2)));
      });
      req.on("error", () => reject(failure()));
      req.setTimeout(6e4, () => req.destroy(failure()));
      req.end(data);
    });
  }
  async rpc(method, params, notify = false) {
    const id = notify ? void 0 : ++this.#nextId;
    const data = Buffer.from(JSON.stringify({ jsonrpc: "2.0", method, id, params: notify ? void 0 : params }));
    const raw = await this.send("POST", this.#url.path, data);
    if (notify) return {};
    const reply = parseResponse(raw);
    if (reply.jsonrpc !== "2.0" || reply.id !== id || "error" in reply || !object(reply.result) || reply.result.isError) {
      throw new MediaError("MCP_REJECTED");
    }
    return reply.result;
  }
  async prepare(meta) {
    if (!this.#ready) {
      const init = await this.rpc("initialize", {
        protocolVersion: PROTOCOL,
        capabilities: {},
        clientInfo: { name: "oneleaf-media-upload", version: "1.9.0" }
      });
      if (init.protocolVersion !== PROTOCOL) throw new MediaError("PROTOCOL_MISMATCH");
      await this.rpc("notifications/initialized", {}, true);
      this.#ready = true;
    }
    const result = await this.rpc("tools/call", {
      name: "prepare_media_upload",
      arguments: {
        kind: meta.kind,
        size: meta.size,
        sha256: meta.sha256,
        fileName: meta.kind === "image" ? void 0 : meta.fileName,
        capture: meta.capture
      }
    });
    if (object(result.structuredContent)) return result.structuredContent;
    const blocks = result.content;
    if (!Array.isArray(blocks) || blocks.length !== 1 || !object(blocks[0]) || blocks[0].type !== "text" || typeof blocks[0].text !== "string") {
      throw new MediaError("INVALID_TICKET");
    }
    return parseResponse(blocks[0].text);
  }
  async transfer(source, meta, ticket) {
    const target = endpoint(ticket.uploadUrl, true);
    if (!sameOrigin(target, this.#url)) throw new MediaError("UNSAFE_UPLOAD_ORIGIN");
    const { size } = meta;
    const { offset = 0, chunkSize = MAX_CHUNK } = ticket;
    if (!positive(ticket.expiresAt) || typeof offset !== "number" || !Number.isSafeInteger(offset) || offset < 0 || offset > size || !positive(chunkSize) || chunkSize > MAX_CHUNK || "sha256" in ticket && ticket.sha256 !== meta.sha256 || "size" in ticket && ticket.size !== size) {
      throw new MediaError("INVALID_TICKET");
    }
    if (ticket.busy === true) throw new MediaError("UPLOAD_BUSY", true);
    if ((await source.stat()).size !== size) throw new MediaError("FILE_CHANGED");
    if (offset === size) return receipt(ticket.receipt, meta);
    const buffer = Buffer.allocUnsafe(Math.min(size - offset, chunkSize));
    for (let start = offset; start < size; start += chunkSize) {
      const end = Math.min(size, start + chunkSize);
      const bytes = buffer.subarray(0, end - start);
      await readExactly(source, bytes, start);
      if (end === size && (await source.stat()).size !== size) throw new MediaError("FILE_CHANGED");
      const range = start > 0 || end < size ? "bytes " + start + "-" + (end - 1) + "/" + size : void 0;
      const reply = parseResponse(await this.send("PUT", target.path, bytes, range));
      if (end === size) return receipt(reply, meta);
      if (reply.offset !== end || reply.size !== size) throw new MediaError("INVALID_OFFSET");
    }
    throw new MediaError("INVALID_OFFSET");
  }
  async upload(source, meta, index) {
    if (!positive(meta.size)) throw new MediaError("EMPTY_FILE");
    if (meta.size > (meta.kind === "image" ? MAX_IMAGE : MAX_FILE)) throw new MediaError("FILE_TOO_LARGE");
    if (!/^[a-f0-9]{64}$/.test(meta.sha256)) throw new MediaError("INVALID_DIGEST");
    if (meta.kind !== "image") {
      const name = meta.fileName;
      if (!name || name !== name.trim() || name.endsWith(".") || Buffer.byteLength(name) > 255 || /[\\/:*?"<>|\x00-\x1f\x7f-\x9f\u202a-\u202e\u2066-\u2069]/.test(name)) {
        throw new MediaError("INVALID_FILE_NAME");
      }
    }
    for (let attempt = 0; ; ++attempt) {
      try {
        const ticket = await this.prepare(meta);
        return await this.transfer(source, meta, ticket);
      } catch (error) {
        if (!(error instanceof MediaError) || !error.retry || attempt >= 2) throw error;
        console.error("[" + index + "] retry " + (attempt + 1) + "/2");
        await (0, import_promises.setTimeout)(500 * 2 ** attempt);
      }
    }
  }
};

// src/cli.ts
var images = /* @__PURE__ */ new Set([".jpg", ".jpeg", ".png", ".bmp", ".webp", ".gif", ".heic", ".heif", ".avif"]);
var videos = /* @__PURE__ */ new Set([".mp4", ".m4v", ".mov", ".3gp", ".mkv", ".webm"]);
var audio = /* @__PURE__ */ new Set([".mp3", ".m4a", ".wav", ".aac", ".flac", ".ogg", ".opus"]);
function options(args) {
  const mode = args.shift();
  if (mode !== "inspect" && mode !== "upload") throw new MediaError("INVALID_ARGUMENTS");
  const result = { mode, paths: [], kind: "auto", location: false };
  while (args.length) {
    const arg = args.shift();
    if (arg === "--") {
      result.paths.push(...args);
      break;
    } else if (arg === "--location") {
      result.location = true;
    } else if (arg === "--offset-minutes" && mode === "inspect") {
      const value = args.shift() ?? "";
      if (!/^-?\d{1,3}$/.test(value) || Math.abs(Number(value)) > 840) throw new MediaError("INVALID_OFFSET");
      result.offset = Number(value);
    } else if (arg === "--kind") {
      const value = args.shift();
      if (value !== "auto" && value !== "image" && value !== "video" && value !== "audio" && value !== "file") {
        throw new MediaError("INVALID_ARGUMENTS");
      }
      result.kind = value;
    } else if (arg === "--url" && mode === "upload" && args[0]) {
      result.url = args.shift();
    } else if (arg.startsWith("-")) {
      throw new MediaError("INVALID_ARGUMENTS");
    } else {
      result.paths.push(arg);
    }
  }
  if (!result.paths.length) throw new MediaError("NO_FILES");
  if (mode === "upload" && result.paths.length > 9) throw new MediaError("TOO_MANY_FILES");
  return result;
}
function looksLikePhoto(bytes) {
  const header = bytes.toString("latin1");
  return header.startsWith("\xFF\xD8\xFF") || header.startsWith("\x89PNG\r\n\n") || /^(GIF87a|GIF89a|BM)/.test(header) || header.startsWith("RIFF") && header.startsWith("WEBP", 8) || header.startsWith("ftyp", 4) && /^(heic|heix|hevc|hevx|mif1|msf1|avif|avis)$/.test(header.slice(8, 12));
}
async function describe(file, size, name, config) {
  if (size === 0) throw new MediaError("EMPTY_FILE");
  const suffix = (0, import_node_path.extname)(name).toLowerCase();
  const header = Buffer.alloc(16);
  await file.read(header, 0, header.length, 0);
  const photo2 = looksLikePhoto(header);
  let kind = config.kind;
  if (kind === "auto") {
    if (videos.has(suffix)) kind = "video";
    else if (audio.has(suffix)) kind = "audio";
    else if (images.has(suffix) || photo2 || config.mode === "inspect" && /^\.tiff?$/.test(suffix)) kind = "image";
    else kind = "file";
  }
  if (config.mode === "upload") {
    if (size > (kind === "image" ? 32 : 512) * 1024 * 1024) throw new MediaError("FILE_TOO_LARGE");
    if (kind === "image" && !photo2) throw new MediaError("NOT_AN_IMAGE");
    if (kind === "video" && !videos.has(suffix) || kind === "audio" && !audio.has(suffix)) {
      throw new MediaError("UNSUPPORTED_FORMAT");
    }
  }
  return kind;
}
function previewTime(value, offset) {
  if (!value) return null;
  if (value.offsetMinutes === void 0 || offset === void 0) return value;
  const millis = Date.parse(value.date + "T" + value.time + "Z") + (offset - value.offsetMinutes) * 6e4;
  const local = new Date(millis).toISOString();
  if (!/^\d{4}-/.test(local) || local.startsWith("0000")) return null;
  return { date: local.slice(0, 10), time: local.slice(11, 19) };
}
function namedPlace(places) {
  const first = places[0];
  if (!first?.name || places.some((p) => !p?.name)) return;
  const rad = Math.PI / 180;
  for (let i = 0; i < places.length; i++) {
    const a = places[i];
    for (let j = 0; j < i; j++) {
      const b = places[j];
      const h = Math.sin((a.latitude - b.latitude) * rad / 2) ** 2 + Math.cos(a.latitude * rad) * Math.cos(b.latitude * rad) * Math.sin((a.longitude - b.longitude) * rad / 2) ** 2;
      if (h > Math.sin(100 / (2 * 6371e3)) ** 2) return;
    }
  }
  return first.name;
}
async function main(config) {
  const phone = config.mode === "upload" ? new Phone(config.url) : null;
  const seen = /* @__PURE__ */ new Map();
  const places = /* @__PURE__ */ new Map();
  const items = [];
  async function processFile(path, index) {
    const stat = await (0, import_promises2.lstat)(path);
    if (!stat.isFile()) throw new MediaError("NOT_A_FILE");
    const file = await (0, import_promises2.open)(path, "r");
    try {
      const before = await file.stat();
      if (!before.isFile() || stat.dev !== before.dev || stat.ino !== before.ino) throw new MediaError("FILE_CHANGED");
      const { size } = before;
      const name = (0, import_node_path.basename)(path);
      const kind = await describe(file, size, name, config);
      const visual = kind === "image" || kind === "video";
      const raw = visual ? await inspect(file, size, kind, config.location) : {};
      const place2 = config.location && raw.location?.name ? raw.location : void 0;
      if (place2) places.set(index, place2);
      const capture = {};
      if (raw.takenAt) capture.takenAt = raw.takenAt;
      if (place2) capture.location = place2;
      const hash = phone ? await sha256(file, size) : void 0;
      const after = await file.stat();
      if (after.mtimeMs !== before.mtimeMs || after.size !== before.size) throw new MediaError("FILE_CHANGED");
      if (!phone || !hash) {
        return {
          index,
          kind,
          size,
          ...visual ? { takenAt: previewTime(capture.takenAt, config.offset) } : {},
          ...place2 ? { location: place2.name } : {}
        };
      }
      const meta = { kind, size, sha256: hash };
      if (kind !== "image") meta.fileName = name;
      if (capture.takenAt || place2) meta.capture = capture;
      const key = JSON.stringify(meta);
      const previous = seen.get(key);
      if (previous) return { ...previous, index, duplicateOf: previous.index };
      const receipt2 = { ...await phone.upload(file, meta, index), index };
      seen.set(key, receipt2);
      return receipt2;
    } finally {
      await file.close();
    }
  }
  let next = 0;
  async function work() {
    while (next < config.paths.length) {
      const index = ++next;
      if (phone) console.error("[" + index + "/" + config.paths.length + "] uploading");
      try {
        items[index - 1] = await processFile(config.paths[index - 1], index);
      } catch (error) {
        items[index - 1] = { index, error: error instanceof MediaError ? error.code : "FILE_UNAVAILABLE" };
      }
    }
  }
  await Promise.all(Array.from({ length: phone ? 1 : Math.min(4, config.paths.length) }, work));
  const groups = /* @__PURE__ */ new Map();
  const missingTakenAt = [], failedIndices = [], visuals = [];
  for (const item of items) {
    if ("error" in item) {
      failedIndices.push(item.index);
      continue;
    }
    if (item.kind !== "image" && item.kind !== "video") continue;
    visuals.push(item.index);
    if (!item.takenAt) {
      missingTakenAt.push(item.index);
      continue;
    }
    const key = JSON.stringify(item.takenAt);
    if (!groups.has(key)) groups.set(key, { ...item.takenAt, indices: [] });
    groups.get(key).indices.push(item.index);
  }
  const ordered = [...groups.values()].sort((a, b) => (a.date + a.time).localeCompare(b.date + b.time));
  const commonLocation = config.location ? namedPlace(visuals.map((i) => places.get(i))) : void 0;
  return { mode: config.mode, items, groups: ordered.map((group) => ({
    ...group,
    location: config.location ? namedPlace(group.indices.map((i) => places.get(i))) : void 0
  })), commonLocation, missingTakenAt, failedIndices };
}
if (process.argv[2] === "--help") {
  console.log("node scripts/media.js inspect [--offset-minutes 480] [--location] [--kind auto|image|video|audio|file] -- FILE...\nnode scripts/media.js upload [--location] [--kind auto|image|video|audio|file] -- FILE...\nOnly upload uses ONELEAF_MCP_URL and ONELEAF_MCP_TOKEN. Run inspect locally before approval.");
} else {
  Promise.resolve().then(() => main(options(process.argv.slice(2)))).then((report) => {
    console.log(JSON.stringify(report));
    process.exitCode = report.failedIndices.length ? 1 : 0;
  }).catch((error) => {
    console.log(JSON.stringify({ error: error instanceof MediaError ? error.code : "INVALID_ARGUMENTS" }));
    process.exitCode = 2;
  });
}
