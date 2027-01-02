#!/usr/bin/env node
import { parseArgs } from "node:util"
import { writeFile } from "node:fs/promises"
import { join } from "node:path"

import { LocalTap } from "./local.ts"
import { createLogger, redact } from "./log.ts"
import { README_PATH, packageTable, replacePackages } from "./readme.ts"
import { loadAllManifests, prepareRelease } from "./release.ts"

const USAGE = `tap-release reads the release behind a tag, checks its assets and updates a formula or a cask.
  It also rewrites the package list a readme carries, so the install commands stay current.

Usage
  tap-release --package <name> --tag <tag> [--print] [--check] [--write] [--json] [--verify-bytes]
  tap-release --readme [--print] [--check] [--write]

Examples
  tap-release --package go-template --tag v0.1.7 --print
  tap-release --package go-template --tag v0.1.7 --check
  tap-release --package go-template --tag v0.1.7 --write
  tap-release --package go-template --tag v0.1.7 --json
  tap-release --package go-template --tag v0.1.7 --verify-bytes --check
  tap-release --readme --check

Flags
  -p, --package <name>   package to release, matching packages/<name>.json
  -t, --tag <tag>        release tag to read, such as v0.1.7 (required)
      --root <dir>       tap checkout to read, the current directory by default
      --print            write the rendered formula or cask to stdout
      --check            exit 1 when the committed file does not match the release
      --write            write the rendered file into the checkout
      --json             print one result document on stdout
      --readme           work on the package list in the readme instead of a package
      --tap-name <name>  tap a brew command names, nathandaven/tap by default
      --verify-bytes     download every asset and hash it, instead of trusting the
                         checksums file and the release digests
  -q, --quiet            print nothing but the result
  -h, --help             print this help

Environment
  RELEASE_TOKEN          token that reads a private forge release
  HOMEBREW_FORGEJO_TOKEN token the formula itself sends on download, read here as a fallback

This never opens a pull request and never pushes. It is the same work the action does,
run against the checkout you are standing in.`

/** The exit code for a usage problem, which matches the shell convention */
const EXIT_USAGE = 2

/** What the command line holds once it parses */
interface CommandLine {
  package?: string
  tag?: string
  root?: string
  readme: boolean
  "tap-name"?: string
  print: boolean
  check: boolean
  write: boolean
  json: boolean
  "verify-bytes": boolean
  quiet: boolean
  help: boolean
}

/**
 * Prints a line to stderr, so stdout stays the rendered file when --print is set.
 * @param line the line to print
 * @returns nothing
 */
const write = (line: string): void => {
  process.stderr.write(`${line}\n`)
}

/**
 * Parses the command line, and answers null when help was asked for.
 * @param argv the arguments after the program name
 * @returns the parsed values, or null for help
 */
function parseCommandLine(argv: string[]): CommandLine | null {
  const { values } = parseArgs({
    args: argv,
    allowPositionals: false,
    options: {
      package: { type: "string", short: "p" },
      tag: { type: "string", short: "t" },
      root: { type: "string" },
      readme: { type: "boolean", default: false },
      "tap-name": { type: "string" },
      print: { type: "boolean", default: false },
      check: { type: "boolean", default: false },
      write: { type: "boolean", default: false },
      json: { type: "boolean", default: false },
      "verify-bytes": { type: "boolean", default: false },
      quiet: { type: "boolean", short: "q", default: false },
      help: { type: "boolean", short: "h", default: false },
    },
  })
  return values.help ? null : values
}

/**
 * Reports a usage problem and stops.
 * @param message what the caller got wrong
 * @returns never returns
 */
function usageError(message: string): never {
  write(`tap-release: ${message}`)
  write("")
  write(USAGE)
  process.exit(EXIT_USAGE)
}

/** The tap a brew command names unless the caller says otherwise */
const DEFAULT_TAP_NAME = "nathandaven/tap"

/**
 * Rewrites the package list the readme carries, and reports what it found.
 * @param options the checkout, the flags, and the tap a brew command names
 * @returns nothing
 */
async function readmeRun({
  root,
  write: writeFiles,
  print,
  check,
  quiet,
  tapName,
}: {
  root: string
  write: boolean
  print: boolean
  check: boolean
  quiet: boolean
  tapName: string
}): Promise<void> {
  const tap = new LocalTap(root, { write: writeFiles })
  const table = packageTable(await loadAllManifests(tap), tapName)
  const readme = await tap.readFile(README_PATH)
  if (!readme) throw new Error(`the tap has no ${README_PATH}, so there is no package list to put the packages in`)

  const updated = replacePackages(readme.content, table)
  const changed = updated !== readme.content

  if (print) process.stdout.write(table)

  if (writeFiles && changed) {
    await tap.writeFile(README_PATH, updated, { branch: "", message: "" })
    if (!quiet) write(`wrote ${README_PATH}`)
  } else if (!quiet && !print) {
    write(`${README_PATH} ${changed ? "differs from" : "matches"} the package manifests`)
  }

  if (check && changed) {
    write(`${README_PATH} does not match the package manifests, run with --write to update it`)
    process.exitCode = 1
  }
}

/**
 * Runs one release against the checkout, and reports what it found.
 * @returns nothing
 */
async function main(): Promise<void> {
  let values: CommandLine | null
  try {
    values = parseCommandLine(process.argv.slice(2))
  } catch (error) {
    usageError(error instanceof Error ? error.message : String(error))
  }

  if (values === null) {
    process.stdout.write(`${USAGE}\n`)
    process.exit(0)
  }

  if (values.print && values.json) usageError("--print and --json cannot share a run, pick one")

  if (values.readme) {
    if (values.json) usageError("--readme and --json cannot share a run, pick one")
    await readmeRun({
      root: values.root ?? process.cwd(),
      write: values.write,
      print: values.print,
      check: values.check,
      quiet: values.quiet,
      tapName: values["tap-name"] ?? DEFAULT_TAP_NAME,
    })
    return
  }

  if (!values.package) usageError("--package is required")
  if (!values.tag) usageError("--tag is required")

  const releaseToken = process.env.RELEASE_TOKEN ?? process.env.HOMEBREW_FORGEJO_TOKEN ?? ""
  const logger = createLogger({
    secrets: [process.env.RELEASE_TOKEN, process.env.HOMEBREW_FORGEJO_TOKEN],
    write: values.quiet ? () => {} : write,
  })

  const root = values.root ?? process.cwd()
  const prepared = await prepareRelease({
    packageName: values.package,
    tag: values.tag,
    tap: new LocalTap(root),
    releaseToken,
    verifyBytes: values["verify-bytes"],
    log: logger,
  })

  if (prepared.skipped) {
    if (values.json) {
      process.stdout.write(`${JSON.stringify({ skipped: true, reason: prepared.reason, changed: false })}\n`)
    } else if (!values.quiet) {
      write(prepared.reason)
    }
    return
  }

  if (values.write && prepared.changed) {
    await writeFile(join(root, prepared.manifest.target.path), prepared.rendered, "utf8")
    logger(`wrote ${prepared.manifest.target.path}`)
  }

  if (values.print) process.stdout.write(prepared.rendered)

  if (values.json) {
    process.stdout.write(`${JSON.stringify({
      skipped: false,
      package: prepared.manifest.package,
      kind: prepared.manifest.kind,
      version: prepared.version,
      target: prepared.manifest.target.path,
      changed: prepared.changed,
      assets: prepared.platforms,
    })}\n`)
  } else if (!values.quiet) {
    const word = prepared.changed ? "differs from" : "matches"
    write(`${prepared.manifest.target.path} ${word} the release for ${prepared.version}`)
  }

  if (values.check && prepared.changed) {
    logger(`${prepared.manifest.target.path} does not match the release, run with --write to update it`)
    process.exitCode = 1
  }
}

try {
  await main()
} catch (error) {
  const message = error instanceof Error ? error.message : String(error)
  write(`tap-release: ${redact(message, [process.env.RELEASE_TOKEN, process.env.HOMEBREW_FORGEJO_TOKEN])}`)
  write("Run with --help to see the flags.")
  process.exitCode = 1
}
