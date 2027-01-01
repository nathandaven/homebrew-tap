import { appendFileSync } from "node:fs"

import { GitHubTap } from "./github.ts"
import { readInput } from "./inputs.ts"
import { createLogger } from "./log.ts"
import { runRelease } from "./release.ts"
import type { ReleaseResult } from "./release.ts"

/** The repository a run writes to when the caller names none */
const DEFAULT_TAP_REPOSITORY = "nathandaven/homebrew-tap"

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
  const packageName = readInput("package")
  const tapToken = readInput("tap-token")
  const tapRepository = readInput("tap-repository") ?? DEFAULT_TAP_REPOSITORY
  const tag = readInput("tag") ?? process.env.GITHUB_REF_NAME
  // empty is right for a public release, so this one never fails the run
  const releaseToken = readInput("release-token") ?? ""

  const log = createLogger({ secrets: [tapToken, releaseToken], write: (line) => process.stdout.write(`${line}\n`) })

  if (!packageName) throw new Error("the package input is required")
  if (!tag) throw new Error("the tag input is empty and GITHUB_REF_NAME is not set")
  if (!tapToken) throw new Error("the tap-token input is required")

  const result: ReleaseResult = await runRelease({
    packageName,
    tag,
    tap: new GitHubTap({ repository: tapRepository, token: tapToken }),
    releaseToken,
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
