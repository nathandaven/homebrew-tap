import { createHash } from "node:crypto"

/** The largest asset the action will pull into memory, which is far above a cli build */
const MAX_ASSET_BYTES = 512 * 1024 * 1024

/** What a download needs to reach a private asset */
export interface FetchOptions {
  headers?: Record<string, string>
  fetchImpl?: typeof fetch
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
 * Fetches a url and answers with its bytes, so the caller can hash them.
 * @param url the url to fetch
 * @param options the headers to send and the fetch to use
 * @returns the body
 */
export async function fetchBytes(url: string, { headers = {}, fetchImpl = fetch }: FetchOptions = {}): Promise<Buffer> {
  const response = await fetchImpl(url, { headers, redirect: "follow" })
  if (!response.ok) {
    throw new Error(`GET ${url} answered ${response.status} ${response.statusText}`)
  }

  const declared = Number(response.headers.get("content-length") ?? 0)
  if (declared > MAX_ASSET_BYTES) {
    throw new Error(`GET ${url} declares ${declared} bytes, which is past the ${MAX_ASSET_BYTES} byte cap`)
  }

  const body = Buffer.from(await response.arrayBuffer())
  if (body.length > MAX_ASSET_BYTES) {
    throw new Error(`GET ${url} returned ${body.length} bytes, which is past the ${MAX_ASSET_BYTES} byte cap`)
  }
  return body
}

/**
 * Fetches a url and answers with its body as text, for a checksums file or an api document.
 * @param url the url to fetch
 * @param options the headers to send and the fetch to use
 * @returns the body
 */
export async function fetchText(url: string, options?: FetchOptions): Promise<string> {
  return (await fetchBytes(url, options)).toString("utf8")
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
