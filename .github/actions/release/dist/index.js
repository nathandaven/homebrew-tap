// src/index.ts
import { appendFileSync } from "node:fs";

// src/github.ts
function refPath(branch) {
  const encoded = branch.split("/").map((segment) => encodeURIComponent(segment)).join("/");
  return `/git/ref/heads/${encoded}`;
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
    this.apiUrl = apiUrl.replace(/\/$/, "");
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
      throw new Error(`${method} ${path} on ${this.repository} answered ${response.status} ${response.statusText}`);
    }
    return await response.json();
  }
  /**
   * Reads a file at the head of a branch.
   * @param path the path inside the repository
   * @param ref the branch or tag to read, the default branch by default
   * @returns the utf8 content and blob sha, or null when the file is missing
   */
  async readFile(path, ref) {
    const query = ref ? `?ref=${encodeURIComponent(ref)}` : "";
    const document = await this.call("GET", `/contents/${path}${query}`);
    if (!document || document.type !== "file" || document.content === void 0) return null;
    return {
      content: Buffer.from(document.content, document.encoding === "base64" ? "base64" : "utf8").toString("utf8"),
      sha: document.sha ?? ""
    };
  }
  /**
   * Writes a file to a branch, committing with the given message.
   * @param path the path inside the repository
   * @param content the utf8 content to write
   * @param options the branch to commit onto and the commit message
   * @returns resolves once the commit exists
   */
  async writeFile(path, content, { branch, message }) {
    const existing = await this.readFile(path, branch);
    await this.call("PUT", `/contents/${path}`, {
      message,
      content: Buffer.from(content, "utf8").toString("base64"),
      branch,
      ...existing ? { sha: existing.sha } : {}
    });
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
   * Creates the branch at the head of the default branch, and leaves an existing one alone.
   * @param branch the branch to create
   * @returns resolves once the branch exists
   */
  async ensureBranch(branch) {
    const base = await this.defaultBranch();
    const head = await this.call("GET", `${refPath(base)}`);
    const baseSha = head?.object?.sha;
    if (!baseSha) throw new Error(`${this.repository} has no ${base} branch to cut ${branch} from`);
    const existing = await this.call("GET", `${refPath(branch)}`);
    if (existing) {
      await this.call("PATCH", `${refPath(branch)}`, { sha: baseSha, force: true });
      return;
    }
    await this.call("POST", "/git/refs", { ref: `refs/heads/${branch}`, sha: baseSha });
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
    return first?.html_url ? { url: first.html_url } : null;
  }
  /**
   * Opens a pull request. This never merges, because a person reviews the formula.
   * @param input the title, body, head branch and base branch of the pull request
   * @returns the pull request that now exists
   */
  async openPullRequest(input) {
    const document = await this.call("POST", "/pulls", input);
    if (!document?.html_url) throw new Error(`the pull request for ${input.head} came back without a url`);
    return { url: document.html_url };
  }
};

// src/inputs.ts
var PREFIX = "INPUT_";
function readInput(name, env = process.env) {
  const value = env[`${PREFIX}${name.replaceAll(" ", "_").toUpperCase()}`];
  return value && value.trim() !== "" ? value.trim() : void 0;
}

// src/log.ts
var MIN_SECRET_LENGTH = 6;
function redact(line, secrets) {
  return secrets.filter((secret) => typeof secret === "string" && secret.length >= MIN_SECRET_LENGTH).reduce((clean, secret) => clean.split(secret).join("***"), line);
}
function createLogger({
  secrets = [],
  write = (line) => process.stderr.write(`${line}
`)
} = {}) {
  return (line) => write(redact(line, secrets));
}

// src/download.ts
import { createHash } from "node:crypto";
import { Readable } from "node:stream";
var MAX_ASSET_BYTES = 8 * 1024 * 1024 * 1024;
var MAX_CHECKSUM_BYTES = 4 * 1024 * 1024;
async function open(url, { headers = {}, fetchImpl = fetch }) {
  const response = await fetchImpl(url, { headers, redirect: "follow" });
  if (!response.ok) {
    throw new Error(`GET ${url} answered ${response.status} ${response.statusText}`);
  }
  return response;
}
async function fetchDigest(url, { maxBytes = MAX_ASSET_BYTES, ...options } = {}) {
  const response = await open(url, options);
  const declared = Number(response.headers.get("content-length") ?? 0);
  if (declared > maxBytes) {
    throw new Error(`GET ${url} declares ${declared} bytes, which is past the ${maxBytes} byte cap`);
  }
  if (!response.body) throw new Error(`GET ${url} answered with no body`);
  const hash = createHash("sha256");
  let bytes = 0;
  for await (const chunk of Readable.fromWeb(response.body)) {
    bytes += chunk.length;
    if (bytes > maxBytes) {
      throw new Error(`GET ${url} ran past the ${maxBytes} byte cap`);
    }
    hash.update(chunk);
  }
  return { sha256: hash.digest("hex"), bytes };
}
async function fetchText(url, { maxBytes = MAX_CHECKSUM_BYTES, ...options } = {}) {
  const response = await open(url, options);
  if (!response.body) throw new Error(`GET ${url} answered with no body`);
  const chunks = [];
  let bytes = 0;
  for await (const chunk of Readable.fromWeb(response.body)) {
    bytes += chunk.length;
    if (bytes > maxBytes) {
      throw new Error(`GET ${url} ran past the ${maxBytes} byte cap, so it is not a checksums file`);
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
async function fetchRelease(release, tag, { token = "", githubApiUrl = "https://api.github.com", fetchImpl = fetch } = {}) {
  if (!FORGES.has(release.forge)) {
    throw new Error(`the manifest asks for a ${release.forge} release, and the action reads github or forgejo`);
  }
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
var FORMULA_VERSION = /^\s*version\s+"([^"]+)"\s*$/m;
function parseTag(tag) {
  const match = String(tag ?? "").match(TAG);
  return match?.[1] ?? null;
}
function parseVersion(version) {
  const [core = "", tail = ""] = version.split("+");
  const [numbers = "", prerelease = ""] = core.split("-");
  return {
    numbers: numbers.split(".").map((part) => Number.parseInt(part, 10) || 0),
    prerelease: prerelease ? prerelease.split(".") : []
  };
  void tail;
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
  return manifest;
}
async function loadManifest(tap, packageName) {
  const path = `packages/${packageName}.json`;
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
async function verifyAssets(manifest, version, release, { headers, fetchImpl = fetch }) {
  const checksumName = manifest.assets.checksums;
  const checksumAsset = release.assets.find((asset) => asset.name === checksumName);
  if (!checksumAsset) throw new Error(`release ${release.tag} carries no ${checksumName}`);
  const checksumText = await fetchText(checksumAsset.url, { headers, fetchImpl });
  const declared = parseChecksums(checksumText);
  if (declared.size === 0) throw new Error(`${checksumName} on ${release.tag} lists no digests`);
  const platforms = {};
  for (const [key, pattern] of Object.entries(manifest.assets.platforms)) {
    const name = assetName(pattern, version);
    const asset = release.assets.find((candidate) => candidate.name === name);
    if (!asset) throw new Error(`release ${release.tag} carries no ${name}`);
    const expected = declared.get(name);
    if (!expected) throw new Error(`${checksumName} on ${release.tag} has no line for ${name}`);
    const { sha256: digest } = await fetchDigest(asset.url, { headers, fetchImpl });
    if (digest !== expected) {
      throw new Error(`${name} hashes to ${digest} and ${checksumName} says ${expected}`);
    }
    if (asset.digest && asset.digest !== `sha256:${digest}`) {
      throw new Error(`${name} hashes to ${digest} and the release says ${asset.digest}`);
    }
    platforms[key] = { name, url: asset.url, sha256: digest };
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
function pullRequestBody(manifest, version, tag, platforms) {
  const lines = [
    `Bumps the \`${manifest.package}\` ${manifest.kind} to ${version} from ${releasePage(manifest.release, tag)}.`,
    "",
    `Every asset below came from the release and matched \`${manifest.assets.checksums}\`.`,
    ""
  ];
  for (const [key, asset] of Object.entries(platforms)) {
    lines.push(`- ${key}: ${asset.name} sha256 ${asset.sha256}`);
  }
  lines.push("", `Merging this publishes the ${manifest.kind}. The action never merges it.`);
  return lines.join("\n");
}
async function prepareRelease(options) {
  const {
    packageName,
    tag,
    tap,
    releaseToken = "",
    githubApiUrl = "https://api.github.com",
    fetchImpl = fetch,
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
  const headers = forgeHeaders(manifest.release, releaseToken);
  const platforms = await verifyAssets(manifest, version, release, { headers, fetchImpl });
  log(`verified ${Object.keys(platforms).length} assets against ${manifest.assets.checksums}`);
  const rendered = render(template, templateValues(manifest, version, tag, platforms));
  const currentVersion = formulaVersion(current?.content);
  if (currentVersion && compareVersions(version, currentVersion) < 0) {
    throw new Error(`the tap carries ${currentVersion} and this run would write ${version}, so it stops instead of downgrading`);
  }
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
  const { tap, publish = true, log = () => {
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
    return { version, changed: false, pullRequestUrl: open2?.url ?? "" };
  }
  if (!publish) {
    log(`${targetPath} would change to ${version}`);
    return { version, changed: true, pullRequestUrl: "" };
  }
  await tap.ensureBranch(branch);
  await tap.writeFile(targetPath, rendered, { branch, message: `Update ${manifest.package} to ${version}` });
  log(`wrote ${targetPath} on ${branch}`);
  const existing = await tap.findPullRequest(branch);
  if (existing) {
    log(`updated the open pull request at ${existing.url}`);
    return { version, changed: true, pullRequestUrl: existing.url };
  }
  const pullRequest = await tap.openPullRequest({
    title: `Update ${manifest.package} to ${version}`,
    body: pullRequestBody(manifest, version, options.tag, platforms),
    head: branch,
    base: await tap.defaultBranch()
  });
  log(`opened ${pullRequest.url}`);
  return { version, changed: true, pullRequestUrl: pullRequest.url };
}

// src/index.ts
var DEFAULT_TAP_REPOSITORY = "nathandaven/homebrew-tap";
function fail(message) {
  process.stdout.write(`::error::${message.replaceAll("\n", "%0A")}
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
  const tapRepository = readInput("tap-repository") ?? DEFAULT_TAP_REPOSITORY;
  const tag = readInput("tag") ?? process.env.GITHUB_REF_NAME;
  const releaseToken = readInput("release-token") ?? "";
  const log = createLogger({ secrets: [tapToken, releaseToken], write: (line) => process.stdout.write(`${line}
`) });
  if (!packageName) throw new Error("the package input is required");
  if (!tag) throw new Error("the tag input is empty and GITHUB_REF_NAME is not set");
  if (!tapToken) throw new Error("the tap-token input is required");
  const result = await runRelease({
    packageName,
    tag,
    tap: new GitHubTap({ repository: tapRepository, token: tapToken }),
    releaseToken,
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
