/** The hosts a token may travel to, beyond the forge the manifest names */
const KNOWN_ORIGINS = ["https://github.com", "https://api.github.com", "https://objects.githubusercontent.com"]

/** How many redirects a download may take before the action gives up */
export const MAX_REDIRECTS = 5

/**
 * Says whether a host is the machine the action runs on, which is the only case http is allowed.
 * @param hostname the hostname to test
 * @returns true for a loopback name
 */
export function isLoopback(hostname: string): boolean {
  return hostname === "localhost" || hostname === "127.0.0.1" || hostname === "[::1]" || hostname === "::1"
}

/**
 * Builds the origin of a url, for comparing two of them.
 * @param url the url to read
 * @returns the origin, or an empty string when the url does not parse
 */
export function originOf(url: string): string {
  try {
    return new URL(url).origin
  } catch {
    return ""
  }
}

/**
 * Cuts the credentials out of a url before it reaches a log or a message.
 * @param url the url to clean
 * @returns the url without userinfo, query or fragment
 */
export function safeUrl(url: string): string {
  try {
    const parsed = new URL(url)
    parsed.username = ""
    parsed.password = ""
    parsed.search = ""
    parsed.hash = ""
    return parsed.toString()
  } catch {
    return "<unparseable url>"
  }
}

/**
 * Checks the parts a url must have before the action talks to it, whatever else it carries.
 * @param url the url to check
 * @param allowQuery whether a signed url may keep its query
 * @returns the url, once it checks out
 */
function checkShape(url: string, allowQuery: boolean): URL {
  const parsed = new URL(url)

  if (parsed.protocol !== "https:" && !(parsed.protocol === "http:" && isLoopback(parsed.hostname))) {
    throw new Error(`${safeUrl(url)} has to be https, and only a loopback host may be http`)
  }
  if (parsed.username !== "" || parsed.password !== "") {
    throw new Error(`${safeUrl(url)} carries a user and password, and the action will not send one`)
  }
  if (!allowQuery && parsed.search !== "") {
    throw new Error(`${safeUrl(url)} carries a query, and a release asset url has no business having one`)
  }
  return parsed
}

/**
 * Checks a forge or api base the manifest names, which takes no credentials or path tricks.
 * @param url the base url
 * @returns the base url without a trailing slash
 */
export function checkBaseUrl(url: string): string {
  return checkShape(url, false).toString().replace(/\/$/, "")
}

/**
 * Checks a release asset url against the origins the manifest and forge allow.
 * A formula built from one of these must be fetchable without a signed link, so a query is refused.
 * @param url the asset url the forge answered with
 * @param allowedOrigins the origins a token may travel to
 * @returns the url, once it checks out
 */
export function checkAssetUrl(url: string, allowedOrigins: string[]): string {
  const parsed = checkShape(url, false)
  if (!allowedOrigins.includes(parsed.origin)) {
    throw new Error(`${safeUrl(url)} is on an origin the manifest does not name`)
  }
  return parsed.toString()
}

/**
 * Builds the origins a release may serve assets from.
 * @param host the forge base url the manifest names
 * @param apiUrl the github api base, which a test can point elsewhere
 * @returns the origins the action will accept
 */
export function allowedOrigins(host: string, apiUrl: string): string[] {
  return [originOf(host), originOf(apiUrl), ...KNOWN_ORIGINS].filter((origin) => origin !== "")
}

/**
 * Checks a redirect target, which may carry a signature in its query.
 * @param url the redirect target
 * @returns the target url
 */
export function checkRedirectTarget(url: string): string {
  return checkShape(url, true).toString()
}
