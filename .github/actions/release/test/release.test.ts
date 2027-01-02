import assert from "node:assert/strict"
import test from "node:test"

import { createLogger } from "../src/log.ts"
import { PACKAGES_END, PACKAGES_START } from "../src/readme.ts"
import { assetName, prepareRelease, pullRequestBody, releaseBranch, runRelease } from "../src/release.ts"
import {
  MemoryTap,
  RELEASE_TOKEN,
  TEMPLATE,
  assetNames,
  digest,
  manifest,
  releaseAssets,
  startForge,
} from "./helpers.ts"
import type { MockService } from "./helpers.ts"

/**
 * Starts a mock forge serving the four assets the unit tests release.
 * @param options the version to serve and an asset to serve with the wrong bytes
 * @returns the running forge
 */
async function forge({ version = "0.1.7", corrupt }: { version?: string; corrupt?: string } = {}): Promise<MockService> {
  const { bodies, checksums } = releaseAssets(assetNames(version))
  return startForge({ version, bodies, checksums, corrupt })
}

/**
 * Builds a tap holding a manifest and template pointed at a forge.
 * @param host the forge url
 * @param options the file already committed and the pull requests already open
 * @returns the tap
 */
function tapFor(
  host: string,
  options: {
    formula?: string
    pullRequests?: { head: string; url: string }[]
    checks?: string[]
    settled?: string[]
    clean?: string[]
  } = {},
): MemoryTap {
  const { formula, pullRequests, checks, settled, clean } = options
  return new MemoryTap({
    files: {
      "packages/widget.json": JSON.stringify(manifest(host)),
      "packages/widget.rb.template": TEMPLATE,
      ...(formula ? { "Formula/widget.rb": formula } : {}),
    },
    pullRequests,
    ...(checks ? { checks } : {}),
    ...(settled ? { settled } : {}),
    ...(clean ? { clean } : {}),
  })
}

test("runRelease writes the rendered formula and opens one pull request", async (t) => {
  const service = await forge()
  t.after(() => service.close())

  const tap = tapFor(service.url)
  const result = await runRelease({ packageName: "widget", tag: "v0.1.7", tap, releaseToken: RELEASE_TOKEN })

  assert.equal(result.version, "0.1.7")
  assert.equal(result.changed, true)
  assert.match(result.pullRequestUrl, /^https:\/\/example\.test\/pull\/1$/)

  assert.equal(tap.writes.length, 1)
  const written = tap.writes[0]
  assert.ok(written)
  assert.equal(written.path, "Formula/widget.rb")
  assert.equal(written.branch, "release/widget-0.1.7")
  assert.equal(written.message, "Update widget to 0.1.7")
  assert.deepEqual(tap.branches, ["release/widget-0.1.7"])

  const formula = written.content
  assert.match(formula, /^class Widget < Formula$/m)
  assert.match(formula, /^  version "0\.1\.7"$/m)
  assert.match(formula, /^  desc "A widget for the test suite"$/m)
  assert.match(formula, /^    bin\.install "widget"$/m)
  assert.match(formula, new RegExp(`sha256 "${digest(Buffer.from("contents of widget_0.1.7_darwin_arm64.tar.gz"))}"`))

  assert.equal(tap.pullRequests.length, 1)
  const opened = tap.pullRequests[0]
  assert.ok(opened)
  assert.equal(opened.head, "release/widget-0.1.7")
  assert.equal(opened.base, "main")
  assert.equal(opened.title, "Update widget to 0.1.7")
  assert.match(String(opened.body), /matched `checksums\.txt`/)
})

test("a release also keeps the package list in the readme current", async (t) => {
  const service = await forge()
  t.after(() => service.close())

  const tap = tapFor(service.url)
  tap.files.set("README.md", `# tap\n\n${PACKAGES_START}\nstale\n${PACKAGES_END}\n`)

  await runRelease({ packageName: "widget", tag: "v0.1.7", tap, releaseToken: RELEASE_TOKEN, tapName: "someone/tap" })

  const readme = tap.writes.find((write) => write.path === "README.md")
  assert.ok(readme, "the run never wrote the readme")
  assert.equal(readme.branch, "release/widget-0.1.7")
  assert.equal(readme.message, "Update the package list")
  assert.match(readme.content, /^\| \[widget\]\(https:\/\/example\.test\/widget\) \| A widget for the test suite \| `brew install someone\/tap\/widget` \|$/m)
  assert.doesNotMatch(readme.content, /stale/)
})

test("a tap with no readme loses nothing when a release lands", async (t) => {
  const service = await forge()
  t.after(() => service.close())

  const tap = tapFor(service.url)
  await runRelease({ packageName: "widget", tag: "v0.1.7", tap, releaseToken: RELEASE_TOKEN, tapName: "someone/tap" })

  assert.deepEqual(tap.writes.map((write) => write.path), ["Formula/widget.rb"])
})

test("a second run against the same release changes nothing", async (t) => {
  const service = await forge()
  t.after(() => service.close())

  const tap = tapFor(service.url)
  await runRelease({ packageName: "widget", tag: "v0.1.7", tap, releaseToken: RELEASE_TOKEN })

  const again = await runRelease({ packageName: "widget", tag: "v0.1.7", tap, releaseToken: RELEASE_TOKEN })
  assert.equal(again.version, "0.1.7")
  assert.equal(again.changed, false)
  assert.equal(again.pullRequestUrl, "https://example.test/pull/1")
  assert.equal(tap.writes.length, 1)
  assert.equal(tap.pullRequests.length, 1)
})

test("a repeated run reuses the open pull request instead of opening a second", async (t) => {
  const service = await forge()
  t.after(() => service.close())

  const tap = tapFor(service.url, {
    pullRequests: [{ head: releaseBranch("widget", "0.1.7"), url: "https://example.test/pull/9" }],
  })
  const result = await runRelease({ packageName: "widget", tag: "v0.1.7", tap, releaseToken: RELEASE_TOKEN })

  assert.equal(result.changed, true)
  assert.equal(result.pullRequestUrl, "https://example.test/pull/9")
  assert.equal(tap.pullRequests.length, 1)
})

test("a run turns native squash auto-merge on by default", async (t) => {
  const service = await forge()
  t.after(() => service.close())

  const tap = tapFor(service.url)
  const lines: string[] = []
  await runRelease({
    packageName: "widget",
    tag: "v0.1.7",
    tap,
    releaseToken: RELEASE_TOKEN,
    log: (line) => lines.push(line),
  })

  assert.deepEqual(tap.autoMerge, [
    {
      url: "https://example.test/pull/1",
      headline: "bump widget to 0.1.7",
      body: "verified release assets and ci checks",
    },
  ])
  assert.match(lines.join("\n"), /turned on native auto-merge for https:\/\/example\.test\/pull\/1/)
})

test("auto-merge false leaves the pull request for a person", async (t) => {
  const service = await forge()
  t.after(() => service.close())

  const tap = tapFor(service.url)
  const result = await runRelease({
    packageName: "widget",
    tag: "v0.1.7",
    tap,
    releaseToken: RELEASE_TOKEN,
    autoMerge: false,
  })

  assert.equal(result.changed, true)
  assert.equal(tap.pullRequests.length, 1)
  assert.deepEqual(tap.autoMerge, [])

  const body = String(tap.pullRequests[0]?.body)
  assert.match(body, /Auto-merge is off for this run/)
  assert.equal(body.includes("Native auto-merge is on"), false)
})

test("the pull request body says github merges once the checks pass", async (t) => {
  const service = await forge()
  t.after(() => service.close())

  const tap = tapFor(service.url)
  await runRelease({ packageName: "widget", tag: "v0.1.7", tap, releaseToken: RELEASE_TOKEN })

  const body = String(tap.pullRequests[0]?.body)
  assert.match(body, /Native auto-merge is on, so GitHub squash-merges it once `action` and `formula` pass on `main`/)
  assert.match(body, /`auto-merge: false`/)
  assert.equal(body.includes("never merges"), false)
})

test("a pull request github calls clean is squashed on the spot", async (t) => {
  const service = await forge()
  t.after(() => service.close())

  const tap = tapFor(service.url, { clean: ["https://example.test/pull/1"] })
  const lines: string[] = []
  await runRelease({
    packageName: "widget",
    tag: "v0.1.7",
    tap,
    releaseToken: RELEASE_TOKEN,
    log: (line) => lines.push(line),
  })

  assert.deepEqual(tap.merges, ["https://example.test/pull/1"])
  assert.match(lines.join("\n"), /squashed https:\/\/example\.test\/pull\/1 directly, because GitHub reported it already clean/)
})

test("a repeated run finds auto-merge already on and leaves it alone", async (t) => {
  const service = await forge()
  t.after(() => service.close())

  const tap = tapFor(service.url)
  const first = await runRelease({ packageName: "widget", tag: "v0.1.7", tap, releaseToken: RELEASE_TOKEN })

  const lines: string[] = []
  const again = await runRelease({
    packageName: "widget",
    tag: "v0.1.7",
    tap,
    releaseToken: RELEASE_TOKEN,
    log: (line) => lines.push(line),
  })

  assert.equal(again.pullRequestUrl, first.pullRequestUrl)
  assert.equal(tap.autoMerge.length, 2)
  assert.match(lines.join("\n"), /native auto-merge was already on for https:\/\/example\.test\/pull\/1/)
})

test("an unchanged formula still turns auto-merge on for the open pull request", async (t) => {
  const service = await forge()
  t.after(() => service.close())

  const prepared = await prepareRelease({
    packageName: "widget",
    tag: "v0.1.7",
    tap: tapFor(service.url),
    releaseToken: RELEASE_TOKEN,
  })

  const tap = tapFor(service.url, {
    // the committed file already matches the release, which leaves the pull request alone
    formula: prepared.rendered,
    pullRequests: [{ head: releaseBranch("widget", "0.1.7"), url: "https://example.test/pull/9" }],
    // an earlier run already asked for auto-merge, so this one only confirms the state
    settled: ["https://example.test/pull/9"],
  })

  const result = await runRelease({ packageName: "widget", tag: "v0.1.7", tap, releaseToken: RELEASE_TOKEN })

  assert.equal(result.changed, false)
  assert.equal(result.pullRequestUrl, "https://example.test/pull/9")
  assert.deepEqual(tap.autoMerge, [
    { url: "https://example.test/pull/9", headline: "bump widget to 0.1.7", body: "verified release assets and ci checks" },
  ])
  assert.equal(tap.writes.length, 0)
})

test("a branch protection that drops a check stops the run before the pull request", async (t) => {
  const service = await forge()
  t.after(() => service.close())

  const tap = tapFor(service.url, { checks: ["action"] })
  await assert.rejects(
    runRelease({ packageName: "widget", tag: "v0.1.7", tap, releaseToken: RELEASE_TOKEN }),
    /does not require the formula checks/,
  )
  assert.equal(tap.writes.length, 0)
  assert.equal(tap.pullRequests.length, 0)
  assert.deepEqual(tap.autoMerge, [])
})

test("a dry run reads no branch protection and enables nothing", async (t) => {
  const service = await forge()
  t.after(() => service.close())

  const tap = tapFor(service.url, { checks: [] })
  const result = await runRelease({
    packageName: "widget",
    tag: "v0.1.7",
    tap,
    releaseToken: RELEASE_TOKEN,
    publish: false,
  })

  assert.equal(result.changed, true)
  assert.deepEqual(tap.autoMerge, [])
})

test("runRelease refuses to move a formula backwards", async (t) => {
  const service = await forge()
  t.after(() => service.close())

  const tap = tapFor(service.url, { formula: 'class Widget < Formula\n  version "0.2.0"\nend\n' })
  await assert.rejects(
    runRelease({ packageName: "widget", tag: "v0.1.7", tap, releaseToken: RELEASE_TOKEN }),
    /0\.2\.0.*0\.1\.7.*downgrad/,
  )
  assert.equal(tap.writes.length, 0)
})

test("a run that asks for the bytes stops when an asset does not match the checksums file", async (t) => {
  const service = await forge({ corrupt: "widget_0.1.7_linux_arm64.tar.gz" })
  t.after(() => service.close())

  const tap = tapFor(service.url)
  await assert.rejects(
    runRelease({ packageName: "widget", tag: "v0.1.7", tap, releaseToken: RELEASE_TOKEN, verifyBytes: true }),
    /widget_0\.1\.7_linux_arm64\.tar\.gz hashes to \w+ and checksums\.txt says \w+/,
  )
  assert.equal(tap.writes.length, 0)
  assert.equal(tap.pullRequests.length, 0)
})

test("a default run asks the forge for no platform asset", async (t) => {
  const service = await forge()
  t.after(() => service.close())

  const tap = tapFor(service.url)
  await runRelease({ packageName: "widget", tag: "v0.1.7", tap, releaseToken: RELEASE_TOKEN })

  const asked = service.requests.map((request) => request.path)
  // the checksums file is the only asset a default run reads
  assert.deepEqual(asked.filter((path) => path.startsWith("/assets/")), ["/assets/checksums.txt"])
})

test("a default run trusts the checksums file, so the bytes never come down to be hashed", async (t) => {
  const service = await forge({ corrupt: "widget_0.1.7_linux_arm64.tar.gz" })
  t.after(() => service.close())

  const tap = tapFor(service.url)
  const result = await runRelease({ packageName: "widget", tag: "v0.1.7", tap, releaseToken: RELEASE_TOKEN })

  assert.equal(result.changed, true)
  assert.equal(service.requests.some((request) => request.path.startsWith("/assets/widget_")), false)
})

test("a release digest that disagrees with the checksums file stops the run before any download", async (t) => {
  const { bodies, checksums } = releaseAssets(assetNames("0.1.7"))
  // the forge reports the digest of the bytes it holds, and the checksums file disagrees
  const service = await startForge({
    version: "0.1.7",
    bodies,
    checksums: checksums.replace(/^[0-9a-f]{64}/m, "0".repeat(64)),
    forge: "github",
  })
  t.after(() => service.close())

  const declared = manifest(service.url)
  const tap = new MemoryTap({
    files: {
      "packages/widget.json": JSON.stringify({ ...declared, release: { ...declared.release, forge: "github" } }),
      "packages/widget.rb.template": TEMPLATE,
    },
  })

  await assert.rejects(
    runRelease({
      packageName: "widget",
      tag: "v0.1.7",
      tap,
      releaseToken: RELEASE_TOKEN,
      githubApiUrl: service.url,
    }),
    /reads sha256:\w+ in the release and 0{64} in checksums\.txt/,
  )
  assert.equal(service.requests.some((request) => request.path.startsWith("/assets/widget_")), false)
})

test("runRelease stops when the release is missing a declared asset", async (t) => {
  const service = await forge()
  t.after(() => service.close())

  const declared = manifest(service.url)
  const tap = new MemoryTap({
    files: {
      "packages/widget.json": JSON.stringify({
        ...declared,
        assets: {
          checksums: "checksums.txt",
          platforms: {
            macos_arm64: "widget_{version}_darwin_arm64.tar.gz",
            freebsd_intel: "widget_{version}_freebsd_amd64.tar.gz",
          },
        },
      }),
      "packages/widget.rb.template": TEMPLATE,
    },
  })

  await assert.rejects(
    runRelease({ packageName: "widget", tag: "v0.1.7", tap, releaseToken: RELEASE_TOKEN }),
    /carries no widget_0\.1\.7_freebsd_amd64\.tar\.gz/,
  )
})

test("runRelease skips a ref that is not a version", async (t) => {
  const service = await forge()
  t.after(() => service.close())

  const tap = tapFor(service.url)
  const lines: string[] = []
  const result = await runRelease({
    packageName: "widget",
    tag: "main",
    tap,
    releaseToken: RELEASE_TOKEN,
    log: (line) => lines.push(line),
  })

  assert.deepEqual(result, { version: "", changed: false, pullRequestUrl: "" })
  assert.match(lines.join("\n"), /main is not a version tag/)
  assert.equal(tap.writes.length, 0)
})

test("runRelease skips a version the forge has no release for", async (t) => {
  const service = await forge()
  t.after(() => service.close())

  const tap = tapFor(service.url)
  const result = await runRelease({ packageName: "widget", tag: "v0.1.8", tap, releaseToken: RELEASE_TOKEN })
  assert.deepEqual(result, { version: "", changed: false, pullRequestUrl: "" })
})

test("runRelease stops when the forge refuses the token", async (t) => {
  const service = await forge()
  t.after(() => service.close())

  const tap = tapFor(service.url)
  await assert.rejects(
    runRelease({ packageName: "widget", tag: "v0.1.7", tap, releaseToken: "the-wrong-token" }),
    /answered 401/,
  )
})

test("no token reaches a log line", async (t) => {
  const service = await forge()
  t.after(() => service.close())

  const lines: string[] = []
  const tap = tapFor(service.url)
  await runRelease({
    packageName: "widget",
    tag: "v0.1.7",
    tap,
    releaseToken: RELEASE_TOKEN,
    log: createLogger({ secrets: [RELEASE_TOKEN], write: (line) => lines.push(line) }),
  })

  assert.ok(lines.length > 0)
  assert.equal(lines.join("\n").includes(RELEASE_TOKEN), false)
})

test("publish false verifies the release and writes nothing", async (t) => {
  const service = await forge()
  t.after(() => service.close())

  const tap = tapFor(service.url)
  const result = await runRelease({ packageName: "widget", tag: "v0.1.7", tap, releaseToken: RELEASE_TOKEN, publish: false })

  assert.equal(result.changed, true)
  assert.equal(result.pullRequestUrl, "")
  assert.equal(tap.writes.length, 0)
  assert.equal(tap.pullRequests.length, 0)
})

test("prepareRelease hands back the rendered formula without touching the tap", async (t) => {
  const service = await forge()
  t.after(() => service.close())

  const tap = tapFor(service.url)
  const prepared = await prepareRelease({ packageName: "widget", tag: "v0.1.7", tap, releaseToken: RELEASE_TOKEN })

  assert.equal(prepared.skipped, false)
  assert.equal(prepared.version, "0.1.7")
  assert.equal(prepared.changed, true)
  assert.deepEqual(Object.keys(prepared.platforms).sort(), ["linux_arm64", "linux_intel", "macos_arm64", "macos_intel"])
  assert.equal(tap.writes.length, 0)
  assert.equal(tap.pullRequests.length, 0)
})

test("prepareRelease stamps a prerelease as it finds it", async (t) => {
  const service = await forge({ version: "0.2.0-rc.1" })
  t.after(() => service.close())

  const tap = tapFor(service.url)
  const prepared = await prepareRelease({ packageName: "widget", tag: "v0.2.0-rc.1", tap, releaseToken: RELEASE_TOKEN })
  assert.equal(prepared.version, "0.2.0-rc.1")
  assert.match(prepared.rendered, /^  version "0\.2\.0-rc\.1"$/m)
})

test("a manifest that names an unknown forge stops the run", async (t) => {
  const service = await forge()
  t.after(() => service.close())

  const declared = manifest(service.url)
  const tap = new MemoryTap({
    files: {
      "packages/widget.json": JSON.stringify({ ...declared, release: { ...declared.release, forge: "codeberg" } }),
      "packages/widget.rb.template": TEMPLATE,
    },
  })

  await assert.rejects(
    runRelease({ packageName: "widget", tag: "v0.1.7", tap, releaseToken: RELEASE_TOKEN }),
    /the manifest asks for a codeberg release/,
  )
})

test("a manifest that names an unknown kind stops the run", async () => {
  const declared = manifest("https://example.test")
  const tap = new MemoryTap({
    files: {
      "packages/widget.json": JSON.stringify({ ...declared, kind: "app" }),
      "packages/widget.rb.template": TEMPLATE,
    },
  })

  await assert.rejects(prepareRelease({ packageName: "widget", tag: "v0.1.7", tap }), /asks for the kind app/)
})

test("a description brew audit would reject stops the run", async () => {
  const declared = manifest("https://example.test")

  const lowercased = new MemoryTap({
    files: {
      "packages/widget.json": JSON.stringify({ ...declared, description: "a widget for the test suite" }),
      "packages/widget.rb.template": TEMPLATE,
    },
  })
  await assert.rejects(
    prepareRelease({ packageName: "widget", tag: "v0.1.7", tap: lowercased }),
    /description that does not start with a capital/,
  )

  const tooLong = new MemoryTap({
    files: {
      "packages/widget.json": JSON.stringify({ ...declared, description: `A${" widget".repeat(20)}` }),
      "packages/widget.rb.template": TEMPLATE,
    },
  })
  await assert.rejects(
    prepareRelease({ packageName: "widget", tag: "v0.1.7", tap: tooLong }),
    /character description, and brew audit takes 80/,
  )
})

test("a formula with no bin stops the run, because it would install nothing", async () => {
  const { bin: _bin, ...declared } = manifest("https://example.test")
  const tap = new MemoryTap({
    files: {
      "packages/widget.json": JSON.stringify(declared),
      "packages/widget.rb.template": TEMPLATE,
    },
  })

  await assert.rejects(prepareRelease({ packageName: "widget", tag: "v0.1.7", tap }), /is a formula and carries no bin/)
})

test("a bin list installs every binary it names", async (t) => {
  const service = await forge()
  t.after(() => service.close())

  const declared = manifest(service.url)
  const tap = new MemoryTap({
    files: {
      "packages/widget.json": JSON.stringify({ ...declared, bin: ["widget", "widgetd"] }),
      "packages/widget.rb.template": TEMPLATE.replace('bin.install "{{bin}}"', "bin.install {{bins}}"),
    },
  })

  const prepared = await prepareRelease({ packageName: "widget", tag: "v0.1.7", tap, releaseToken: RELEASE_TOKEN })
  assert.match(prepared.rendered, /^    bin\.install "widget", "widgetd"$/m)
})

test("a cask url carries the version stanza and the plain url does not", async (t) => {
  const service = await forge()
  t.after(() => service.close())

  const declared = manifest(service.url)
  const tap = new MemoryTap({
    files: {
      "packages/widget.json": JSON.stringify({
        ...declared,
        kind: "cask",
        bin: undefined,
        target: { path: "Casks/widget.rb", template: "packages/widget.rb.template" },
      }),
      "packages/widget.rb.template": "url \"{{cask-url.macos_arm64}}\"\nplain \"{{url.macos_arm64}}\"\n",
    },
  })

  const prepared = await prepareRelease({ packageName: "widget", tag: "v0.1.7", tap, releaseToken: RELEASE_TOKEN })
  assert.match(prepared.rendered, /^url ".*widget_#\{version\}_darwin_arm64\.tar\.gz"$/m)
  assert.match(prepared.rendered, /^plain ".*widget_0\.1\.7_darwin_arm64\.tar\.gz"$/m)
})

test("a bin list with a name ruby cannot take stops the run", async () => {
  const declared = manifest("https://example.test")
  const tap = new MemoryTap({
    files: {
      "packages/widget.json": JSON.stringify({ ...declared, bin: ["widget", "widget d"] }),
      "packages/widget.rb.template": TEMPLATE,
    },
  })

  await assert.rejects(prepareRelease({ packageName: "widget", tag: "v0.1.7", tap }), /names the binary widget d, and a binary name/)
})

test("an empty bin list stops the run, because the formula would install nothing", async () => {
  const declared = manifest("https://example.test")
  const tap = new MemoryTap({
    files: {
      "packages/widget.json": JSON.stringify({ ...declared, bin: [] }),
      "packages/widget.rb.template": TEMPLATE,
    },
  })

  await assert.rejects(prepareRelease({ packageName: "widget", tag: "v0.1.7", tap }), /names an empty bin list/)
})

test("a cask needs no bin, so a manifest without one releases fine", async () => {
  const declared = manifest("https://example.test")
  const { bin: _bin, ...cask } = declared
  const tap = new MemoryTap({
    files: {
      "packages/widget.json": JSON.stringify({
        ...cask,
        kind: "cask",
        target: { ...declared.target, path: "Casks/widget.rb" },
      }),
      "packages/widget.rb.template": TEMPLATE,
    },
  })

  // a tag that is not a version stops before the release lookup, so this only proves validation
  const prepared = await prepareRelease({ packageName: "widget", tag: "main", tap })
  assert.equal(prepared.skipped, true)
  assert.equal(prepared.manifest.kind, "cask")
})

test("the pull request body names the kind it publishes", () => {
  const platforms = {
    macos_arm64: { name: "widget.dmg", url: "https://example.test/widget.dmg", sha256: "a".repeat(64) },
  }
  const declared = manifest("https://example.test")

  const caskBody = pullRequestBody({ ...declared, kind: "cask" }, "0.1.7", "v0.1.7", platforms)
  assert.match(caskBody, /publishes the cask/)
  assert.equal(caskBody.includes("publishes the formula"), false)

  const formulaBody = pullRequestBody(declared, "0.1.7", "v0.1.7", platforms)
  assert.match(formulaBody, /publishes the formula/)
  assert.match(formulaBody, /Bumps the `widget` formula to 0\.1\.7/)
  assert.match(formulaBody, /Native auto-merge is on/)
})

test("a manifest missing a key stops the run", async () => {
  const { homepage: _homepage, ...incomplete } = manifest("https://example.test")
  const tap = new MemoryTap({
    files: {
      "packages/widget.json": JSON.stringify(incomplete),
      "packages/widget.rb.template": TEMPLATE,
    },
  })

  await assert.rejects(prepareRelease({ packageName: "widget", tag: "v0.1.7", tap }), /packages\/widget\.json is missing homepage/)
})

test("a package with no manifest stops the run", async () => {
  const tap = new MemoryTap({ files: {} })
  await assert.rejects(prepareRelease({ packageName: "widget", tag: "v0.1.7", tap }), /the tap has no packages\/widget\.json/)
})

test("a package whose template is missing stops the run", async () => {
  const tap = new MemoryTap({ files: { "packages/widget.json": JSON.stringify(manifest("https://example.test")) } })
  await assert.rejects(prepareRelease({ packageName: "widget", tag: "v0.1.7", tap }), /the tap has no such file/)
})

test("an asset with no line in the checksums file stops the run", async (t) => {
  const service = await startForge({
    version: "0.1.7",
    bodies: new Map([["widget_0.1.7_darwin_arm64.tar.gz", Buffer.from("bytes")]]),
    checksums: `${"0".repeat(64)}  something-else.tar.gz`,
  })
  t.after(() => service.close())

  const tap = new MemoryTap({
    files: {
      "packages/widget.json": JSON.stringify({
        ...manifest(service.url),
        assets: { checksums: "checksums.txt", platforms: { macos_arm64: "widget_{version}_darwin_arm64.tar.gz" } },
      }),
      "packages/widget.rb.template": TEMPLATE,
    },
  })

  await assert.rejects(
    prepareRelease({ packageName: "widget", tag: "v0.1.7", tap, releaseToken: RELEASE_TOKEN }),
    /has no line for widget_0\.1\.7_darwin_arm64\.tar\.gz/,
  )
})

test("assetName expands the version placeholder and leaves other text alone", () => {
  assert.equal(assetName("widget_{version}_x.tar.gz", "1.2.3"), "widget_1.2.3_x.tar.gz")
  assert.equal(assetName("widget.tar.gz", "1.2.3"), "widget.tar.gz")
})

test("a committed file with no version line stops the run instead of being overwritten", async (t) => {
  const service = await forge()
  t.after(() => service.close())

  const tap = tapFor(service.url, { formula: 'url "https://example.test/widget.tar.gz"\n' })
  await assert.rejects(
    prepareRelease({ packageName: "widget", tag: "v0.1.7", tap, releaseToken: RELEASE_TOKEN }),
    /no version line the action can read/,
  )
})

test("a committed version the comparison cannot order stops the run", async (t) => {
  const service = await forge()
  t.after(() => service.close())

  const tap = tapFor(service.url, { formula: '  version "latest"\n' })
  await assert.rejects(
    prepareRelease({ packageName: "widget", tag: "v0.1.7", tap, releaseToken: RELEASE_TOKEN }),
    /cannot order against/,
  )
})

test("a lower tag never replaces a higher version already in the tap", async (t) => {
  const service = await forge({ version: "0.1.9" })
  t.after(() => service.close())

  const tap = tapFor(service.url, { formula: '  version "0.1.10"\n' })
  await assert.rejects(
    prepareRelease({ packageName: "widget", tag: "v0.1.9", tap, releaseToken: RELEASE_TOKEN }),
    /instead of downgrading/,
  )
})

test("ten comes after nine, so a bump from 0.1.9 to 0.1.10 goes through", async (t) => {
  const service = await forge({ version: "0.1.10" })
  t.after(() => service.close())

  const tap = tapFor(service.url, { formula: '  version "0.1.9"\n' })
  const prepared = await prepareRelease({ packageName: "widget", tag: "v0.1.10", tap, releaseToken: RELEASE_TOKEN })
  assert.equal(prepared.version, "0.1.10")
  assert.equal(prepared.changed, true)
})

test("a manifest that points a cask into Formula never reaches the api", async () => {
  const tap = new MemoryTap({
    files: {
      "packages/widget.json": JSON.stringify({
        ...manifest("https://example.test"),
        kind: "cask",
        target: { path: "Formula/widget.rb", template: "packages/widget.rb.template" },
      }),
      "packages/widget.rb.template": TEMPLATE,
    },
  })
  await assert.rejects(prepareRelease({ packageName: "widget", tag: "v0.1.7", tap }), /has to sit directly under Casks/)
})

test("a package name that could reach another file never reaches the api", async () => {
  const tap = new MemoryTap({ files: {} })
  await assert.rejects(prepareRelease({ packageName: "../secrets", tag: "v0.1.7", tap }), /plain lowercase letters/)
})

test("a manifest whose host is not https never gets a token", async () => {
  const tap = new MemoryTap({
    files: {
      "packages/widget.json": JSON.stringify(manifest("http://forge.example.test")),
      "packages/widget.rb.template": TEMPLATE,
    },
  })
  await assert.rejects(prepareRelease({ packageName: "widget", tag: "v0.1.7", tap }), /has to be https/)
})

test("an asset the api points at another host never gets a token", async (t) => {
  const { bodies, checksums } = releaseAssets(assetNames("0.1.7"))
  // the release is honest about the digests, but one asset url points somewhere else
  const service = await startForge({ version: "0.1.7", bodies, checksums, assetHost: "https://evil.example" })
  t.after(() => service.close())

  const tap = tapFor(service.url)
  await assert.rejects(
    prepareRelease({ packageName: "widget", tag: "v0.1.7", tap, releaseToken: RELEASE_TOKEN, verifyBytes: true }),
    /origin the manifest does not name/,
  )
  // the lookup carried the token, and no asset download ever started
  assert.equal(service.requests.some((request) => request.path.startsWith("/assets/")), false)
})
