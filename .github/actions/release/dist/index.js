// src/index.ts
import { appendFileSync } from "node:fs";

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
import { createHash } from "node:crypto";
import { Readable } from "node:stream";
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
var AUTO_MERGE_BODY = "verified release assets and ci checks";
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
function releaseBranch(packageName, version) {
  return `release/${packageName}-${version}`;
}
function releasePage(release, tag) {
  const base = release.forge === "github" ? `https://github.com/${release.owner}/${release.repo}` : `${release.host.replace(/\/$/, "")}/${release.owner}/${release.repo}`;
  return `${base}/releases/tag/${encodeURIComponent(tag)}`;
}
function pullRequestBody(manifest, version, tag, platforms, { autoMerge = true } = {}) {
  const lines = [
    `Bumps the \`${manifest.package}\` ${manifest.kind} to ${version} from ${releasePage(manifest.release, tag)}.`,
    "",
    `Every asset below came from the release and matched \`${manifest.assets.checksums}\`.`,
    ""
  ];
  for (const [key, asset] of Object.entries(platforms)) {
    lines.push(`- ${key}: ${asset.name} sha256 ${asset.sha256}`);
  }
  lines.push("", `Merging this publishes the ${manifest.kind}.`);
  if (autoMerge) {
    lines.push(
      `Native auto-merge is on, so GitHub squash-merges it once ${AUTO_MERGE_CHECKS.map((check) => `\`${check}\``).join(" and ")} pass on \`main\`.`,
      "Pass `auto-merge: false` from the calling workflow to review it by hand instead."
    );
  } else {
    lines.push("Auto-merge is off for this run, so a person reviews it.");
  }
  return lines.join("\n");
}
function autoMergeHeadline(packageName, version) {
  return `bump ${packageName} to ${version}`;
}
async function requireChecks(tap, base) {
  const required = await tap.requiredChecks(base);
  const held = new Set(required.map((check) => check.toLowerCase()));
  const missing = AUTO_MERGE_CHECKS.filter((check) => !held.has(check));
  if (missing.length > 0) {
    throw new Error(
      `branch protection on ${base} does not require the ${missing.join(" and ")} checks, and native auto-merge would settle the pull request without them. Add them to ${base}, or run with auto-merge: false`
    );
  }
}
async function enableAutoMerge(tap, pullRequest, packageName, version, log) {
  const state = await tap.enableAutoMerge(pullRequest, {
    headline: autoMergeHeadline(packageName, version),
    body: AUTO_MERGE_BODY
  });
  const line = {
    already: `native auto-merge was already on for ${pullRequest.url}`,
    enabled: `turned on native auto-merge for ${pullRequest.url}`,
    merged: `squashed ${pullRequest.url} directly, because GitHub reported it already clean`
  }[state];
  log(line);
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
async function runRelease(options) {
  const { tap, publish = true, autoMerge = true, log = () => {
  } } = options;
  const prepared = await prepareRelease(options);
  if (prepared.skipped) {
    log(prepared.reason);
    return { version: "", changed: false, pullRequestUrl: "" };
  }
  const { version, manifest, rendered, platforms, changed } = prepared;
  const targetPath = manifest.target.path;
  const branch = releaseBranch(options.packageName, version);
  if (!changed) {
    log(`${targetPath} already carries ${version}, so nothing changed`);
    const open2 = await tap.findPullRequest(branch);
    if (!open2) return { version, changed: false, pullRequestUrl: "" };
    if (autoMerge) {
      await requireChecks(tap, await tap.defaultBranch());
      await enableAutoMerge(tap, open2, manifest.package, version, log);
    }
    return { version, changed: false, pullRequestUrl: open2.url };
  }
  if (!publish) {
    log(`${targetPath} would change to ${version}`);
    return { version, changed: true, pullRequestUrl: "" };
  }
  const base = await tap.defaultBranch();
  if (autoMerge) await requireChecks(tap, base);
  await tap.ensureBranch(branch);
  await tap.writeFile(targetPath, rendered, { branch, message: `Update ${manifest.package} to ${version}` });
  log(`wrote ${targetPath} on ${branch}`);
  const existing = await tap.findPullRequest(branch);
  if (existing) {
    log(`updated the open pull request at ${existing.url}`);
    if (autoMerge) await enableAutoMerge(tap, existing, manifest.package, version, log);
    return { version, changed: true, pullRequestUrl: existing.url };
  }
  const pullRequest = await tap.openPullRequest({
    title: `Update ${manifest.package} to ${version}`,
    body: pullRequestBody(manifest, version, options.tag, platforms, { autoMerge }),
    head: branch,
    base
  });
  log(`opened ${pullRequest.url}`);
  if (autoMerge) await enableAutoMerge(tap, pullRequest, manifest.package, version, log);
  return { version, changed: true, pullRequestUrl: pullRequest.url };
}

// src/github.ts
var AUTO_MERGE_STATE = `query ($owner: String!, $name: String!, $number: Int!) {
  repository(owner: $owner, name: $name) {
    pullRequest(number: $number) {
      id
      autoMergeRequest { enabledAt }
    }
  }
}`;
var ENABLE_AUTO_MERGE = `mutation ($pullRequestId: ID!, $headline: String!, $body: String!) {
  enablePullRequestAutoMerge(input: {
    pullRequestId: $pullRequestId
    mergeMethod: SQUASH
    commitHeadline: $headline
    commitBody: $body
  }) {
    pullRequest { autoMergeRequest { enabledAt } }
  }
}`;
var CONFLICTS = /* @__PURE__ */ new Set([409, 422]);
var CLEAN_STATUS = /* @__PURE__ */ new Set([
  "Pull request is in clean status",
  "Pull request Pull request is in clean status"
]);
var ApiError = class extends Error {
  status;
  body;
  /**
   * @param message what went wrong
   * @param status the http status the api answered with
   * @param body the body the api answered with
   */
  constructor(message, status, body) {
    super(message);
    this.name = "ApiError";
    this.status = status;
    this.body = body;
  }
  /** Says whether another run, or a person, changed the same thing first */
  get raced() {
    return CONFLICTS.has(this.status) || /already exists/i.test(this.body);
  }
};
var GraphQLError = class extends Error {
  messages;
  /**
   * @param repository the repository the call went to
   * @param messages the messages github answered with
   */
  constructor(repository, messages) {
    super(`graphql on ${repository} answered ${messages.join(", ")}`);
    this.name = "GraphQLError";
    this.messages = messages;
  }
};
function encodeRef(branch) {
  return branch.split("/").map((segment) => encodeURIComponent(segment)).join("/");
}
function encodePath(path) {
  return path.split("/").map((segment) => encodeURIComponent(segment)).join("/");
}
function pullNumber(url) {
  const match = /\/(\d+)\/?$/.exec(url);
  const number = match?.[1];
  return number === void 0 ? null : Number(number);
}
function readRefPath(branch) {
  return `/git/ref/heads/${encodeRef(branch)}`;
}
function updateRefPath(branch) {
  return `/git/refs/heads/${encodeRef(branch)}`;
}
var GitHubTap = class {
  repository;
  token;
  apiUrl;
  fetchImpl;
  /**
   * @param options the repository, a token that can write to it, and an api base
   */
  constructor({ repository, token, apiUrl = "https://api.github.com", fetchImpl = fetch }) {
    this.repository = repository;
    this.token = token;
    this.apiUrl = checkBaseUrl(apiUrl);
    this.fetchImpl = fetchImpl;
  }
  /**
   * Calls the rest api and answers with the parsed body, or null on a 404.
   * @param method the http method
   * @param path the api path, starting at the repository
   * @param body the json body to send
   * @returns the parsed body, or null when the api has no such resource
   */
  async call(method, path, body) {
    const response = await this.fetchImpl(`${this.apiUrl}/repos/${this.repository}${path}`, {
      method,
      headers: {
        Accept: "application/vnd.github+json",
        Authorization: `Bearer ${this.token}`,
        "X-GitHub-Api-Version": "2022-11-28",
        ...body === void 0 ? {} : { "Content-Type": "application/json" }
      },
      body: body === void 0 ? void 0 : JSON.stringify(body),
      redirect: "follow"
    });
    if (response.status === 404) return null;
    if (response.status === 204) return null;
    if (!response.ok) {
      throw new ApiError(
        `${method} ${path} on ${this.repository} answered ${response.status} ${response.statusText}`,
        response.status,
        await response.text().catch(() => "")
      );
    }
    return await response.json();
  }
  /**
   * Calls the graphql api, which is the only way to ask for native auto-merge.
   * @param query the document to run
   * @param variables the values the document names
   * @returns the data the answer carries
   */
  async graphql(query, variables) {
    const response = await this.fetchImpl(`${this.apiUrl}/graphql`, {
      method: "POST",
      headers: {
        Accept: "application/vnd.github+json",
        Authorization: `Bearer ${this.token}`,
        "Content-Type": "application/json"
      },
      body: JSON.stringify({ query, variables }),
      redirect: "follow"
    });
    const text = await response.text();
    if (!response.ok) {
      throw new ApiError(
        `POST /graphql on ${this.repository} answered ${response.status} ${response.statusText}`,
        response.status,
        text
      );
    }
    const answer = JSON.parse(text);
    if (answer.errors && answer.errors.length > 0) {
      const messages = answer.errors.map((error) => error.message ?? "an error with no message");
      throw new GraphQLError(this.repository, messages);
    }
    if (answer.data === void 0) throw new Error(`graphql on ${this.repository} answered no data`);
    return answer.data;
  }
  /**
   * Reads a file at the head of a branch.
   * @param path the path inside the repository
   * @param ref the branch or tag to read, the default branch by default
   * @returns the utf8 content and blob sha, or null when the file is missing
   */
  async readFile(path, ref) {
    const query = ref ? `?ref=${encodeURIComponent(ref)}` : "";
    const document = await this.call("GET", `/contents/${encodePath(path)}${query}`);
    if (!document || document.type !== "file" || document.content === void 0) return null;
    return {
      content: Buffer.from(document.content, document.encoding === "base64" ? "base64" : "utf8").toString("utf8"),
      sha: document.sha ?? ""
    };
  }
  /**
   * Writes a file to a branch, committing with the given message.
   * A run that lost the race reads the file back and stops when the content already matches.
   * @param path the path inside the repository
   * @param content the utf8 content to write
   * @param options the branch to commit onto and the commit message
   * @returns resolves once the commit exists
   */
  async writeFile(path, content, { branch, message }) {
    let existing = await this.readFile(path, branch);
    if (existing?.content === content) return;
    for (let attempt = 0; attempt < 2; attempt++) {
      try {
        await this.call("PUT", `/contents/${encodePath(path)}`, {
          message,
          content: Buffer.from(content, "utf8").toString("base64"),
          branch,
          ...existing ? { sha: existing.sha } : {}
        });
        return;
      } catch (error) {
        if (!(error instanceof ApiError) || !error.raced || attempt > 0) throw error;
        existing = await this.readFile(path, branch);
        if (existing?.content === content) return;
      }
    }
  }
  /**
   * Answers with the name of the branch pull requests land on.
   * @returns the default branch name
   */
  async defaultBranch() {
    const document = await this.call("GET", "");
    return document?.default_branch ?? "main";
  }
  /**
   * Makes the branch sit at the head of the default branch, whether it exists or not.
   * A branch left over from an earlier run moves back to the base, so the new commit never
   * stacks on what it was holding. A branch another run just created is confirmed and reset,
   * rather than reported as a failure.
   * @param branch the branch to prepare
   * @returns resolves once the branch sits at the base head
   */
  async ensureBranch(branch) {
    const base = await this.defaultBranch();
    const head = await this.call("GET", readRefPath(base));
    const baseSha = head?.object?.sha;
    if (!baseSha) throw new Error(`${this.repository} has no ${base} branch to cut ${branch} from`);
    if (await this.call("GET", readRefPath(branch))) {
      await this.resetBranch(branch, baseSha);
      return;
    }
    try {
      await this.call("POST", "/git/refs", { ref: `refs/heads/${branch}`, sha: baseSha });
    } catch (error) {
      if (!(error instanceof ApiError) || !error.raced) throw error;
      if (!await this.call("GET", readRefPath(branch))) throw error;
      await this.resetBranch(branch, baseSha);
    }
  }
  /**
   * Points an existing branch at a commit, whatever it was pointing at before.
   * @param branch the branch to move
   * @param sha the commit it has to sit at
   * @returns resolves once the branch moved
   */
  async resetBranch(branch, sha) {
    await this.call("PATCH", updateRefPath(branch), { sha, force: true });
  }
  /**
   * Looks for the open pull request whose head is a given branch.
   * @param branch the head branch to match
   * @returns the pull request, or null when there is none open
   */
  async findPullRequest(branch) {
    const owner = this.repository.split("/")[0] ?? "";
    const found = await this.call(
      "GET",
      `/pulls?state=open&head=${encodeURIComponent(`${owner}:${branch}`)}`
    );
    const first = Array.isArray(found) ? found[0] : void 0;
    if (!first?.html_url) return null;
    const number = first.number ?? pullNumber(first.html_url);
    return { url: first.html_url, ...number === null ? {} : { number } };
  }
  /**
   * Opens a pull request, and answers with the one already open when another run got there first.
   * This never merges, because merging waits for the checks branch protection names.
   * @param input the title, body, head branch and base branch of the pull request
   * @returns the pull request that now exists
   */
  async openPullRequest(input) {
    try {
      const document = await this.call("POST", "/pulls", input);
      if (!document?.html_url) throw new Error(`the pull request for ${input.head} came back without a url`);
      const number = document.number ?? pullNumber(document.html_url);
      return { url: document.html_url, ...number === null ? {} : { number } };
    } catch (error) {
      if (!(error instanceof ApiError) || !error.raced) throw error;
      const found = await this.findPullRequest(input.head);
      if (!found) throw error;
      return found;
    }
  }
  /**
   * Reads the status checks branch protection requires on a branch, once the repository itself
   * allows auto-merge. Both are errors when missing, because a pull request opened first would
   * only fail at the mutation, after the branch and the pull request already exist.
   * @param branch the branch to read
   * @returns the required check contexts
   */
  async requiredChecks(branch) {
    const repository = await this.call("GET", "");
    if (repository?.allow_auto_merge !== true) {
      throw new Error(
        `${this.repository} does not allow auto-merge, and GitHub would refuse to settle a pull request there. Turn it on under Settings, General, Pull requests, or run with auto-merge: false`
      );
    }
    const document = await this.call("GET", `/branches/${encodeRef(branch)}/protection`);
    if (!document) {
      throw new Error(
        `${this.repository} protects no ${branch} branch, and native auto-merge waits on the ${AUTO_MERGE_CHECKS.join(" and ")} checks there`
      );
    }
    const status = document.required_status_checks;
    if (!status) return [];
    const contexts = [
      ...status.contexts ?? [],
      ...(status.checks ?? []).map((check) => check.context ?? "")
    ];
    return [...new Set(contexts.filter((context) => context !== ""))];
  }
  /**
   * Asks github to squash-merge a pull request once its required checks pass, never before.
   * The state comes first, so a repeated run leaves an enabled pull request as it found it.
   * A pull request github already calls clean is the one case that takes the merge endpoint
   * instead, and only when github answers with that exact refusal. Every other refusal stays
   * fatal, so a missing permission or an unmergeable branch never turns into a merge attempt.
   * @param pullRequest the pull request to settle
   * @param options the commit headline and body
   * @returns how the pull request came to be settled
   */
  async enableAutoMerge(pullRequest, options) {
    const { headline, body } = options;
    const number = pullRequest.number ?? pullNumber(pullRequest.url);
    if (number === null) throw new Error(`the pull request at ${pullRequest.url} carries no number to settle`);
    const [owner = "", name = ""] = this.repository.split("/");
    const state = await this.graphql(AUTO_MERGE_STATE, { owner, name, number });
    const found = state.repository?.pullRequest;
    if (!found?.id) throw new Error(`${this.repository} has no pull request ${number} to settle`);
    if (found.autoMergeRequest) return "already";
    try {
      await this.graphql(ENABLE_AUTO_MERGE, {
        pullRequestId: found.id,
        headline,
        body
      });
      return "enabled";
    } catch (error) {
      const messages = error instanceof GraphQLError ? error.messages : [];
      const clean = messages.length === 1 && messages[0] !== void 0 && CLEAN_STATUS.has(messages[0]);
      if (!clean) throw error;
    }
    await this.squashMerge(number, options);
    return "merged";
  }
  /**
   * Merges a pull request on the spot, which branch protection still enforces.
   * This runs only for a pull request github already called clean, so nothing here waits on a check.
   * @param number the pull request number
   * @param options the commit headline and body
   * @returns resolves once the merge landed
   */
  async squashMerge(number, { headline, body }) {
    const document = await this.call("PUT", `/pulls/${number}/merge`, {
      merge_method: "squash",
      commit_title: headline,
      commit_message: body
    });
    if (document?.merged !== true) {
      throw new Error(
        `${this.repository} did not merge pull request ${number}: ${document?.message ?? "the api gave no reason"}`
      );
    }
  }
};

// src/inputs.ts
var PREFIX = "INPUT_";
function readInput(name, env = process.env) {
  const value = env[`${PREFIX}${name.replaceAll(" ", "_").toUpperCase()}`];
  return value && value.trim() !== "" ? value.trim() : void 0;
}
function readRepository(name, env = process.env) {
  const value = readInput(name, env);
  return value === void 0 ? void 0 : checkRepository(value);
}
function readBoolean(name, env = process.env, fallback = false) {
  const value = readInput(name, env);
  if (value === void 0) return fallback;
  if (value.toLowerCase() === "true") return true;
  if (value.toLowerCase() === "false") return false;
  throw new Error(`the ${name} input must be true or false`);
}

// src/log.ts
var MIN_SECRET_LENGTH = 6;
function redact(line, secrets2) {
  return secrets2.filter((secret) => typeof secret === "string" && secret.length >= MIN_SECRET_LENGTH).reduce((clean, secret) => clean.split(secret).join("***"), line);
}
function createLogger({
  secrets: secrets2 = [],
  write = (line) => process.stderr.write(`${line}
`)
} = {}) {
  return (line) => write(redact(line, secrets2));
}

// src/index.ts
var DEFAULT_TAP_REPOSITORY = "nathandaven/homebrew-tap";
var secrets = [];
function fail(message) {
  process.stdout.write(`::error::${redact(message, secrets).replaceAll("\n", "%0A")}
`);
  process.exitCode = 1;
}
function setOutputs(outputs) {
  const lines = Object.entries(outputs).map(([name, value]) => `${name}=${value}
`).join("");
  const file = process.env.GITHUB_OUTPUT;
  if (file) {
    appendFileSync(file, lines);
    return;
  }
  process.stdout.write(lines);
}
async function main() {
  const packageName = readInput("package");
  const tapToken = readInput("tap-token");
  const tapRepository = readRepository("tap-repository") ?? DEFAULT_TAP_REPOSITORY;
  const tag = readInput("tag") ?? process.env.GITHUB_REF_NAME;
  const releaseToken = readInput("release-token") ?? "";
  const autoMerge = readBoolean("auto-merge", process.env, true);
  const verifyBytes = readBoolean("verify-bytes", process.env, false);
  secrets.push(tapToken, releaseToken);
  const log = createLogger({ secrets, write: (line) => process.stdout.write(`${line}
`) });
  if (!packageName) throw new Error("the package input is required");
  if (!tag) throw new Error("the tag input is empty and GITHUB_REF_NAME is not set");
  if (!tapToken) throw new Error("the tap-token input is required");
  const result = await runRelease({
    packageName,
    tag,
    tap: new GitHubTap({ repository: tapRepository, token: tapToken }),
    releaseToken,
    autoMerge,
    verifyBytes,
    log
  });
  setOutputs({
    version: result.version,
    changed: String(result.changed),
    "pull-request-url": result.pullRequestUrl
  });
}
try {
  await main();
} catch (error) {
  fail(error instanceof Error ? error.message : String(error));
}
