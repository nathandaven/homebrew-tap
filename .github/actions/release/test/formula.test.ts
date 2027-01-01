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

test("every livecheck reads tags over git with a version regex", async () => {
  for (const { name, source } of await formulas()) {
    const block = source.match(/^  livecheck do\n([\s\S]*?)^  end$/m)
    assert.ok(block, `${name} has no livecheck block`)

    const body = block[1] ?? ""
    assert.match(body, /^    url "ssh:\/\/git@/m, `${name} livecheck does not read a git remote over ssh`)
    assert.match(body, /^    strategy :git$/m, `${name} livecheck does not use the git strategy`)
    assert.match(body, /regex\(\/\^v\(\\d\+\\\.\\d\+\\\.\\d\+\)\$\/i\)/, `${name} livecheck has no v-prefixed version regex`)
  }
})

test("the go-template formula keeps its private download headers and livecheck", async () => {
  const source = await readFile(`${TAP}Formula/go-template.rb`, "utf8")

  assert.match(source, /^  livecheck do$/m)
  assert.match(source, /^    url "ssh:\/\/git@ssh\.git\.daven\.cc\/nathan\/go-template\.git"/m)
  assert.match(source, /^    strategy :git$/m)
  assert.match(source, /^    regex\(\/\^v\(\\d\+\\\.\\d\+\\\.\\d\+\)\$\/i\)$/m)

  // the release is private, so every platform url still asks for a token
  const urls = source.match(/^ {6}url "/gm) ?? []
  const withHeaders = source.match(/^      url ".+", headers: headers$/gm) ?? []
  assert.equal(urls.length, 4)
  assert.equal(withHeaders.length, 4)

  assert.match(source, /HOMEBREW_FORGEJO_TOKEN/)
  assert.match(source, /^  version "0\.1\.7"$/m)
  assert.equal(source.includes("{{"), false)
})
