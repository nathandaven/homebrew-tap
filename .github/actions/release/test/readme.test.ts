import assert from "node:assert/strict"
import test from "node:test"

import { MemoryTap } from "./helpers.ts"
import { PACKAGES_END, PACKAGES_START, installCommand, packageTable, replacePackages, tapNameFromRepository } from "../src/readme.ts"
import { loadAllManifests } from "../src/release.ts"
import type { PackageManifest } from "../src/release.ts"

/**
 * Builds a manifest with the fields the package list reads, and plausible values for the rest.
 * @param packageName the package name
 * @param overrides the fields this test cares about
 * @returns the manifest
 */
function manifest(packageName: string, overrides: Partial<PackageManifest> = {}): PackageManifest {
  return {
    package: packageName,
    kind: "formula",
    description: `The ${packageName} tool`,
    homepage: `https://example.test/${packageName}`,
    license: "MIT",
    bin: packageName,
    target: {
      path: `Formula/${packageName}.rb`,
      template: `packages/${packageName}.rb.template`,
      class: packageName[0]?.toUpperCase() + packageName.slice(1),
    },
    release: {
      forge: "github",
      host: "",
      owner: "nathandaven",
      repo: packageName,
    },
    assets: { checksums: "checksums.txt", platforms: {} },
    ...overrides,
  }
}

test("a repository path becomes the name a brew command uses", () => {
  assert.equal(tapNameFromRepository("nathandaven/homebrew-tap"), "nathandaven/tap")
  // a repository that never carried the prefix keeps its name as it is
  assert.equal(tapNameFromRepository("nathandaven/tools"), "nathandaven/tools")
  assert.throws(() => tapNameFromRepository("homebrew-tap"), /is not an owner and a repository/)
})

test("an install command names the tap and the package", () => {
  assert.equal(installCommand("nathandaven/tap", manifest("clout")), "brew install nathandaven/tap/clout")
  assert.equal(
    installCommand("nathandaven/tap", manifest("grexp-app", { kind: "cask" })),
    "brew install --cask nathandaven/tap/grexp-app",
  )
})

test("the package list holds one sorted row per package", () => {
  const table = packageTable([manifest("slice"), manifest("clout", { kind: "cask" })], "nathandaven/tap")

  assert.deepEqual(table.split("\n"), [
    "| package | what it does | install |",
    "| --- | --- | --- |",
    "| [clout](https://example.test/clout) | The clout tool | `brew install --cask nathandaven/tap/clout` |",
    "| [slice](https://example.test/slice) | The slice tool | `brew install nathandaven/tap/slice` |",
  ])
})

test("a description carries no pipe out of its cell", () => {
  const table = packageTable([manifest("clout", { description: "Reads a|b" })], "nathandaven/tap")
  assert.match(table, /Reads a\\\|b/)
})

test("a package with no homepage still gets a row", () => {
  const table = packageTable([manifest("clout", { homepage: "" })], "nathandaven/tap")
  assert.match(table, /^\| clout \| The clout tool \|/m)
})

test("the package list lands between its markers, and nothing else moves", () => {
  const readme = `# tap\n\nbefore\n\n${PACKAGES_START}\nstale\n${PACKAGES_END}\n\nafter\n`
  const table = packageTable([manifest("clout")], "nathandaven/tap")
  const updated = replacePackages(readme, table)

  assert.equal(updated, `# tap\n\nbefore\n\n${PACKAGES_START}\n${table}\n${PACKAGES_END}\n\nafter\n`)
})

test("a readme with no markers is refused rather than rewritten", () => {
  assert.throws(() => replacePackages("# tap\n", "| a |"), /needs <!-- packages:start --> and <!-- packages:end -->/)
  assert.throws(
    () => replacePackages(`${PACKAGES_END}\n${PACKAGES_START}\n`, "| a |"),
    /ends the package list before it starts it/,
  )
})

test("every manifest in the tap is read, in name order", async () => {
  const tap = new MemoryTap({
    files: {
      "packages/slice.json": JSON.stringify(manifest("slice")),
      "packages/clout.json": JSON.stringify(manifest("clout")),
      "packages/clout.rb.template": "class Clout < Formula\nend\n",
    },
  })

  const manifests = await loadAllManifests(tap)
  assert.deepEqual(manifests.map((entry) => entry.package).sort(), ["clout", "slice"])
})
