import assert from "node:assert/strict"
import { spawn } from "node:child_process"
import { mkdtemp, rm, writeFile } from "node:fs/promises"
import { tmpdir } from "node:os"
import { join } from "node:path"
import test from "node:test"

/** One completed process. */
interface Result {
  code: number | null
  stdout: string
  stderr: string
}

/**
 * Runs a command with a timeout and captures both output streams.
 * @param command the program to run
 * @param args the arguments to pass
 * @param env additional environment variables
 * @returns the exit code and both output streams
 */
function run(command: string, args: string[], env: Record<string, string>): Promise<Result> {
  return new Promise((resolve, reject) => {
    const child = spawn(command, args, { env: { ...process.env, ...env } })
    let stdout = ""
    let stderr = ""
    const timer = setTimeout(() => {
      child.kill("SIGTERM")
      reject(new Error(`${command} timed out`))
    }, 20_000)

    child.stdout.on("data", (chunk: Buffer) => (stdout += chunk.toString()))
    child.stderr.on("data", (chunk: Buffer) => (stderr += chunk.toString()))
    child.on("error", (error) => {
      clearTimeout(timer)
      reject(error)
    })
    child.on("close", (code) => {
      clearTimeout(timer)
      resolve({ code, stdout, stderr })
    })
  })
}

const probe = await run("which", ["brew"], {})
const hasBrew = probe.code === 0

test(
  "homebrew expands the formula token only in the downloader",
  { skip: hasBrew ? false : "brew is not installed" },
  async (t) => {
    const root = await mkdtemp(join(tmpdir(), "tap-token-probe-"))
    t.after(() => rm(root, { recursive: true, force: true }))
    const script = join(root, "probe.rb")
    const ruby = [
      'ENV["HOMEBREW_FORGEJO_TOKEN"] = "[REDACTED:HOMEBREW_FORGEJO_TOKEN]"',
      "specs = ENV.clear_sensitive_environment_for_eval! do",
      '  token = ENV["HOMEBREW_FORGEJO_TOKEN"].to_s',
      '  { headers: token.empty? ? [] : ["Authorization: token #{token}"].freeze }',
      "end",
      'expected = "Authorization: token {{HOMEBREW_DEFERRED_ENV:HOMEBREW_FORGEJO_TOKEN}}"',
      'raise "wrong evaluated headers: #{specs.inspect}" unless specs[:headers] == [expected]',
      'strategy = CurlDownloadStrategy.new("https://example.test/asset.tar.gz", "tokenprobe", "0.0.1", **specs)',
      "strategy.allow_deferred_environment_expansion!",
      "arguments = strategy._curl_args",
      'raise "token was not expanded" unless arguments.include?("Authorization: token [REDACTED:HOMEBREW_FORGEJO_TOKEN]")',
      'puts "ok"',
      "",
    ].join("\n")
    await writeFile(script, ruby, "utf8")

    const result = await run("brew", ["ruby", script], {
      HOMEBREW_NO_AUTO_UPDATE: "1",
      HOMEBREW_NO_ANALYTICS: "1",
      HOMEBREW_NO_ENV_HINTS: "1",
    })

    assert.equal(result.code, 0, `brew ruby failed:\n${result.stdout}\n${result.stderr}`)
    assert.match(result.stdout, /^ok$/m)
  },
)
