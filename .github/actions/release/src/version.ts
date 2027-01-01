/** A tag that carries a version, with the leading v optional */
const TAG = /^v?(\d+\.\d+\.\d+(?:-[0-9A-Za-z.-]+)?(?:\+[0-9A-Za-z.-]+)?)$/

/** A version on its own, which is what a tap file has to carry before it can be compared */
const VERSION = /^\d+\.\d+\.\d+(?:-[0-9A-Za-z.-]+)?(?:\+[0-9A-Za-z.-]+)?$/

/** The version stanza at the top of a formula, indented by two spaces */
const FORMULA_VERSION = /^\s*version\s+"([^"]+)"\s*$/m

/** The parts of a version that decide which one is higher */
interface ParsedVersion {
  numbers: number[]
  prerelease: string[]
}

/**
 * Turns a release tag into the version a formula carries.
 * @param tag a release tag, such as v0.1.7
 * @returns the version, or null when the tag is not a version
 */
export function parseTag(tag: string | undefined | null): string | null {
  const match = String(tag ?? "").match(TAG)
  return match?.[1] ?? null
}

/**
 * Says whether a string is a version the comparison can order.
 * @param version the string to test
 * @returns true when it is a plain semver version
 */
export function isVersion(version: string): boolean {
  return VERSION.test(version)
}

/**
 * Splits a version into the numbers semver orders and the prerelease tail.
 * @param version a version such as 1.2.3-rc.1+build.5
 * @returns the parts to compare
 */
function parseVersion(version: string): ParsedVersion {
  const core = version.split("+")[0] ?? ""
  const [numbers = "", prerelease = ""] = core.split("-")
  return {
    numbers: numbers.split(".").map((part) => Number.parseInt(part, 10) || 0),
    prerelease: prerelease ? prerelease.split(".") : [],
  }
}

/**
 * Orders two versions the way semver does, so the caller can spot a downgrade.
 * @param left the version on the left
 * @param right the version on the right
 * @returns -1 when left is lower, 0 when they match, 1 when left is higher
 */
export function compareVersions(left: string, right: string): number {
  const a = parseVersion(left)
  const b = parseVersion(right)

  for (let index = 0; index < Math.max(a.numbers.length, b.numbers.length); index += 1) {
    const difference = (a.numbers[index] ?? 0) - (b.numbers[index] ?? 0)
    if (difference !== 0) return difference < 0 ? -1 : 1
  }

  // a prerelease sits below the release it leads up to
  if (a.prerelease.length === 0 && b.prerelease.length > 0) return 1
  if (a.prerelease.length > 0 && b.prerelease.length === 0) return -1

  for (let index = 0; index < Math.max(a.prerelease.length, b.prerelease.length); index += 1) {
    const one = a.prerelease[index]
    const two = b.prerelease[index]
    if (one === two) continue
    if (one === undefined) return -1
    if (two === undefined) return 1
    const oneIsNumber = /^\d+$/.test(one)
    const twoIsNumber = /^\d+$/.test(two)
    if (oneIsNumber && twoIsNumber) return Number(one) < Number(two) ? -1 : 1
    if (oneIsNumber) return -1
    if (twoIsNumber) return 1
    return one < two ? -1 : 1
  }

  return 0
}

/**
 * Reads the version a committed formula carries.
 * @param source the formula text, or null when the tap has no formula yet
 * @returns the version, or null when the formula has no version stanza
 */
export function formulaVersion(source: string | null | undefined): string | null {
  const match = String(source ?? "").match(FORMULA_VERSION)
  return match?.[1] ?? null
}
