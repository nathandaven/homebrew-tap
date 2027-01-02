import { createHash } from "node:crypto"
import { readFile } from "node:fs/promises"
import { createServer } from "node:http"
import type { IncomingHttpHeaders } from "node:http"
import type { AddressInfo } from "node:net"
import { fileURLToPath } from "node:url"

import { AUTO_MERGE_CHECKS } from "../src/release.ts"
import type { AutoMergeOptions, AutoMergeState, PackageManifest, PullRequest, TapFile, WritableTap } from "../src/release.ts"

/** A request the mock service saw */
export interface MockRequest {
  method: string
  path: string
  headers: IncomingHttpHeaders
  body: string
}

/** What a mock route answers with, or null for a 404 */
export interface MockReply {
  status?: number
  body?: string | Buffer
  contentType?: string
  headers?: Record<string, string>
}

/** A route handler, which answers one request */
export interface MockHandler {
  (request: MockRequest): MockReply | null | Promise<MockReply | null>
}

/** A running mock service */
export interface MockService {
  url: string
  requests: MockRequest[]
  close: () => Promise<void>
}

/** The token the mock forge accepts, which is also the token the tests hide from logs */
export const RELEASE_TOKEN = "release-token-value"

/** The token the mock github api accepts, which is also the token the tests keep out of logs */
export const TAP_TOKEN = "tap-token-value"

/** The host a fixture manifest carries before the test points it at a mock */
export const FIXTURE_HOST = "https://forge.invalid"

/** The directory the test fixtures live in */
const FIXTURES = fileURLToPath(new URL("./fixtures/", import.meta.url))

/**
 * Answers with the sha256 of a buffer, which the fixtures use to build a checksums file.
 * @param body the bytes to hash
 * @returns the digest in hex
 */
export function digest(body: Buffer | string): string {
  return createHash("sha256").update(body).digest("hex")
}

/**
 * Starts a mock http service that hands each request to a handler and records it.
 * A handler that answers with nothing becomes a 404, so a missing route shows up as such.
 * @param handler the route handler
 * @returns the running service
 */
export async function startMockService(handler: MockHandler): Promise<MockService> {
  const requests: MockRequest[] = []
  const server = createServer(async (request, response) => {
    const chunks: Buffer[] = []
    for await (const chunk of request) chunks.push(Buffer.from(chunk as Buffer))

    const recorded: MockRequest = {
      method: request.method ?? "GET",
      path: request.url ?? "/",
      headers: request.headers,
      body: Buffer.concat(chunks).toString("utf8"),
    }
    requests.push(recorded)

    let answer: MockReply | null
    try {
      answer = await handler(recorded)
    } catch (error) {
      answer = { status: 500, body: String(error), contentType: "text/plain" }
    }

    if (!answer) {
      response.writeHead(404, { "content-type": "text/plain" })
      response.end("not found")
      return
    }
    response.writeHead(answer.status ?? 200, {
      "content-type": answer.contentType ?? "application/json",
      ...answer.headers,
    })
    response.end(answer.body ?? "")
  })

  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve))
  const address = server.address() as AddressInfo
  return {
    url: `http://127.0.0.1:${address.port}`,
    requests,
    close: () => new Promise<void>((resolve) => server.close(() => resolve())),
  }
}

/**
 * Builds the asset bodies a release carries, and the checksums file that names them.
 * @param names the asset file names
 * @returns the bodies and the checksums file
 */
export function releaseAssets(names: string[]): { bodies: Map<string, Buffer>; checksums: string } {
  const bodies = new Map(names.map((name) => [name, Buffer.from(`contents of ${name}`)]))
  const checksums = [...bodies].map(([name, body]) => `${digest(body)}  ${name}`).join("\n")
  return { bodies, checksums }
}

/** What a fixture forge needs to serve a release */
export interface ForgeOptions {
  version: string
  tag?: string
  bodies: Map<string, Buffer>
  checksums: string
  forge?: "forgejo" | "github"
  checksumName?: string
  owner?: string
  repo?: string
  corrupt?: string
  token?: string
  assetHost?: string
}

/**
 * Starts a mock forge that serves one release and each of its assets.
 * @param options the forge to imitate, the assets to serve, and any asset to serve with the wrong bytes
 * @returns the running forge, with the url a manifest should point at
 */
export async function startForge(options: ForgeOptions): Promise<MockService> {
  const {
    version,
    tag = `v${version}`,
    bodies,
    checksums,
    forge = "forgejo",
    checksumName = "checksums.txt",
    owner = "nathan",
    repo = "widget",
    corrupt,
    token = RELEASE_TOKEN,
    assetHost = "",
  } = options
  const state = { url: "" }

  const service = await startMockService((request) => {
    const expected = forge === "github" ? `Bearer ${token}` : `token ${token}`
    if (request.headers.authorization !== expected) {
      return { status: 401, body: "the forge wants a token", contentType: "text/plain" }
    }

    const path = new URL(request.path, state.url).pathname
    if (path === `/repos/${owner}/${repo}/releases/tags/${tag}` || path === `/api/v1/repos/${owner}/${repo}/releases/tags/${tag}`) {
      const names = [checksumName, ...bodies.keys()]
      return {
        body: JSON.stringify({
          tag_name: tag,
          assets: names.map((name) => ({
            name,
            size: name === checksumName ? checksums.length : bodies.get(name)?.length ?? 0,
            ...(forge === "github" && name !== checksumName
              ? { digest: `sha256:${digest(bodies.get(name) ?? Buffer.alloc(0))}` }
              : {}),
            browser_download_url: `${assetHost || state.url}/assets/${name}`,
          })),
        }),
      }
    }

    if (path === `/assets/${checksumName}`) {
      return { body: checksums, contentType: "text/plain" }
    }

    const name = decodeURIComponent(path.replace("/assets/", ""))
    const body = bodies.get(name)
    if (!body) return null
    return { body: corrupt === name ? Buffer.from("wrong bytes") : body, contentType: "application/octet-stream" }
  })

  state.url = service.url
  return service
}

/**
 * Reads one fixture tap off disk and shows it to a mock forge.
 * The manifest keeps every fact the fixture proves, so nothing here knows a language.
 * @param name the fixture directory, which is also the package name
 * @param host the url a manifest should read its release from
 * @returns a tap holding the fixture files
 */
export async function fixtureTap(name: string, host: string): Promise<MemoryTap> {
  const root = `${FIXTURES}${name}`
  const manifestPath = `packages/${name}.json`
  const manifestText = (await readFile(`${root}/${manifestPath}`, "utf8")).replaceAll(FIXTURE_HOST, host)
  const parsed = JSON.parse(manifestText) as PackageManifest
  return new MemoryTap({
    files: {
      [manifestPath]: manifestText,
      [parsed.target.template]: await readFile(`${root}/${parsed.target.template}`, "utf8"),
    },
  })
}

/**
 * Reads one fixture manifest, for a test that needs its asset names.
 * @param name the fixture directory
 * @returns the manifest, pointed at the fixture host
 */
export async function fixtureManifest(name: string): Promise<PackageManifest> {
  return JSON.parse(await readFile(`${FIXTURES}${name}/packages/${name}.json`, "utf8")) as PackageManifest
}

/**
 * Builds a package manifest pointed at a given forge host, which the unit tests work from.
 * @param host the forge base url
 * @returns the manifest
 */
export function manifest(host: string): PackageManifest {
  return {
    package: "widget",
    kind: "formula",
    description: "A widget for the test suite",
    homepage: "https://example.test/widget",
    license: "MIT",
    bin: "widget",
    target: {
      path: "Formula/widget.rb",
      template: "packages/widget.rb.template",
      class: "Widget",
    },
    release: {
      forge: "forgejo",
      host,
      owner: "nathan",
      repo: "widget",
      "token-env": "HOMEBREW_FORGEJO_TOKEN",
    },
    assets: {
      checksums: "checksums.txt",
      platforms: {
        macos_arm64: "widget_{version}_darwin_arm64.tar.gz",
        macos_intel: "widget_{version}_darwin_amd64.tar.gz",
        linux_arm64: "widget_{version}_linux_arm64.tar.gz",
        linux_intel: "widget_{version}_linux_amd64.tar.gz",
      },
    },
  }
}

/** The template the unit tests render, which keeps every placeholder the real one uses */
export const TEMPLATE = `class {{class}} < Formula
  desc "{{description}}"
  version "{{version}}"

  on_macos do
    on_arm do
      url "{{url.macos_arm64}}"
      sha256 "{{sha256.macos_arm64}}"
    end
  end

  def install
    bin.install "{{bin}}"
  end
end
`

/**
 * Builds the asset names the unit tests release.
 * @param version the version the release is for
 * @returns four asset names, one per platform
 */
export function assetNames(version: string): string[] {
  return [
    `widget_${version}_darwin_arm64.tar.gz`,
    `widget_${version}_darwin_amd64.tar.gz`,
    `widget_${version}_linux_arm64.tar.gz`,
    `widget_${version}_linux_amd64.tar.gz`,
  ]
}

/** An open pull request, as a tap holds it */
interface OpenPullRequest extends PullRequest {
  head: string
  title?: string
  body?: string
  base?: string
}

/** One auto-merge request a tap was asked for */
export interface AutoMergeRequest extends AutoMergeOptions {
  url: string
}

/**
 * A tap held in memory, so a test never reaches a forge or a disk.
 */
export class MemoryTap implements WritableTap {
  readonly files: Map<string, string>
  readonly pullRequests: OpenPullRequest[]
  readonly writes: { path: string; content: string; branch: string; message: string }[] = []
  readonly branches: string[] = []
  readonly autoMerge: AutoMergeRequest[] = []
  readonly merges: string[] = []
  readonly checks: string[]
  private readonly settled: Set<string>
  private readonly clean: Set<string>

  /**
   * @param options the starting files, open pull requests, required checks, settled pull requests,
   * and pull requests github reports as already clean
   */
  constructor({
    files = {},
    pullRequests = [],
    checks = [...AUTO_MERGE_CHECKS],
    settled = [],
    clean = [],
  }: {
    files?: Record<string, string>
    pullRequests?: OpenPullRequest[]
    checks?: string[]
    settled?: string[]
    clean?: string[]
  } = {}) {
    this.files = new Map(Object.entries(files))
    this.pullRequests = [...pullRequests]
    this.checks = [...checks]
    this.settled = new Set(settled)
    this.clean = new Set(clean)
  }

  /**
   * Reads a file.
   * @param path the path inside the tap
   * @returns the content, or null when the file is missing
   */
  async readFile(path: string): Promise<TapFile | null> {
    const content = this.files.get(path)
    return content === undefined ? null : { content, sha: "sha" }
  }

  /**
   * Lists the files the tap holds in one directory.
   * @param directory the directory inside the tap
   * @returns the file names directly inside it
   */
  async listFiles(directory: string): Promise<string[]> {
    const prefix = `${directory.replace(/\/$/, "")}/`
    return [...this.files.keys()]
      .filter((path) => path.startsWith(prefix) && !path.slice(prefix.length).includes("/"))
      .map((path) => path.slice(prefix.length))
      .sort()
  }

  /**
   * Writes a file and records the branch it went to.
   * @param path the path inside the tap
   * @param content the content to write
   * @param options the branch and commit message
   * @returns resolves once the write is recorded
   */
  async writeFile(path: string, content: string, options: { branch: string; message: string }): Promise<void> {
    this.writes.push({ path, content, ...options })
    this.files.set(path, content)
  }

  /**
   * Answers with the branch a pull request lands on.
   * @returns the branch name
   */
  async defaultBranch(): Promise<string> {
    return "main"
  }

  /**
   * Records a branch the run asked for.
   * @param branch the branch name
   * @returns resolves once the branch is recorded
   */
  async ensureBranch(branch: string): Promise<void> {
    this.branches.push(branch)
  }

  /**
   * Finds the open pull request for a head branch.
   * @param branch the head branch
   * @returns the pull request, or null
   */
  async findPullRequest(branch: string): Promise<PullRequest | null> {
    const found = this.pullRequests.find((candidate) => candidate.head === branch)
    return found ? { url: found.url } : null
  }

  /**
   * Opens a pull request and records it.
   * @param input the title, body, head branch and base branch
   * @returns the pull request that now exists
   */
  async openPullRequest(input: { title: string; body: string; head: string; base: string }): Promise<PullRequest> {
    const number = this.pullRequests.length + 1
    const url = `https://example.test/pull/${number}`
    this.pullRequests.push({ ...input, url, number })
    return { url, number }
  }

  /**
   * Answers with the checks this tap requires on a branch.
   * @returns the required check contexts
   */
  async requiredChecks(): Promise<string[]> {
    return [...this.checks]
  }

  /**
   * Records an auto-merge request, and answers how the pull request came to be settled.
   * @param pullRequest the pull request to settle
   * @param options the commit headline and body
   * @returns how it settled, which a clean pull request takes as a squash
   */
  async enableAutoMerge(pullRequest: PullRequest, options: AutoMergeOptions): Promise<AutoMergeState> {
    this.autoMerge.push({ url: pullRequest.url, ...options })
    if (this.settled.has(pullRequest.url)) return "already"
    this.settled.add(pullRequest.url)
    if (!this.clean.has(pullRequest.url)) return "enabled"
    this.merges.push(pullRequest.url)
    return "merged"
  }
}
