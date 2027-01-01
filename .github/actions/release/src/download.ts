import { createHash } from "node:crypto"
import { Readable } from "node:stream"
import { MAX_REDIRECTS, checkRedirectTarget, safeUrl } from "./urls.ts"

/** The largest release asset the action will pull, which has to fit a desktop app bundle */
export const MAX_ASSET_BYTES = 8 * 1024 * 1024 * 1024

/** The largest checksums file the action will read, which is far above any real one */
export const MAX_CHECKSUM_BYTES = 4 * 1024 * 1024

/** What a download needs to reach a private asset */
export interface FetchOptions {
  headers?: Record<string, string>
  fetchImpl?: typeof fetch
  maxBytes?: number
}

/** A body that was read, with the digest of the bytes that came through */
export interface DigestResult {
  sha256: string
  bytes: number
}

/**
 * Turns bytes into the lowercase hex a checksums file uses.
 * @param bytes the bytes to hash
 * @returns the sha256 digest in hex
 */
export function sha256(bytes: Uint8Array): string {
  return createHash("sha256").update(bytes).digest("hex")
}

/** The statuses that carry a Location the action has to follow itself */
const REDIRECTS = new Set([301, 302, 303, 307, 308])

/**
 * Opens a download and hands back the response, so the caller can decide how to read it.
 * Redirects are followed by hand, and the headers only travel to the origin they were meant for,
 * so a token cannot ride a redirect to wherever an asset points next.
 * @param url the url to fetch
 * @param options the headers to send and the fetch to use, without the size cap, which the caller applies
 * @returns the response, once the server has answered
 */
async function open(url: string, options: FetchOptions): Promise<Response> {
  const { headers = {}, fetchImpl = fetch } = options
  const home = new URL(url).origin
  let target = url
  let sent = headers

  for (let hop = 0; hop <= MAX_REDIRECTS; hop++) {
    const response = await fetchImpl(target, { headers: sent, redirect: "manual" })
    if (!REDIRECTS.has(response.status)) {
      if (!response.ok) {
        throw new Error(`GET ${safeUrl(target)} answered ${response.status} ${response.statusText}`)
      }
      return response
    }

    const location = response.headers.get("location")
    if (!location) {
      throw new Error(`GET ${safeUrl(target)} answered ${response.status} with no location`)
    }
    target = checkRedirectTarget(new URL(location, target).toString())
    // a signed storage url needs no token, and sending one there would hand it to another host
    sent = new URL(target).origin === home ? headers : {}
  }

  throw new Error(`GET ${safeUrl(url)} took more than ${MAX_REDIRECTS} redirects`)
}

/**
 * Streams a body through sha256, so an app bundle never sits in memory whole.
 * @param url the url to fetch
 * @param options the headers, the fetch to use, and the size cap
 * @returns the digest and the byte count
 */
export async function fetchDigest(
  url: string,
  { maxBytes = MAX_ASSET_BYTES, ...options }: FetchOptions = {},
): Promise<DigestResult> {
  const response = await open(url, options)

  const declared = Number(response.headers.get("content-length") ?? 0)
  if (declared > maxBytes) {
    throw new Error(`GET ${safeUrl(url)} declares ${declared} bytes, which is past the ${maxBytes} byte cap`)
  }
  if (!response.body) throw new Error(`GET ${safeUrl(url)} answered with no body`)

  const hash = createHash("sha256")
  let bytes = 0
  for await (const chunk of Readable.fromWeb(response.body)) {
    bytes += chunk.length
    if (bytes > maxBytes) {
      throw new Error(`GET ${safeUrl(url)} ran past the ${maxBytes} byte cap`)
    }
    hash.update(chunk)
  }
  return { sha256: hash.digest("hex"), bytes }
}

/**
 * Fetches a url and answers with its body as text, for a checksums file.
 * @param url the url to fetch
 * @param options the headers, the fetch to use, and the size cap
 * @returns the body
 */
export async function fetchText(
  url: string,
  { maxBytes = MAX_CHECKSUM_BYTES, ...options }: FetchOptions = {},
): Promise<string> {
  const response = await open(url, options)
  if (!response.body) throw new Error(`GET ${safeUrl(url)} answered with no body`)

  const chunks: Buffer[] = []
  let bytes = 0
  for await (const chunk of Readable.fromWeb(response.body)) {
    bytes += chunk.length
    if (bytes > maxBytes) {
      throw new Error(`GET ${safeUrl(url)} ran past the ${maxBytes} byte cap, so it is not a checksums file`)
    }
    chunks.push(Buffer.from(chunk as Uint8Array))
  }
  return Buffer.concat(chunks).toString("utf8")
}

/**
 * Reads a sha256sum file into a map of asset name to digest.
 * @param text the checksums file
 * @returns digests keyed by file name
 */
export function parseChecksums(text: string): Map<string, string> {
  const digests = new Map<string, string>()
  for (const line of text.split(/\r?\n/)) {
    const match = line.trim().match(/^([0-9a-f]{64})\s+\*?(.+)$/i)
    if (match?.[1] && match[2]) digests.set(match[2].trim(), match[1].toLowerCase())
  }
  return digests
}
