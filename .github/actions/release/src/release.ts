import { fetchDigest, fetchText, parseChecksums } from "./download.ts"
import { downloadHeaders, fetchRelease } from "./forge.ts"
import type { ForgeRelease, ForgeReleaseSource } from "./forge.ts"
import { checkPackageName, checkRepository, checkTargetPath, checkTemplatePath } from "./paths.ts"
import { README_PATH, packageTable, replacePackages } from "./readme.ts"
import { render } from "./template.ts"
import type { TemplateValues } from "./template.ts"
import { allowedOrigins, checkAssetUrl, checkBaseUrl } from "./urls.ts"
import { compareVersions, formulaVersion, isVersion, parseTag } from "./version.ts"

/** The two things the tap holds, which decide where a template renders to */
const KINDS = new Set(["formula", "cask"])

/** The manifest keys every package must carry, whatever kind it is */
const REQUIRED_KEYS = ["package", "kind", "description", "homepage", "license", "target", "release", "assets"]

/** The longest description Homebrew takes, which its own audit enforces */
const MAX_DESCRIPTION_LENGTH = 80

/** A ruby class name, which lands in the rendered file as written */
const CLASS_NAME = /^[A-Z][A-Za-z0-9]*$/

/** A binary name, which lands in the rendered file inside bin.install */
const BINARY_NAME = /^[A-Za-z0-9][A-Za-z0-9._+-]*$/

/** An environment variable name, which lands in the rendered file inside ENV["..."] */
const ENV_NAME = /^[A-Z][A-Z0-9_]*$/

/** Where a package renders to, and what renders it */
export interface PackageTarget {
  path: string
  template: string
  class?: string
}

/** One package the tap knows how to release */
export interface PackageManifest {
  package: string
  kind: string
  description: string
  homepage: string
  license: string
  // one binary, or several when a project ships a client and a daemon
  bin?: string | string[]
  target: PackageTarget
  release: ForgeReleaseSource
  assets: { checksums: string; platforms: Record<string, string> }
}

/** A file the tap holds */
export interface TapFile {
  content: string
  sha: string
}

/** The checks branch protection requires on the tap, which native auto-merge waits for */
export const AUTO_MERGE_CHECKS = ["action", "formula"]

/** The body native auto-merge puts on the squash commit */
const AUTO_MERGE_BODY = "verified release assets and ci checks"

/** An open pull request */
export interface PullRequest {
  url: string
  number?: number
}

/** What a tap needs to turn native auto-merge on */
export interface AutoMergeOptions {
  headline: string
  body: string
}

/**
 * How a pull request came to be settled.
 * `already` means an earlier run got there, `enabled` means GitHub holds the merge until
 * the checks pass, and `merged` means GitHub reported the pull request clean already and
 * the squash landed on the spot.
 */
export type AutoMergeState = "already" | "enabled" | "merged"

/** A tap the action can read a package out of */
export interface Tap {
  readFile(path: string, ref?: string): Promise<TapFile | null>
  listFiles(directory: string): Promise<string[]>
}

/** A tap the action can also write a formula pull request to */
export interface WritableTap extends Tap {
  writeFile(path: string, content: string, options: { branch: string; message: string }): Promise<void>
  defaultBranch(): Promise<string>
  ensureBranch(branch: string): Promise<void>
  findPullRequest(branch: string): Promise<PullRequest | null>
  openPullRequest(input: { title: string; body: string; head: string; base: string }): Promise<PullRequest>
  requiredChecks(branch: string): Promise<string[]>
  enableAutoMerge(pullRequest: PullRequest, options: AutoMergeOptions): Promise<AutoMergeState>
}

/** One asset, downloaded and proved against the checksums file */
export interface VerifiedAsset {
  name: string
  url: string
  sha256: string
}

/** What a run needs to read and verify a release */
export interface PrepareOptions {
  packageName: string
  tag: string
  tap: Tap
  releaseToken?: string
  githubApiUrl?: string
  fetchImpl?: typeof fetch
  verifyBytes?: boolean
  log?: (line: string) => void
}

/** What a run with write access needs */
export interface RunOptions extends PrepareOptions {
  tap: WritableTap
  publish?: boolean
  autoMerge?: boolean
  // how a brew command names this tap, which the readme spells out
  tapName?: string
}

/** What a run did */
export interface ReleaseResult {
  version: string
  changed: boolean
  pullRequestUrl: string
}

/** Everything a run worked out, before anything is written */
export interface PreparedRelease {
  skipped: boolean
  reason: string
  version: string
  manifest: PackageManifest
  rendered: string
  platforms: Record<string, VerifiedAsset>
  current: string | null
  changed: boolean
}

/**
 * Reads the binaries a manifest installs, whichever way it spelled them.
 * @param manifest the manifest holding the bin field
 * @param where the file or package the error names
 * @returns the binary names, in the order the manifest lists them
 */
function binaries(manifest: Partial<PackageManifest>, where: string): string[] {
  const declared: unknown[] = Array.isArray(manifest.bin) ? manifest.bin : manifest.bin === undefined ? [] : [manifest.bin]
  if (declared.length === 0) throw new Error(`${where} names an empty bin list, so the formula would install nothing`)
  return declared.map((name) => {
    if (typeof name !== "string" || !BINARY_NAME.test(name)) {
      throw new Error(`${where} names the binary ${String(name)}, and a binary name is letters, digits or one of . - _ +`)
    }
    return name
  })
}

/**
 * Checks the shape of a manifest, so a bad one fails before a download.
 * @param manifest the parsed manifest
 * @param packageName the package the caller asked for
 * @param path the file the manifest came from
 * @returns the manifest, once it checks out
 */
function checkManifest(manifest: Partial<PackageManifest>, packageName: string, path: string): PackageManifest {
  const missing = REQUIRED_KEYS.filter((key) => manifest[key as keyof PackageManifest] === undefined)
  if (missing.length > 0) throw new Error(`${path} is missing ${missing.join(", ")}`)
  if (manifest.package !== packageName) throw new Error(`${path} declares the package ${manifest.package}`)
  if (!KINDS.has(String(manifest.kind))) {
    throw new Error(`${path} asks for the kind ${manifest.kind}, and the tap holds formula or cask`)
  }
  // only a formula installs a binary, so a cask carries no bin and must not be asked for one
  if (manifest.kind === "formula" && manifest.bin === undefined) {
    throw new Error(`${path} is a formula and carries no bin`)
  }
  if (manifest.bin !== undefined) binaries(manifest, path)

  const description = String(manifest.description)
  if (description.length > MAX_DESCRIPTION_LENGTH) {
    throw new Error(`${path} has a ${description.length} character description, and brew audit takes ${MAX_DESCRIPTION_LENGTH}`)
  }
  if (!/^[A-Z]/.test(description)) {
    throw new Error(`${path} has a description that does not start with a capital, and brew audit asks for one`)
  }

  const target = manifest.target
  if (typeof target !== "object" || target === null) throw new Error(`${path} has no target object`)
  const release = manifest.release
  if (typeof release !== "object" || release === null) throw new Error(`${path} has no release object`)

  // every path is checked before it is read or written, so nothing can step outside the tap
  const checked: PackageManifest = {
    ...(manifest as PackageManifest),
    target: {
      ...target,
      path: checkTargetPath(String(target.path), String(manifest.kind)),
      template: checkTemplatePath(String(target.template)),
    },
    release: { ...release, host: String(release.host ?? "") },
  }

  if (checked.target.class !== undefined && !CLASS_NAME.test(checked.target.class)) {
    throw new Error(`${path} names the class ${checked.target.class}, and a ruby class is letters and digits`)
  }
  checkRepository(`${checked.release.owner}/${checked.release.repo}`)
  if (checked.release.forge === "forgejo") checkBaseUrl(checked.release.host)

  const tokenEnv = checked.release["token-env"]
  if (tokenEnv !== undefined && !ENV_NAME.test(tokenEnv)) {
    throw new Error(`${path} names the token variable ${tokenEnv}, and a variable name is capitals, digits and underscores`)
  }
  return checked
}

/**
 * Reads and checks a package manifest out of the tap.
 * @param tap the tap to read from
 * @param packageName the package to load
 * @returns the checked manifest
 */
export async function loadManifest(tap: Tap, packageName: string): Promise<PackageManifest> {
  const path = `packages/${checkPackageName(packageName)}.json`
  const file = await tap.readFile(path)
  if (!file) throw new Error(`the tap has no ${path}, so there is nothing to release`)
  return checkManifest(JSON.parse(file.content) as Partial<PackageManifest>, packageName, path)
}

/**
 * Reads the ruby template a package renders into.
 * @param tap the tap to read from
 * @param manifest the package manifest
 * @returns the template text
 */
/**
 * Reads every package manifest the tap holds.
 * @param tap the tap to read from
 * @returns the checked manifests, in the order the tap lists them
 */
export async function loadAllManifests(tap: Tap): Promise<PackageManifest[]> {
  const names = (await tap.listFiles("packages"))
    .filter((name) => name.endsWith(".json"))
    .map((name) => name.slice(0, -".json".length))
  return Promise.all(names.map((name) => loadManifest(tap, name)))
}

/**
 * Reads the ruby template a package renders into.
 * @param tap the tap to read from
 * @param manifest the package manifest
 * @returns the template text
 */
export async function loadTemplate(tap: Tap, manifest: PackageManifest): Promise<string> {
  const path = manifest.target.template
  const file = await tap.readFile(path)
  if (!file) throw new Error(`the manifest names ${path} as its template and the tap has no such file`)
  return file.content
}

/**
 * Expands the {version} placeholder an asset name pattern carries.
 * @param pattern the asset name pattern
 * @param version the version to put in
 * @returns the asset name
 */
export function assetName(pattern: string, version: string): string {
  return pattern.replaceAll("{version}", version)
}

/**
 * Checks every declared asset against the checksums file the release publishes, and against the
 * digest the forge reports when it has one. No platform binary comes down unless the caller asks
 * for the bytes, so a release run stays cheap and the runner never holds a whole app bundle.
 * @param manifest the package manifest
 * @param version the version being released
 * @param release the forge release
 * @param options the headers to send, the fetch to use, and whether to hash the bytes too
 * @returns one checked asset per platform
 */
export async function verifyAssets(
  manifest: PackageManifest,
  version: string,
  release: ForgeRelease,
  { headers, origins, fetchImpl = fetch, verifyBytes = false }: {
    headers: Record<string, string>
    origins: string[]
    fetchImpl?: typeof fetch
    verifyBytes?: boolean
  },
): Promise<Record<string, VerifiedAsset>> {
  const checksumName = manifest.assets.checksums
  const checksumAsset = release.assets.find((asset) => asset.name === checksumName)
  if (!checksumAsset) throw new Error(`release ${release.tag} carries no ${checksumName}`)

  // a token only travels to an origin the manifest and the forge name, whatever the api hands back
  const checksumUrl = checkAssetUrl(checksumAsset.url, origins)
  const checksumText = await fetchText(checksumUrl, { headers, fetchImpl })
  const declared = parseChecksums(checksumText)
  if (declared.size === 0) throw new Error(`${checksumName} on ${release.tag} lists no digests`)

  const platforms: Record<string, VerifiedAsset> = {}
  for (const [key, pattern] of Object.entries(manifest.assets.platforms)) {
    const name = assetName(pattern, version)
    const asset = release.assets.find((candidate) => candidate.name === name)
    if (!asset) throw new Error(`release ${release.tag} carries no ${name}`)

    const expected = declared.get(name)
    if (!expected) throw new Error(`${checksumName} on ${release.tag} has no line for ${name}`)

    const url = checkAssetUrl(asset.url, origins)

    // the forge digest costs no download, so a disagreement with the checksums file stops the run
    if (asset.digest && asset.digest !== `sha256:${expected}`) {
      throw new Error(`${name} reads ${asset.digest} in the release and ${expected} in ${checksumName}`)
    }

    if (verifyBytes) {
      // streamed, because a cask holds a whole app bundle
      const { sha256: digest } = await fetchDigest(url, { headers, fetchImpl })
      if (digest !== expected) {
        throw new Error(`${name} hashes to ${digest} and ${checksumName} says ${expected}`)
      }
      if (asset.digest && asset.digest !== `sha256:${digest}`) {
        throw new Error(`${name} hashes to ${digest} and the release says ${asset.digest}`)
      }
    }

    platforms[key] = { name, url, sha256: expected }
  }
  return platforms
}

/**
 * Builds the values a ruby template fills in.
 * @param manifest the package manifest
 * @param version the version being released
 * @param tag the release tag
 * @param platforms the verified assets
 * @returns the template values
 */
export function templateValues(
  manifest: PackageManifest,
  version: string,
  tag: string,
  platforms: Record<string, VerifiedAsset>,
): TemplateValues {
  const declared = manifest.bin === undefined ? [] : binaries(manifest, manifest.package)
  const values: TemplateValues = {
    class: manifest.target.class ?? manifest.package,
    package: manifest.package,
    kind: manifest.kind,
    version,
    tag,
    description: manifest.description,
    homepage: manifest.homepage,
    license: manifest.license,
    // bin names the first binary, so a short template still has one, and bins is the
    // whole quoted argument list that bin.install takes
    bin: declared[0] ?? "",
    bins: declared.map((name) => `"${name}"`).join(", "),
    "token-env": manifest.release["token-env"] ?? "",
    url: {},
    // a cask url has to carry the version stanza rather than the version, or brew audit
    // reads it as a url that never changes and asks for sha256 :no_check
    "cask-url": {},
    sha256: {},
    asset: {},
  }

  const url = values.url as Record<string, string>
  const caskUrl = values["cask-url"] as Record<string, string>
  const sha = values.sha256 as Record<string, string>
  const assets = values.asset as Record<string, string>
  for (const [key, asset] of Object.entries(platforms)) {
    url[key] = asset.url
    caskUrl[key] = versionedUrl(asset.url, version)
    sha[key] = asset.sha256
    assets[key] = asset.name
  }
  return values
}

/**
 * Swaps the version in a url for the interpolation a cask reads at install time.
 * @param url the url the release published
 * @param version the version the url carries
 * @returns the url with `#{version}` where the version was
 */
function versionedUrl(url: string, version: string): string {
  return url.replaceAll(version, "#{version}")
}

/**
 * Builds the branch a version lands on, which stays the same across runs so a retry updates it.
 * @param packageName the package being released
 * @param version the version being released
 * @returns the branch name
 */
export function releaseBranch(packageName: string, version: string): string {
  return `release/${packageName}-${version}`
}

/**
 * Builds the web address of the release a formula came from.
 * @param release where the package publishes its releases
 * @param tag the release tag
 * @returns the release page url
 */
export function releasePage(release: ForgeReleaseSource, tag: string): string {
  const base = release.forge === "github"
    ? `https://github.com/${release.owner}/${release.repo}`
    : `${release.host.replace(/\/$/, "")}/${release.owner}/${release.repo}`
  return `${base}/releases/tag/${encodeURIComponent(tag)}`
}

/**
 * Builds the text of the pull request a release opens.
 * @param manifest the package manifest
 * @param version the version being released
 * @param tag the release tag
 * @param platforms the verified assets
 * @param options whether the run left native auto-merge on
 * @returns the pull request body
 */
export function pullRequestBody(
  manifest: PackageManifest,
  version: string,
  tag: string,
  platforms: Record<string, VerifiedAsset>,
  { autoMerge = true }: { autoMerge?: boolean } = {},
): string {
  const lines = [
    `Bumps the \`${manifest.package}\` ${manifest.kind} to ${version} from ${releasePage(manifest.release, tag)}.`,
    "",
    `Every asset below came from the release and matched \`${manifest.assets.checksums}\`.`,
    "",
  ]
  for (const [key, asset] of Object.entries(platforms)) {
    lines.push(`- ${key}: ${asset.name} sha256 ${asset.sha256}`)
  }
  lines.push("", `Merging this publishes the ${manifest.kind}.`)
  if (autoMerge) {
    lines.push(
      `Native auto-merge is on, so GitHub squash-merges it once ${AUTO_MERGE_CHECKS.map((check) => `\`${check}\``).join(" and ")} pass on \`main\`.`,
      "Pass `auto-merge: false` from the calling workflow to review it by hand instead.",
    )
  } else {
    lines.push("Auto-merge is off for this run, so a person reviews it.")
  }
  return lines.join("\n")
}

/**
 * Builds the headline native auto-merge puts on the squash commit.
 * @param packageName the package being released
 * @param version the version being released
 * @returns the commit headline
 */
export function autoMergeHeadline(packageName: string, version: string): string {
  return `bump ${packageName} to ${version}`
}

/**
 * Refuses to open a pull request when branch protection would let auto-merge settle it early.
 * @param tap the tap to read the protection from
 * @param base the branch the pull request lands on
 * @returns resolves once both checks are required on the base branch
 */
async function requireChecks(tap: WritableTap, base: string): Promise<void> {
  const required = await tap.requiredChecks(base)
  const held = new Set(required.map((check) => check.toLowerCase()))
  const missing = AUTO_MERGE_CHECKS.filter((check) => !held.has(check))
  if (missing.length > 0) {
    throw new Error(
      `branch protection on ${base} does not require the ${missing.join(" and ")} checks, and native auto-merge would settle the pull request without them. Add them to ${base}, or run with auto-merge: false`,
    )
  }
}

/**
 * Turns GitHub native auto-merge on for a pull request a repeated run may have handled already.
 * @param tap the tap that holds the pull request
 * @param pullRequest the pull request to settle
 * @param packageName the package being released
 * @param version the version being released
 * @param log the sink for a line about what happened
 * @returns resolves once the pull request is settled or held
 */
async function enableAutoMerge(
  tap: WritableTap,
  pullRequest: PullRequest,
  packageName: string,
  version: string,
  log: (line: string) => void,
): Promise<void> {
  const state = await tap.enableAutoMerge(pullRequest, {
    headline: autoMergeHeadline(packageName, version),
    body: AUTO_MERGE_BODY,
  })

  const line = {
    already: `native auto-merge was already on for ${pullRequest.url}`,
    enabled: `turned on native auto-merge for ${pullRequest.url}`,
    merged: `squashed ${pullRequest.url} directly, because GitHub reported it already clean`,
  }[state]
  log(line)
}

/**
 * Rewrites the package list a readme carries, so the install commands on it stay current.
 * A tap that never wrote a list keeps its readme as it is.
 * @param tap the tap that holds the readme
 * @param branch the branch the run writes to
 * @param tapName the tap a brew command names
 * @param log the sink for a line about what happened
 * @returns resolves once the readme is up to date
 */
async function refreshReadme(
  tap: WritableTap,
  branch: string,
  tapName: string,
  log: (line: string) => void,
): Promise<void> {
  const readme = await tap.readFile(README_PATH, branch)
  if (!readme) {
    log(`the tap has no ${README_PATH}, so the package list went nowhere`)
    return
  }

  const updated = replacePackages(readme.content, packageTable(await loadAllManifests(tap), tapName))
  if (updated === readme.content) return

  await tap.writeFile(README_PATH, updated, { branch, message: "Update the package list" })
  log(`wrote ${README_PATH} on ${branch}`)
}

/**
 * Reads the package, verifies the release assets and renders the template, without changing anything.
 * A tag that is not a version, or a version with no release behind it, comes back as a skip.
 * @param options the package, the tag, the tap to read and the token the forge wants
 * @returns the manifest, the rendered file, the committed file, and whether it changed
 */
export async function prepareRelease(options: PrepareOptions): Promise<PreparedRelease> {
  const {
    packageName,
    tag,
    tap,
    releaseToken = "",
    githubApiUrl = "https://api.github.com",
    fetchImpl = fetch,
    verifyBytes = false,
    log = () => {},
  } = options

  const manifest = await loadManifest(tap, packageName)
  const template = await loadTemplate(tap, manifest)
  const current = await tap.readFile(manifest.target.path)

  const skipping = (reason: string): PreparedRelease => ({
    skipped: true,
    reason,
    version: "",
    manifest,
    rendered: "",
    platforms: {},
    current: current?.content ?? null,
    changed: false,
  })

  const version = parseTag(tag)
  if (!version) return skipping(`${tag} is not a version tag, so there is nothing to release yet`)

  const release = await fetchRelease(manifest.release, tag, { token: releaseToken, githubApiUrl, fetchImpl })
  if (!release) {
    return skipping(`the ${manifest.release.forge} host has no release tagged ${tag}, so there is nothing to release yet`)
  }
  log(`read release ${release.tag} with ${release.assets.length} assets`)

  // the committed file has to be readable before it is overwritten, or a bad edit goes unseen
  const committed = current?.content
  if (committed !== undefined) {
    const currentVersion = formulaVersion(committed)
    if (currentVersion === null) {
      throw new Error(`${manifest.target.path} carries no version line the action can read, so it stops rather than overwrite it`)
    }
    if (!isVersion(currentVersion)) {
      throw new Error(`${manifest.target.path} carries the version ${currentVersion}, which the action cannot order against ${version}`)
    }
    if (compareVersions(version, currentVersion) < 0) {
      throw new Error(`the tap carries ${currentVersion} and this run would write ${version}, so it stops instead of downgrading`)
    }
  }

  const headers = downloadHeaders(manifest.release, releaseToken)
  const origins = allowedOrigins(manifest.release.host, githubApiUrl)
  const platforms = await verifyAssets(manifest, version, release, { headers, origins, fetchImpl, verifyBytes })
  const count = Object.keys(platforms).length
  log(
    verifyBytes
      ? `downloaded and hashed ${count} assets against ${manifest.assets.checksums}`
      : `checked ${count} assets against ${manifest.assets.checksums} and the release digests`,
  )

  const rendered = render(template, templateValues(manifest, version, tag, platforms))

  return {
    skipped: false,
    reason: "",
    version,
    manifest,
    rendered,
    platforms,
    current: current?.content ?? null,
    changed: current?.content !== rendered,
  }
}

/**
 * Runs one release end to end and opens a pull request when the rendered file changed.
 * The run is idempotent, it refuses to move a version backwards, and it turns native
 * auto-merge on for the pull request it leaves behind. Auto-merge is on unless the caller
 * turned it off, and it only ever asks GitHub to merge, which waits for branch protection.
 * @param options the run configuration, as {@link prepareRelease} takes plus the tap writes
 * @returns what the run did
 */
export async function runRelease(options: RunOptions): Promise<ReleaseResult> {
  const { tap, publish = true, autoMerge = true, tapName = "", log = () => {} } = options
  const prepared = await prepareRelease(options)

  if (prepared.skipped) {
    log(prepared.reason)
    return { version: "", changed: false, pullRequestUrl: "" }
  }

  const { version, manifest, rendered, platforms, changed } = prepared
  const targetPath = manifest.target.path
  const branch = releaseBranch(options.packageName, version)

  if (!changed) {
    log(`${targetPath} already carries ${version}, so nothing changed`)
    const open = await tap.findPullRequest(branch)
    if (!open) return { version, changed: false, pullRequestUrl: "" }

    if (autoMerge) {
      await requireChecks(tap, await tap.defaultBranch())
      await enableAutoMerge(tap, open, manifest.package, version, log)
    }
    return { version, changed: false, pullRequestUrl: open.url }
  }

  if (!publish) {
    log(`${targetPath} would change to ${version}`)
    return { version, changed: true, pullRequestUrl: "" }
  }

  const base = await tap.defaultBranch()
  // the checks come before the pull request exists, so nothing can merge ahead of CI
  if (autoMerge) await requireChecks(tap, base)

  await tap.ensureBranch(branch)
  await tap.writeFile(targetPath, rendered, { branch, message: `Update ${manifest.package} to ${version}` })
  log(`wrote ${targetPath} on ${branch}`)
  if (tapName) await refreshReadme(tap, branch, tapName, log)

  const existing = await tap.findPullRequest(branch)
  if (existing) {
    log(`updated the open pull request at ${existing.url}`)
    if (autoMerge) await enableAutoMerge(tap, existing, manifest.package, version, log)
    return { version, changed: true, pullRequestUrl: existing.url }
  }

  const pullRequest = await tap.openPullRequest({
    title: `Update ${manifest.package} to ${version}`,
    body: pullRequestBody(manifest, version, options.tag, platforms, { autoMerge }),
    head: branch,
    base,
  })
  log(`opened ${pullRequest.url}`)
  if (autoMerge) await enableAutoMerge(tap, pullRequest, manifest.package, version, log)
  return { version, changed: true, pullRequestUrl: pullRequest.url }
}
