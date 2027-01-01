import { checkBaseUrl } from "./urls.ts"

/** The forge types the action knows how to read a release from */
const FORGES = new Set(["github", "forgejo"])

/** Where a package publishes its releases */
export interface ForgeReleaseSource {
  forge: string
  host: string
  owner: string
  repo: string
  "token-env"?: string
}

/** One file attached to a release */
export interface ReleaseAsset {
  name: string
  url: string
  size: number
  digest: string | null
}

/** A release, with the assets the forge says it carries */
export interface ForgeRelease {
  tag: string
  assets: ReleaseAsset[]
}

/** The shape of an asset in the api answer, on either forge */
interface AssetDocument {
  name?: string
  size?: number
  digest?: string | null
  browser_download_url?: string
}

/** The shape of a release in the api answer, on either forge */
interface ReleaseDocument {
  tag_name?: string
  assets?: AssetDocument[]
}

/** What a release lookup needs */
export interface ReleaseOptions {
  token?: string
  githubApiUrl?: string
  fetchImpl?: typeof fetch
}

/**
 * Builds the api url of one release, on either forge.
 * @param release where the package publishes its releases
 * @param tag the tag to read
 * @param githubApiUrl the github api base, which a test can point elsewhere
 * @returns the url to fetch
 */
function releaseUrl(release: ForgeReleaseSource, tag: string, githubApiUrl: string): string {
  const repoPath = `/repos/${release.owner}/${release.repo}`
  const encoded = encodeURIComponent(tag)
  if (release.forge === "github") return `${githubApiUrl}${repoPath}/releases/tags/${encoded}`
  return `${release.host.replace(/\/$/, "")}/api/v1${repoPath}/releases/tags/${encoded}`
}

/**
 * Builds the headers a forge wants on an authenticated read.
 * @param release where the package publishes its releases
 * @param token the release token, which may be empty on a public release
 * @returns the headers to send
 */
export function forgeHeaders(release: ForgeReleaseSource, token: string): Record<string, string> {
  if (!token) return { Accept: "application/json" }
  const scheme = release.forge === "github" ? "Bearer" : "token"
  return { Accept: "application/json", Authorization: `${scheme} ${token}` }
}

/**
 * Builds the headers an asset download wants, which differ from a json read.
 * GitHub answers a release asset with its metadata unless the request asks for the bytes.
 * @param release where the package publishes its releases
 * @param token the release token, which may be empty on a public release
 * @returns the headers to send
 */
export function downloadHeaders(release: ForgeReleaseSource, token: string): Record<string, string> {
  if (!token) return {}
  const scheme = release.forge === "github" ? "Bearer" : "token"
  return { Accept: "application/octet-stream", Authorization: `${scheme} ${token}` }
}

/**
 * Reads a release by tag from the forge the manifest names.
 * @param release where the package publishes its releases
 * @param tag the tag to read
 * @param options the token, the github api base, and the fetch to use
 * @returns the release, or null when the forge has no such tag
 */
export async function fetchRelease(
  release: ForgeReleaseSource,
  tag: string,
  { token = "", githubApiUrl = "https://api.github.com", fetchImpl = fetch }: ReleaseOptions = {},
): Promise<ForgeRelease | null> {
  if (!FORGES.has(release.forge)) {
    throw new Error(`the manifest asks for a ${release.forge} release, and the action reads github or forgejo`)
  }
  // the host is where a token goes, so it is checked before anything is sent there
  if (release.forge === "forgejo") checkBaseUrl(release.host)

  const response = await fetchImpl(releaseUrl(release, tag, githubApiUrl), {
    headers: forgeHeaders(release, token),
    redirect: "follow",
  })

  if (response.status === 404) return null
  if (!response.ok) {
    throw new Error(`the ${release.forge} release lookup for ${tag} answered ${response.status} ${response.statusText}`)
  }

  const document = (await response.json()) as ReleaseDocument
  const assets = Array.isArray(document.assets) ? document.assets : []
  return {
    tag: document.tag_name ?? tag,
    assets: assets
      .filter((asset): asset is AssetDocument & { name: string; browser_download_url: string } =>
        typeof asset.name === "string" && typeof asset.browser_download_url === "string")
      .map((asset) => ({
        name: asset.name,
        url: asset.browser_download_url,
        size: asset.size ?? 0,
        digest: asset.digest ?? null,
      })),
  }
}
