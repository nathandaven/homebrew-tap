import assert from "node:assert/strict"
import test from "node:test"

import { prepareRelease, runRelease } from "../src/release.ts"
import { RELEASE_TOKEN, digest, fixtureManifest, fixtureTap, releaseAssets, startForge } from "./helpers.ts"

/**
 * Builds the release the fixture manifest declares, so a fixture release is never hand written.
 * @param name the fixture directory
 * @param version the version to publish
 * @returns the bodies and the checksums file, named the way the manifest names them
 */
async function fixtureRelease(name: string, version: string): Promise<{ bodies: Map<string, Buffer>; checksums: string }> {
  const declared = await fixtureManifest(name)
  const names = Object.values(declared.assets.platforms).map((pattern) => pattern.replaceAll("{version}", version))
  return releaseAssets(names)
}

/**
 * Builds a mock forge serving a fixture release.
 * @param name the fixture directory
 * @param version the version to publish
 * @returns the running forge
 */
async function fixtureForge(name: string, version = "0.1.7") {
  const declared = await fixtureManifest(name)
  const { bodies, checksums } = await fixtureRelease(name, version)
  return startForge({
    version,
    tag: `v${version}`,
    bodies,
    checksums,
    forge: declared.release.forge === "github" ? "github" : "forgejo",
    owner: declared.release.owner,
    repo: declared.release.repo,
    checksumName: declared.assets.checksums,
    token: RELEASE_TOKEN,
  })
}

test("a rust release renders through the formula template with no go naming", async (t) => {
  const service = await fixtureForge("grexp")
  t.after(() => service.close())

  const tap = await fixtureTap("grexp", service.url)
  const prepared = await prepareRelease({ packageName: "grexp", tag: "v0.1.7", tap, releaseToken: RELEASE_TOKEN, githubApiUrl: service.url })

  assert.equal(prepared.manifest.kind, "formula")
  assert.deepEqual(Object.keys(prepared.platforms).sort(), ["linux_arm64", "linux_intel", "macos_arm64", "macos_intel"])

  // cargo-dist style names carry no version and no goos/goarch spelling
  assert.equal(prepared.platforms.macos_arm64?.name, "grexp-aarch64-apple-darwin.tar.gz")
  assert.equal(prepared.rendered.includes("darwin_arm64"), false)
  assert.match(prepared.rendered, /^class Grexp < Formula$/m)
  assert.match(prepared.rendered, /^  version "0\.1\.7"$/m)
  assert.match(prepared.rendered, /^    bin\.install "grexp"$/m)
  // the manifest names the variable, so the template never spells it twice
  assert.match(prepared.rendered, /ENV\["HOMEBREW_FORGEJO_TOKEN"\]/)
  assert.match(prepared.rendered, /generate_completions_from_executable/)
})

test("a node release goes through the github forge and its asset digest", async (t) => {
  const service = await fixtureForge("quickstart")
  t.after(() => service.close())

  const tap = await fixtureTap("quickstart", service.url)
  const result = await runRelease({ packageName: "quickstart", tag: "v0.1.7", tap, releaseToken: RELEASE_TOKEN, githubApiUrl: service.url })

  assert.equal(result.version, "0.1.7")
  assert.equal(result.changed, true)

  const written = tap.writes[0]
  assert.ok(written)
  assert.equal(written.path, "Formula/quickstart.rb")
  assert.match(written.content, /^class Quickstart < Formula$/m)
  assert.match(written.content, /^    libexec\.install Dir\["\*"\]$/m)
  assert.match(written.content, /^    bin\.install_symlink libexec\/"quickstart"$/m)

  const intel = Buffer.from("contents of quickstart-v0.1.7-linux-x64.tar.gz")
  assert.match(written.content, new RegExp(`sha256 "${digest(intel)}"`))
})

test("a cask renders into Casks with its uninstall and zap blocks", async (t) => {
  const service = await fixtureForge("grexp-app")
  t.after(() => service.close())

  const tap = await fixtureTap("grexp-app", service.url)
  const result = await runRelease({ packageName: "grexp-app", tag: "v0.1.7", tap, releaseToken: RELEASE_TOKEN, githubApiUrl: service.url })

  assert.equal(result.changed, true)
  const written = tap.writes[0]
  assert.ok(written)
  assert.equal(written.path, "Casks/grexp-app.rb")
  assert.match(written.content, /^cask "grexp-app" do$/m)
  assert.match(written.content, /^  version "0\.1\.7"$/m)
  assert.match(written.content, /^  app "Grexp\.app"$/m)
  assert.match(written.content, /^  uninstall quit: "cc\.daven\.grexp",$/m)
  assert.match(written.content, /^            delete: "\/Library\/Application Support\/Grexp"$/m)
  assert.match(written.content, /^  zap trash: \[$/m)
  // a cask carries no bin, and the manifest says so by leaving it out
  assert.equal(written.content.includes("bin"), false)
  assert.match(written.content, /grexp_0\.1\.7_universal\.dmg/)
})

test("a cask that drifts is rewritten and a second run settles", async (t) => {
  const service = await fixtureForge("grexp-app")
  t.after(() => service.close())

  const tap = await fixtureTap("grexp-app", service.url)
  const first = await runRelease({ packageName: "grexp-app", tag: "v0.1.7", tap, releaseToken: RELEASE_TOKEN, githubApiUrl: service.url })
  const second = await runRelease({ packageName: "grexp-app", tag: "v0.1.7", tap, releaseToken: RELEASE_TOKEN, githubApiUrl: service.url })

  assert.equal(first.changed, true)
  assert.equal(second.changed, false)
  assert.equal(tap.writes.length, 1)
  assert.equal(tap.pullRequests.length, 1)
})

test("every fixture manifest names a template the fixture tap holds", async () => {
  for (const name of ["grexp", "quickstart", "grexp-app"]) {
    const declared = await fixtureManifest(name)
    const tap = await fixtureTap(name, "https://forge.invalid")
    const template = await tap.readFile(declared.target.template)
    assert.ok(template, `${name} has no template at ${declared.target.template}`)
    assert.equal(declared.package, name)
  }
})
