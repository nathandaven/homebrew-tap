import assert from "node:assert/strict"
import test from "node:test"
import { readFile, readdir } from "node:fs/promises"
import { fileURLToPath } from "node:url"

/** The tap this action belongs to, four levels up from the test folder */
const TAP = fileURLToPath(new URL("../../../../", import.meta.url))

/**
 * Reads every formula the tap holds.
 * @returns the file name and its text, one entry per formula
 */
async function formulas(): Promise<{ name: string; source: string }[]> {
  const names = await readdir(`${TAP}Formula`)
  const kept = names.filter((name) => name.endsWith(".rb"))
  return Promise.all(
    kept.map(async (name) => ({ name, source: await readFile(`${TAP}Formula/${name}`, "utf8") })),
  )
}

test("every formula carries a livecheck", async () => {
  const held = await formulas()
  assert.ok(held.length > 0, "the tap holds no formula to check")

  for (const { name, source } of held) {
    assert.match(source, /^  livecheck do$/m, `${name} has no livecheck block`)
  }
})

test("every livecheck reads the git remote with a version regex", async () => {
  for (const { name, source } of await formulas()) {
    const block = source.match(/^  livecheck do\n([\s\S]*?)^  end$/m)
    assert.ok(block, `${name} has no livecheck block`)

    const body = block[1] ?? ""
    // a symbol, not a string, because every string url a formula holds is a release asset
    assert.match(body, /^    url :head$/m, `${name} livecheck does not read the head url`)
    assert.match(body, /^    strategy :git$/m, `${name} livecheck does not use the git strategy`)
    assert.match(body, /regex\(\/\^v\(\\d\+\\\.\\d\+\\\.\\d\+\)\$\/i\)/, `${name} livecheck has no v-prefixed version regex`)

    // the head url the livecheck points at is the git remote, and it sits above the livecheck
    assert.match(source, /^  head "ssh:\/\/git@/m, `${name} has no ssh head url for the livecheck`)
    assert.ok(source.indexOf('  head "') < source.indexOf("  livecheck do"), `${name} puts the livecheck above its head url`)
  }
})

test("the go-template formula keeps its private download headers and livecheck", async () => {
  const source = await readFile(`${TAP}Formula/go-template.rb`, "utf8")

  assert.match(source, /^  head "ssh:\/\/git@ssh\.git\.daven\.cc\/nathan\/go-template\.git"$/m)
  assert.match(source, /^  livecheck do$/m)
  assert.match(source, /^    url :head$/m)
  assert.match(source, /^    strategy :git$/m)
  assert.match(source, /^    regex\(\/\^v\(\\d\+\\\.\\d\+\\\.\\d\+\)\$\/i\)$/m)

  // the release is private, so every platform url still asks for a token
  const urls = source.match(/^ {6}url "/gm) ?? []
  const withHeaders = source.match(/^      url ".+", headers: headers$/gm) ?? []
  assert.equal(urls.length, 4)
  assert.equal(withHeaders.length, 4)

  assert.match(source, /HOMEBREW_FORGEJO_TOKEN/)

  const version = source.match(/^  version "([^"]+)"$/m)?.[1]
  assert.ok(version, "go-template has no version")
  for (const match of source.matchAll(/^      url "([^"]+)"/gm)) {
    const url = match[1] ?? ""
    assert.ok(url.includes(`/v${version}/`), `${url} does not use version ${version}`)
    assert.ok(url.includes(`go-template_${version}_`), `${url} does not use version ${version}`)
  }

  assert.equal(source.includes("{{"), false)
})
