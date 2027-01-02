import { appendFileSync } from "node:fs"

import { GitHubTap } from "./github.ts"
import { readBoolean, readInput, readRepository } from "./inputs.ts"
import { createLogger, redact } from "./log.ts"
import { tapNameFromRepository } from "./readme.ts"
import { runRelease } from "./release.ts"
import type { ReleaseResult } from "./release.ts"

/** The repository a run writes to when the caller names none */
const DEFAULT_TAP_REPOSITORY = "nathandaven/homebrew-tap"

/** Every value the error handler has to keep out of a message, filled in as the inputs arrive */
const secrets: (string | undefined)[] = []

/**
 * Fails the step the way the runner shows a red line, with any token taken back out.
 * A thrown message can carry a url or a header, so it goes through the same redaction as a log line.
 * @param message what went wrong
 * @returns nothing
 */
function fail(message: string): void {
  process.stdout.write(`::error::${redact(message, secrets).replaceAll("\n", "%0A")}\n`)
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
  const tapRepository = readRepository("tap-repository") ?? DEFAULT_TAP_REPOSITORY
  const tag = readInput("tag") ?? process.env.GITHUB_REF_NAME
  // empty is right for a public release, so this one never fails the run
  const releaseToken = readInput("release-token") ?? ""
  const autoMerge = readBoolean("auto-merge", process.env, true)
  const verifyBytes = readBoolean("verify-bytes", process.env, false)
  secrets.push(tapToken, releaseToken)

  const log = createLogger({ secrets, write: (line) => process.stdout.write(`${line}\n`) })

  if (!packageName) throw new Error("the package input is required")
  if (!tag) throw new Error("the tag input is empty and GITHUB_REF_NAME is not set")
  if (!tapToken) throw new Error("the tap-token input is required")

  const result: ReleaseResult = await runRelease({
    packageName,
    tag,
    tap: new GitHubTap({ repository: tapRepository, token: tapToken }),
    releaseToken,
    autoMerge,
    verifyBytes,
    tapName: tapNameFromRepository(tapRepository),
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
