import { appendFileSync } from "node:fs"

import { GitHubTap } from "./github.ts"
import { createLogger } from "./log.ts"
import { runRelease } from "./release.ts"
import type { ReleaseResult } from "./release.ts"

/** The repository a run writes to when the caller names none */
const DEFAULT_TAP_REPOSITORY = "nathandaven/homebrew-tap"

/**
 * Reads an action input.
 * @param name the input name as action.yml spells it
 * @returns the trimmed value, or undefined when it is empty
 */
function input(name: string): string | undefined {
  const value = process.env[`INPUT_${name.toUpperCase().replaceAll("-", "_")}`]
  return value && value.trim() !== "" ? value.trim() : undefined
}

/**
 * Fails the step the way the runner shows a red line.
 * @param message what went wrong
 * @returns nothing
 */
function fail(message: string): void {
  process.stdout.write(`::error::${message.replaceAll("\n", "%0A")}\n`)
  process.exitCode = 1
}

/**
 * Hands the outputs to the runner, through the file it names.
 * @param outputs the values to publish
 * @returns nothing
 */
function setOutputs(outputs: Record<string, string>): void {
  const lines = Object.entries(outputs).map(([name, value]) => `${name}=${value}\n`).join("")
  const file = process.env.GITHUB_OUTPUT
  if (file) {
    appendFileSync(file, lines)
    return
  }
  process.stdout.write(lines)
}

/**
 * Runs the action and reports what it did.
 * @returns nothing
 */
async function main(): Promise<void> {
  const packageName = input("package")
  const tapToken = input("tap-token")
  const releaseToken = input("release-token")
  const tapRepository = input("tap-repository") ?? DEFAULT_TAP_REPOSITORY
  const tag = input("tag") ?? process.env.GITHUB_REF_NAME

  const log = createLogger({ secrets: [tapToken, releaseToken], write: (line) => process.stdout.write(`${line}\n`) })

  if (!packageName) throw new Error("the package input is required")
  if (!tag) throw new Error("the tag input is empty and GITHUB_REF_NAME is not set")
  if (!tapToken) throw new Error("the tap-token input is required")

  const result: ReleaseResult = await runRelease({
    packageName,
    tag,
    tap: new GitHubTap({ repository: tapRepository, token: tapToken }),
    releaseToken: releaseToken ?? "",
    log,
  })

  setOutputs({
    version: result.version,
    changed: String(result.changed),
    "pull-request-url": result.pullRequestUrl,
  })
}

try {
  await main()
} catch (error) {
  fail(error instanceof Error ? error.message : String(error))
}
