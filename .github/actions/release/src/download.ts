import { createHash } from "node:crypto"
import { Readable } from "node:stream"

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

/**
 * Opens a download and hands back the response, so the caller can decide how to read it.
 * @param url the url to fetch
 * @param options the headers to send and the fetch to use
 * @returns the response, once the server has answered
 */
async function open(url: string, { headers = {}, fetchImpl = fetch }: FetchOptions): Promise<Response> {
  const response = await fetchImpl(url, { headers, redirect: "follow" })
  if (!response.ok) {
    throw new Error(`GET ${url} answered ${response.status} ${response.statusText}`)
  }
  return response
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
    throw new Error(`GET ${url} declares ${declared} bytes, which is past the ${maxBytes} byte cap`)
  }
  if (!response.body) throw new Error(`GET ${url} answered with no body`)

  const hash = createHash("sha256")
  let bytes = 0
  for await (const chunk of Readable.fromWeb(response.body)) {
    bytes += chunk.length
    if (bytes > maxBytes) {
      throw new Error(`GET ${url} ran past the ${maxBytes} byte cap`)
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
  if (!response.body) throw new Error(`GET ${url} answered with no body`)

  const chunks: Buffer[] = []
  let bytes = 0
  for await (const chunk of Readable.fromWeb(response.body)) {
    bytes += chunk.length
    if (bytes > maxBytes) {
      throw new Error(`GET ${url} ran past the ${maxBytes} byte cap, so it is not a checksums file`)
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
