#!/usr/bin/env node

// src/cli.ts
import { parseArgs } from "node:util";
import { writeFile as writeFile2 } from "node:fs/promises";
import { join as join2 } from "node:path";

// src/local.ts
import { existsSync } from "node:fs";
import { mkdir, readFile, writeFile } from "node:fs/promises";
import { dirname, join } from "node:path";

// src/download.ts
import { createHash } from "node:crypto";
import { Readable } from "node:stream";

// src/urls.ts
var KNOWN_ORIGINS = ["https://github.com", "https://api.github.com", "https://objects.githubusercontent.com"];
var MAX_REDIRECTS = 5;
function isLoopback(hostname) {
  return hostname === "localhost" || hostname === "127.0.0.1" || hostname === "[::1]" || hostname === "::1";
}
function originOf(url) {
  try {
    return new URL(url).origin;
  } catch {
    return "";
  }
}
function safeUrl(url) {
  try {
    const parsed = new URL(url);
    parsed.username = "";
    parsed.password = "";
    parsed.search = "";
    parsed.hash = "";
    return parsed.toString();
  } catch {
    return "<unparseable url>";
  }
}
function checkShape(url, allowQuery) {
  const parsed = new URL(url);
  if (parsed.protocol !== "https:" && !(parsed.protocol === "http:" && isLoopback(parsed.hostname))) {
    throw new Error(`${safeUrl(url)} has to be https, and only a loopback host may be http`);
  }
  if (parsed.username !== "" || parsed.password !== "") {
    throw new Error(`${safeUrl(url)} carries a user and password, and the action will not send one`);
  }
  if (!allowQuery && parsed.search !== "") {
    throw new Error(`${safeUrl(url)} carries a query, and a release asset url has no business having one`);
  }
  return parsed;
}
function checkBaseUrl(url) {
  return checkShape(url, false).toString().replace(/\/$/, "");
}
function checkAssetUrl(url, allowedOrigins2) {
  const parsed = checkShape(url, false);
  if (!allowedOrigins2.includes(parsed.origin)) {
    throw new Error(`${safeUrl(url)} is on an origin the manifest does not name`);
  }
  return parsed.toString();
}
function allowedOrigins(host, apiUrl) {
  return [originOf(host), originOf(apiUrl), ...KNOWN_ORIGINS].filter((origin) => origin !== "");
}
function checkRedirectTarget(url) {
  return checkShape(url, true).toString();
}

// src/download.ts
var MAX_ASSET_BYTES = 8 * 1024 * 1024 * 1024;
var MAX_CHECKSUM_BYTES = 4 * 1024 * 1024;
var REDIRECTS = /* @__PURE__ */ new Set([301, 302, 303, 307, 308]);
async function open(url, options) {
  const { headers = {}, fetchImpl = fetch } = options;
  const home = new URL(url).origin;
  let target = url;
  let sent = headers;
  for (let hop = 0; hop <= MAX_REDIRECTS; hop++) {
    const response = await fetchImpl(target, { headers: sent, redirect: "manual" });
    if (!REDIRECTS.has(response.status)) {
      if (!response.ok) {
        throw new Error(`GET ${safeUrl(target)} answered ${response.status} ${response.statusText}`);
      }
      return response;
    }
    const location = response.headers.get("location");
    if (!location) {
      throw new Error(`GET ${safeUrl(target)} answered ${response.status} with no location`);
    }
    target = checkRedirectTarget(new URL(location, target).toString());
    sent = new URL(target).origin === home ? headers : {};
  }
  throw new Error(`GET ${safeUrl(url)} took more than ${MAX_REDIRECTS} redirects`);
}
async function fetchDigest(url, { maxBytes = MAX_ASSET_BYTES, ...options } = {}) {
  const response = await open(url, options);
  const declared = Number(response.headers.get("content-length") ?? 0);
  if (declared > maxBytes) {
    throw new Error(`GET ${safeUrl(url)} declares ${declared} bytes, which is past the ${maxBytes} byte cap`);
  }
  if (!response.body) throw new Error(`GET ${safeUrl(url)} answered with no body`);
  const hash = createHash("sha256");
  let bytes = 0;
  for await (const chunk of Readable.fromWeb(response.body)) {
    bytes += chunk.length;
    if (bytes > maxBytes) {
      throw new Error(`GET ${safeUrl(url)} ran past the ${maxBytes} byte cap`);
    }
    hash.update(chunk);
  }
  return { sha256: hash.digest("hex"), bytes };
}
async function fetchText(url, { maxBytes = MAX_CHECKSUM_BYTES, ...options } = {}) {
  const response = await open(url, options);
  if (!response.body) throw new Error(`GET ${safeUrl(url)} answered with no body`);
  const chunks = [];
  let bytes = 0;
  for await (const chunk of Readable.fromWeb(response.body)) {
    bytes += chunk.length;
    if (bytes > maxBytes) {
      throw new Error(`GET ${safeUrl(url)} ran past the ${maxBytes} byte cap, so it is not a checksums file`);
    }
    chunks.push(Buffer.from(chunk));
  }
  return Buffer.concat(chunks).toString("utf8");
}
function parseChecksums(text) {
  const digests = /* @__PURE__ */ new Map();
  for (const line of text.split(/\r?\n/)) {
    const match = line.trim().match(/^([0-9a-f]{64})\s+\*?(.+)$/i);
    if (match?.[1] && match[2]) digests.set(match[2].trim(), match[1].toLowerCase());
  }
  return digests;
}

// src/forge.ts
var FORGES = /* @__PURE__ */ new Set(["github", "forgejo"]);
function releaseUrl(release, tag, githubApiUrl) {
  const repoPath = `/repos/${release.owner}/${release.repo}`;
  const encoded = encodeURIComponent(tag);
  if (release.forge === "github") return `${githubApiUrl}${repoPath}/releases/tags/${encoded}`;
  return `${release.host.replace(/\/$/, "")}/api/v1${repoPath}/releases/tags/${encoded}`;
}
function forgeHeaders(release, token) {
  if (!token) return { Accept: "application/json" };
  const scheme = release.forge === "github" ? "Bearer" : "token";
  return { Accept: "application/json", Authorization: `${scheme} ${token}` };
}
function downloadHeaders(release, token) {
  if (!token) return {};
  const scheme = release.forge === "github" ? "Bearer" : "token";
  return { Accept: "application/octet-stream", Authorization: `${scheme} ${token}` };
}
async function fetchRelease(release, tag, { token = "", githubApiUrl = "https://api.github.com", fetchImpl = fetch } = {}) {
  if (!FORGES.has(release.forge)) {
    throw new Error(`the manifest asks for a ${release.forge} release, and the action reads github or forgejo`);
  }
  if (release.forge === "forgejo") checkBaseUrl(release.host);
  const response = await fetchImpl(releaseUrl(release, tag, githubApiUrl), {
    headers: forgeHeaders(release, token),
    redirect: "follow"
  });
  if (response.status === 404) return null;
  if (!response.ok) {
    throw new Error(`the ${release.forge} release lookup for ${tag} answered ${response.status} ${response.statusText}`);
  }
  const document = await response.json();
  const assets = Array.isArray(document.assets) ? document.assets : [];
  return {
    tag: document.tag_name ?? tag,
    assets: assets.filter((asset) => typeof asset.name === "string" && typeof asset.browser_download_url === "string").map((asset) => ({
      name: asset.name,
      url: asset.browser_download_url,
      size: asset.size ?? 0,
      digest: asset.digest ?? null
    }))
  };
}

// src/paths.ts
var OUTPUT_FOLDERS = { formula: "Formula", cask: "Casks" };
var PACKAGE_NAME = /^[a-z0-9][a-z0-9._-]*$/;
var REPOSITORY = /^[a-zA-Z0-9][a-zA-Z0-9._-]*\/[a-zA-Z0-9][a-zA-Z0-9._-]*$/;
var FORBIDDEN = /[\\?#'"%\u0000-\u001f\u007f\s]/;
function checkPackageName(name) {
  if (!PACKAGE_NAME.test(name) || name === "." || name === "..") {
    throw new Error(`the package name ${JSON.stringify(name)} is not plain lowercase letters, digits, a dot, a dash or an underscore`);
  }
  return name;
}
function checkRepository(repository) {
  if (!REPOSITORY.test(repository) || repository.split("/").some((part) => part === "." || part === "..")) {
    throw new Error(`the tap repository ${JSON.stringify(repository)} is not an owner/name pair`);
  }
  return repository;
}
function checkRelativePath(path, expected) {
  if (path === "" || path.startsWith("/") || path.startsWith("~")) {
    throw new Error(`the path ${JSON.stringify(path)} has to be relative to the tap root`);
  }
  if (FORBIDDEN.test(path)) {
    throw new Error(`the path ${JSON.stringify(path)} carries a character the action will not follow`);
  }
  const segments = path.split("/");
  if (segments.some((segment) => segment === "" || segment === "." || segment === "..")) {
    throw new Error(`the path ${JSON.stringify(path)} carries an empty or dot segment`);
  }
  if (segments.length !== 2 || segments[0] !== expected.folder) {
    throw new Error(`the path ${JSON.stringify(path)} has to sit directly under ${expected.folder}/`);
  }
  if (!path.endsWith(expected.suffix)) {
    throw new Error(`the path ${JSON.stringify(path)} has to end with ${expected.suffix}`);
  }
  return path;
}
function checkTargetPath(path, kind) {
  const folder = OUTPUT_FOLDERS[kind];
  if (!folder) throw new Error(`the tap holds formula or cask, not ${JSON.stringify(kind)}`);
  return checkRelativePath(path, { folder, suffix: ".rb" });
}
function checkTemplatePath(path) {
  return checkRelativePath(path, { folder: "packages", suffix: ".template" });
}

// src/template.ts
function lookup(data, path) {
  return path.split(".").reduce((node, key) => {
    if (node === null || node === void 0 || typeof node !== "object" || Array.isArray(node)) {
      return void 0;
    }
    return node[key];
  }, data);
}
function render(source, data) {
  return source.replace(/\{\{\s*([\w.-]+)\s*\}\}/g, (_match, path) => {
    const value = lookup(data, path);
    if (value === void 0 || value === null) {
      throw new Error(`the template wants ${path} and the values have no such path`);
    }
    return String(value);
  });
}

// src/version.ts
var TAG = /^v?(\d+\.\d+\.\d+(?:-[0-9A-Za-z.-]+)?(?:\+[0-9A-Za-z.-]+)?)$/;
var VERSION = /^\d+\.\d+\.\d+(?:-[0-9A-Za-z.-]+)?(?:\+[0-9A-Za-z.-]+)?$/;
var FORMULA_VERSION = /^\s*version\s+"([^"]+)"\s*$/m;
function parseTag(tag) {
  const match = String(tag ?? "").match(TAG);
  return match?.[1] ?? null;
}
function isVersion(version) {
  return VERSION.test(version);
}
function parseVersion(version) {
  const core = version.split("+")[0] ?? "";
  const [numbers = "", prerelease = ""] = core.split("-");
  return {
    numbers: numbers.split(".").map((part) => Number.parseInt(part, 10) || 0),
    prerelease: prerelease ? prerelease.split(".") : []
  };
}
function compareVersions(left, right) {
  const a = parseVersion(left);
  const b = parseVersion(right);
  for (let index = 0; index < Math.max(a.numbers.length, b.numbers.length); index += 1) {
    const difference = (a.numbers[index] ?? 0) - (b.numbers[index] ?? 0);
    if (difference !== 0) return difference < 0 ? -1 : 1;
  }
  if (a.prerelease.length === 0 && b.prerelease.length > 0) return 1;
  if (a.prerelease.length > 0 && b.prerelease.length === 0) return -1;
  for (let index = 0; index < Math.max(a.prerelease.length, b.prerelease.length); index += 1) {
    const one = a.prerelease[index];
    const two = b.prerelease[index];
    if (one === two) continue;
    if (one === void 0) return -1;
    if (two === void 0) return 1;
    const oneIsNumber = /^\d+$/.test(one);
    const twoIsNumber = /^\d+$/.test(two);
    if (oneIsNumber && twoIsNumber) return Number(one) < Number(two) ? -1 : 1;
    if (oneIsNumber) return -1;
    if (twoIsNumber) return 1;
    return one < two ? -1 : 1;
  }
  return 0;
}
function formulaVersion(source) {
  const match = String(source ?? "").match(FORMULA_VERSION);
  return match?.[1] ?? null;
}

// src/release.ts
var KINDS = /* @__PURE__ */ new Set(["formula", "cask"]);
var REQUIRED_KEYS = ["package", "kind", "description", "homepage", "license", "target", "release", "assets"];
var MAX_DESCRIPTION_LENGTH = 80;
var CLASS_NAME = /^[A-Z][A-Za-z0-9]*$/;
var ENV_NAME = /^[A-Z][A-Z0-9_]*$/;
var AUTO_MERGE_CHECKS = ["action", "formula"];
function checkManifest(manifest, packageName, path) {
  const missing = REQUIRED_KEYS.filter((key) => manifest[key] === void 0);
  if (missing.length > 0) throw new Error(`${path} is missing ${missing.join(", ")}`);
  if (manifest.package !== packageName) throw new Error(`${path} declares the package ${manifest.package}`);
  if (!KINDS.has(String(manifest.kind))) {
    throw new Error(`${path} asks for the kind ${manifest.kind}, and the tap holds formula or cask`);
  }
  if (manifest.kind === "formula" && manifest.bin === void 0) {
    throw new Error(`${path} is a formula and carries no bin`);
  }
  const description = String(manifest.description);
  if (description.length > MAX_DESCRIPTION_LENGTH) {
    throw new Error(`${path} has a ${description.length} character description, and brew audit takes ${MAX_DESCRIPTION_LENGTH}`);
  }
  if (!/^[A-Z]/.test(description)) {
    throw new Error(`${path} has a description that does not start with a capital, and brew audit asks for one`);
  }
  const target = manifest.target;
  if (typeof target !== "object" || target === null) throw new Error(`${path} has no target object`);
  const release = manifest.release;
  if (typeof release !== "object" || release === null) throw new Error(`${path} has no release object`);
  const checked = {
    ...manifest,
    target: {
      ...target,
      path: checkTargetPath(String(target.path), String(manifest.kind)),
      template: checkTemplatePath(String(target.template))
    },
    release: { ...release, host: String(release.host ?? "") }
  };
  if (checked.target.class !== void 0 && !CLASS_NAME.test(checked.target.class)) {
    throw new Error(`${path} names the class ${checked.target.class}, and a ruby class is letters and digits`);
  }
  checkRepository(`${checked.release.owner}/${checked.release.repo}`);
  if (checked.release.forge === "forgejo") checkBaseUrl(checked.release.host);
  const tokenEnv = checked.release["token-env"];
  if (tokenEnv !== void 0 && !ENV_NAME.test(tokenEnv)) {
    throw new Error(`${path} names the token variable ${tokenEnv}, and a variable name is capitals, digits and underscores`);
  }
  return checked;
}
async function loadManifest(tap, packageName) {
  const path = `packages/${checkPackageName(packageName)}.json`;
  const file = await tap.readFile(path);
  if (!file) throw new Error(`the tap has no ${path}, so there is nothing to release`);
  return checkManifest(JSON.parse(file.content), packageName, path);
}
async function loadTemplate(tap, manifest) {
  const path = manifest.target.template;
  const file = await tap.readFile(path);
  if (!file) throw new Error(`the manifest names ${path} as its template and the tap has no such file`);
  return file.content;
}
function assetName(pattern, version) {
  return pattern.replaceAll("{version}", version);
}
async function verifyAssets(manifest, version, release, { headers, origins, fetchImpl = fetch, verifyBytes = false }) {
  const checksumName = manifest.assets.checksums;
  const checksumAsset = release.assets.find((asset) => asset.name === checksumName);
  if (!checksumAsset) throw new Error(`release ${release.tag} carries no ${checksumName}`);
  const checksumUrl = checkAssetUrl(checksumAsset.url, origins);
  const checksumText = await fetchText(checksumUrl, { headers, fetchImpl });
  const declared = parseChecksums(checksumText);
  if (declared.size === 0) throw new Error(`${checksumName} on ${release.tag} lists no digests`);
  const platforms = {};
  for (const [key, pattern] of Object.entries(manifest.assets.platforms)) {
    const name = assetName(pattern, version);
    const asset = release.assets.find((candidate) => candidate.name === name);
    if (!asset) throw new Error(`release ${release.tag} carries no ${name}`);
    const expected = declared.get(name);
    if (!expected) throw new Error(`${checksumName} on ${release.tag} has no line for ${name}`);
    const url = checkAssetUrl(asset.url, origins);
    if (asset.digest && asset.digest !== `sha256:${expected}`) {
      throw new Error(`${name} reads ${asset.digest} in the release and ${expected} in ${checksumName}`);
    }
    if (verifyBytes) {
      const { sha256: digest } = await fetchDigest(url, { headers, fetchImpl });
      if (digest !== expected) {
        throw new Error(`${name} hashes to ${digest} and ${checksumName} says ${expected}`);
      }
      if (asset.digest && asset.digest !== `sha256:${digest}`) {
        throw new Error(`${name} hashes to ${digest} and the release says ${asset.digest}`);
      }
    }
    platforms[key] = { name, url, sha256: expected };
  }
  return platforms;
}
function templateValues(manifest, version, tag, platforms) {
  const values = {
    class: manifest.target.class ?? manifest.package,
    package: manifest.package,
    kind: manifest.kind,
    version,
    tag,
    description: manifest.description,
    homepage: manifest.homepage,
    license: manifest.license,
    bin: manifest.bin ?? "",
    "token-env": manifest.release["token-env"] ?? "",
    url: {},
    sha256: {},
    asset: {}
  };
  const url = values.url;
  const sha = values.sha256;
  const assets = values.asset;
  for (const [key, asset] of Object.entries(platforms)) {
    url[key] = asset.url;
    sha[key] = asset.sha256;
    assets[key] = asset.name;
  }
  return values;
}
async function prepareRelease(options) {
  const {
    packageName,
    tag,
    tap,
    releaseToken = "",
    githubApiUrl = "https://api.github.com",
    fetchImpl = fetch,
    verifyBytes = false,
    log = () => {
    }
  } = options;
  const manifest = await loadManifest(tap, packageName);
  const template = await loadTemplate(tap, manifest);
  const current = await tap.readFile(manifest.target.path);
  const skipping = (reason) => ({
    skipped: true,
    reason,
    version: "",
    manifest,
    rendered: "",
    platforms: {},
    current: current?.content ?? null,
    changed: false
  });
  const version = parseTag(tag);
  if (!version) return skipping(`${tag} is not a version tag, so there is nothing to release yet`);
  const release = await fetchRelease(manifest.release, tag, { token: releaseToken, githubApiUrl, fetchImpl });
  if (!release) {
    return skipping(`the ${manifest.release.forge} host has no release tagged ${tag}, so there is nothing to release yet`);
  }
  log(`read release ${release.tag} with ${release.assets.length} assets`);
  const committed = current?.content;
  if (committed !== void 0) {
    const currentVersion = formulaVersion(committed);
    if (currentVersion === null) {
      throw new Error(`${manifest.target.path} carries no version line the action can read, so it stops rather than overwrite it`);
    }
    if (!isVersion(currentVersion)) {
      throw new Error(`${manifest.target.path} carries the version ${currentVersion}, which the action cannot order against ${version}`);
    }
    if (compareVersions(version, currentVersion) < 0) {
      throw new Error(`the tap carries ${currentVersion} and this run would write ${version}, so it stops instead of downgrading`);
    }
  }
  const headers = downloadHeaders(manifest.release, releaseToken);
  const origins = allowedOrigins(manifest.release.host, githubApiUrl);
  const platforms = await verifyAssets(manifest, version, release, { headers, origins, fetchImpl, verifyBytes });
  const count = Object.keys(platforms).length;
  log(
    verifyBytes ? `downloaded and hashed ${count} assets against ${manifest.assets.checksums}` : `checked ${count} assets against ${manifest.assets.checksums} and the release digests`
  );
  const rendered = render(template, templateValues(manifest, version, tag, platforms));
  return {
    skipped: false,
    reason: "",
    version,
    manifest,
    rendered,
    platforms,
    current: current?.content ?? null,
    changed: current?.content !== rendered
  };
}

// src/local.ts
var LocalTap = class {
  root;
  write;
  /**
   * @param root the tap checkout
   * @param options whether a write reaches the disk
   */
  constructor(root, { write: write2 = false } = {}) {
    this.root = root;
    this.write = write2;
  }
  /**
   * Reads a file from the checkout.
   * @param path the path inside the tap
   * @returns the content, or null when the file is missing
   */
  async readFile(path) {
    const full = join(this.root, path);
    if (!existsSync(full)) return null;
    return { content: await readFile(full, "utf8"), sha: "" };
  }
  /**
   * Writes a file into the checkout when the tap was opened for writing.
   * @param path the path inside the tap
   * @param content the utf8 content to write
   * @returns resolves once the file is written
   */
  async writeFile(path, content) {
    if (!this.write) throw new Error(`writing ${path} needs --write, and this run asked for a dry run`);
    const full = join(this.root, path);
    await mkdir(dirname(full), { recursive: true });
    await writeFile(full, content, "utf8");
  }
  /**
   * Answers with the branch a pull request would land on.
   * @returns the branch name
   */
  async defaultBranch() {
    return "main";
  }
  /**
   * Does nothing, because a local run has no branches to move.
   * @returns always resolves
   */
  async ensureBranch() {
  }
  /**
   * Answers with no pull request, because a local run never opens one.
   * @returns always null
   */
  async findPullRequest() {
    return null;
  }
  /**
   * Refuses to open a pull request, so nothing a local run does can reach a forge.
   * @returns always throws
   */
  async openPullRequest() {
    throw new Error("opening a pull request needs the github action, and the local cli never opens one");
  }
  /**
   * Answers with the checks this tap asks for on main.
   * A local run never opens a pull request, so nothing here reads a forge to find them.
   * @returns the checks the action requires
   */
  async requiredChecks() {
    return [...AUTO_MERGE_CHECKS];
  }
  /**
   * Refuses to turn on auto-merge, because a local run has no pull request to settle.
   * @returns always throws
   */
  async enableAutoMerge() {
    throw new Error("auto-merge needs the github action, and the local cli never turns it on");
  }
};

// src/log.ts
var MIN_SECRET_LENGTH = 6;
function redact(line, secrets) {
  return secrets.filter((secret) => typeof secret === "string" && secret.length >= MIN_SECRET_LENGTH).reduce((clean, secret) => clean.split(secret).join("***"), line);
}
function createLogger({
  secrets = [],
  write: write2 = (line) => process.stderr.write(`${line}
`)
} = {}) {
  return (line) => write2(redact(line, secrets));
}

// src/cli.ts
var USAGE = `tap-release reads the release behind a tag, checks its assets and updates a formula or a cask.

Usage
  tap-release --package <name> --tag <tag> [--print] [--check] [--write] [--json] [--verify-bytes]

Examples
  tap-release --package go-template --tag v0.1.7 --print
  tap-release --package go-template --tag v0.1.7 --check
  tap-release --package go-template --tag v0.1.7 --write
  tap-release --package go-template --tag v0.1.7 --json
  tap-release --package go-template --tag v0.1.7 --verify-bytes --check

Flags
  -p, --package <name>   package to release, matching packages/<name>.json
  -t, --tag <tag>        release tag to read, such as v0.1.7 (required)
      --root <dir>       tap checkout to read, the current directory by default
      --print            write the rendered formula or cask to stdout
      --check            exit 1 when the committed file does not match the release
      --write            write the rendered file into the checkout
      --json             print one result document on stdout
      --verify-bytes     download every asset and hash it, instead of trusting the
                         checksums file and the release digests
  -q, --quiet            print nothing but the result
  -h, --help             print this help

Environment
  RELEASE_TOKEN          token that reads a private forge release
  HOMEBREW_FORGEJO_TOKEN token the formula itself sends on download, read here as a fallback

This never opens a pull request and never pushes. It is the same work the action does,
run against the checkout you are standing in.`;
var EXIT_USAGE = 2;
var write = (line) => {
  process.stderr.write(`${line}
`);
};
function parseCommandLine(argv) {
  const { values } = parseArgs({
    args: argv,
    allowPositionals: false,
    options: {
      package: { type: "string", short: "p" },
      tag: { type: "string", short: "t" },
      root: { type: "string" },
      print: { type: "boolean", default: false },
      check: { type: "boolean", default: false },
      write: { type: "boolean", default: false },
      json: { type: "boolean", default: false },
      "verify-bytes": { type: "boolean", default: false },
      quiet: { type: "boolean", short: "q", default: false },
      help: { type: "boolean", short: "h", default: false }
    }
  });
  return values.help ? null : values;
}
function usageError(message) {
  write(`tap-release: ${message}`);
  write("");
  write(USAGE);
  process.exit(EXIT_USAGE);
}
async function main() {
  let values;
  try {
    values = parseCommandLine(process.argv.slice(2));
  } catch (error) {
    usageError(error instanceof Error ? error.message : String(error));
  }
  if (values === null) {
    process.stdout.write(`${USAGE}
`);
    process.exit(0);
  }
  if (!values.package) usageError("--package is required");
  if (!values.tag) usageError("--tag is required");
  if (values.print && values.json) usageError("--print and --json cannot share a run, pick one");
  const releaseToken = process.env.RELEASE_TOKEN ?? process.env.HOMEBREW_FORGEJO_TOKEN ?? "";
  const logger = createLogger({
    secrets: [process.env.RELEASE_TOKEN, process.env.HOMEBREW_FORGEJO_TOKEN],
    write: values.quiet ? () => {
    } : write
  });
  const root = values.root ?? process.cwd();
  const prepared = await prepareRelease({
    packageName: values.package,
    tag: values.tag,
    tap: new LocalTap(root),
    releaseToken,
    verifyBytes: values["verify-bytes"],
    log: logger
  });
  if (prepared.skipped) {
    if (values.json) {
      process.stdout.write(`${JSON.stringify({ skipped: true, reason: prepared.reason, changed: false })}
`);
    } else if (!values.quiet) {
      write(prepared.reason);
    }
    return;
  }
  if (values.write && prepared.changed) {
    await writeFile2(join2(root, prepared.manifest.target.path), prepared.rendered, "utf8");
    logger(`wrote ${prepared.manifest.target.path}`);
  }
  if (values.print) process.stdout.write(prepared.rendered);
  if (values.json) {
    process.stdout.write(`${JSON.stringify({
      skipped: false,
      package: prepared.manifest.package,
      kind: prepared.manifest.kind,
      version: prepared.version,
      target: prepared.manifest.target.path,
      changed: prepared.changed,
      assets: prepared.platforms
    })}
`);
  } else if (!values.quiet) {
    const word = prepared.changed ? "differs from" : "matches";
    write(`${prepared.manifest.target.path} ${word} the release for ${prepared.version}`);
  }
  if (values.check && prepared.changed) {
    logger(`${prepared.manifest.target.path} does not match the release, run with --write to update it`);
    process.exitCode = 1;
  }
}
try {
  await main();
} catch (error) {
  const message = error instanceof Error ? error.message : String(error);
  write(`tap-release: ${redact(message, [process.env.RELEASE_TOKEN, process.env.HOMEBREW_FORGEJO_TOKEN])}`);
  write("Run with --help to see the flags.");
  process.exitCode = 1;
}
