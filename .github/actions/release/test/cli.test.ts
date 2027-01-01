import assert from "node:assert/strict"
import test from "node:test"
import { execFile } from "node:child_process"
import { fileURLToPath } from "node:url"
import { mkdir, mkdtemp, readFile, writeFile } from "node:fs/promises"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { promisify } from "node:util"

import { RELEASE_TOKEN, TEMPLATE, assetNames, digest, manifest, releaseAssets, startForge } from "./helpers.ts"

const run = promisify(execFile)

/** The built cli, which the pretest build leaves next to the bundle */
const CLI = fileURLToPath(new URL("../dist/cli.js", import.meta.url))

/** What a cli run produced, on either side of a failure */
interface CliResult {
  stdout: string
  stderr: string
  code: number
}

/** What a cli run needs */
interface CliOptions {
  cwd?: string
  env?: Record<string, string>
}

/**
 * Runs the cli and answers with its streams and exit code, because a usage problem is an exit code.
 * @param args the arguments to pass
 * @param options where to run and what the environment holds
 * @returns what the run produced
 */
async function cli(args: string[], options: CliOptions = {}): Promise<CliResult> {
  try {
    const result = await run(process.execPath, [CLI, ...args], { cwd: options.cwd, env: { ...process.env, ...options.env } })
    return { stdout: result.stdout, stderr: result.stderr, code: 0 }
  } catch (error) {
    const failed = error as { stdout?: string; stderr?: string; code?: number }
    return { stdout: failed.stdout ?? "", stderr: failed.stderr ?? "", code: failed.code ?? 1 }
  }
}

/**
 * Builds a checkout holding a manifest and template pointed at a forge.
 * @param host the forge url
 * @param formula the formula already committed, if any
 * @returns the checkout path
 */
async function checkout(host: string, formula?: string): Promise<string> {
  const root = await mkdtemp(join(tmpdir(), "tap-release-"))
  await mkdir(join(root, "packages"), { recursive: true })
  await writeFile(join(root, "packages/widget.json"), JSON.stringify(manifest(host)))
  await writeFile(join(root, "packages/widget.rb.template"), TEMPLATE)
  if (formula !== undefined) {
    await mkdir(join(root, "Formula"), { recursive: true })
    await writeFile(join(root, "Formula/widget.rb"), formula)
  }
  return root
}

/**
 * Starts a mock forge serving the four unit test assets.
 * @returns the running forge
 */
async function forge() {
  const { bodies, checksums } = releaseAssets(assetNames("0.1.7"))
  return startForge({ version: "0.1.7", bodies, checksums })
}

test("--help prints the usage and exits 0", async () => {
  const result = await cli(["--help"])
  assert.equal(result.code, 0)
  assert.match(result.stdout, /tap-release reads the release behind a tag/)
  assert.match(result.stdout, /--check/)
  assert.match(result.stdout, /--verify-bytes/)
})

test("a default cli run reads the checksums file and no platform asset", async (t) => {
  const service = await forge()
  t.after(() => service.close())

  const root = await checkout(service.url)
  const result = await cli(["--package", "widget", "--tag", "v0.1.7", "--root", root], { env: { RELEASE_TOKEN } })

  assert.equal(result.code, 0)
  assert.deepEqual(
    service.requests.map((request) => request.path).filter((path) => path.startsWith("/assets/")),
    ["/assets/checksums.txt"],
  )
})

test("--verify-bytes pulls every asset before it reports a mismatch", async (t) => {
  const { bodies, checksums } = releaseAssets(assetNames("0.1.7"))
  const service = await startForge({ version: "0.1.7", bodies, checksums, corrupt: "widget_0.1.7_linux_arm64.tar.gz" })
  t.after(() => service.close())

  const root = await checkout(service.url)
  const result = await cli(["--package", "widget", "--tag", "v0.1.7", "--root", root, "--verify-bytes"], {
    env: { RELEASE_TOKEN },
  })

  assert.equal(result.code, 1)
  assert.match(result.stderr, /hashes to \w+ and checksums\.txt says \w+/)
  assert.equal(service.requests.some((request) => request.path.startsWith("/assets/widget_")), true)
})

test("a missing --package is a usage error", async () => {
  const result = await cli(["--tag", "v0.1.7"])
  assert.equal(result.code, 2)
  assert.match(result.stderr, /--package is required/)
})

test("a missing --tag is a usage error", async () => {
  const result = await cli(["--package", "widget"])
  assert.equal(result.code, 2)
  assert.match(result.stderr, /--tag is required/)
})

test("an unknown flag is a usage error", async () => {
  const result = await cli(["--package", "widget", "--tag", "v0.1.7", "--nope"])
  assert.equal(result.code, 2)
})

test("--print writes the rendered file to stdout and leaves the checkout alone", async (t) => {
  const service = await forge()
  t.after(() => service.close())

  const root = await checkout(service.url)
  const result = await cli(["--package", "widget", "--tag", "v0.1.7", "--print", "--root", root], { env: { RELEASE_TOKEN } })

  assert.equal(result.code, 0)
  assert.match(result.stdout, /^class Widget < Formula$/m)
  assert.match(result.stdout, /^  version "0\.1\.7"$/m)
  assert.match(result.stdout, new RegExp(`sha256 "${digest("contents of widget_0.1.7_darwin_arm64.tar.gz")}"`))
  assert.match(result.stderr, /differs from the release for 0\.1\.7/)
  await assert.rejects(readFile(join(root, "Formula/widget.rb"), "utf8"))
})

test("--check exits 1 on drift, --write settles it, and --check then passes", async (t) => {
  const service = await forge()
  t.after(() => service.close())

  const root = await checkout(service.url, 'class Widget < Formula\n  version "0.1.6"\nend\n')

  const drifted = await cli(["--package", "widget", "--tag", "v0.1.7", "--check", "--root", root], { env: { RELEASE_TOKEN } })
  assert.equal(drifted.code, 1)
  assert.match(drifted.stderr, /does not match the release/)

  const written = await cli(["--package", "widget", "--tag", "v0.1.7", "--write", "--root", root], { env: { RELEASE_TOKEN } })
  assert.equal(written.code, 0)
  assert.match(await readFile(join(root, "Formula/widget.rb"), "utf8"), /^  version "0\.1\.7"$/m)

  const settled = await cli(["--package", "widget", "--tag", "v0.1.7", "--check", "--root", root], { env: { RELEASE_TOKEN } })
  assert.equal(settled.code, 0)
})

test("--json prints one result document", async (t) => {
  const service = await forge()
  t.after(() => service.close())

  const root = await checkout(service.url)
  const result = await cli(["--package", "widget", "--tag", "v0.1.7", "--json", "--root", root], { env: { RELEASE_TOKEN } })
  assert.equal(result.code, 0)

  const document = JSON.parse(result.stdout) as { version: string; changed: boolean; kind: string; target: string }
  assert.equal(document.version, "0.1.7")
  assert.equal(document.changed, true)
  assert.equal(document.kind, "formula")
  assert.equal(document.target, "Formula/widget.rb")
})

test("a tag that is not a version is a quiet skip", async () => {
  const root = await checkout("https://forge.invalid")
  const result = await cli(["--package", "widget", "--tag", "main", "--root", root])
  assert.equal(result.code, 0)
  assert.match(result.stderr, /main is not a version tag/)
})

test("a release the forge refuses reports the failure without the token", async (t) => {
  const service = await forge()
  t.after(() => service.close())

  const root = await checkout(service.url)
  const result = await cli(["--package", "widget", "--tag", "v0.1.7", "--check", "--root", root], {
    env: { RELEASE_TOKEN: "a-different-secret-value", HOMEBREW_FORGEJO_TOKEN: "" },
  })

  assert.equal(result.code, 1)
  assert.match(result.stderr, /answered 401/)
  assert.equal(result.stderr.includes("a-different-secret-value"), false)
})
