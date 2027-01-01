import assert from "node:assert/strict"
import test from "node:test"

import { compareVersions, formulaVersion, isVersion, parseTag } from "../src/version.ts"

test("parseTag reads the version out of a tag and ignores a leading v", () => {
  assert.equal(parseTag("v0.1.7"), "0.1.7")
  assert.equal(parseTag("0.1.7"), "0.1.7")
  assert.equal(parseTag("v1.2.3-rc.1"), "1.2.3-rc.1")
  assert.equal(parseTag("v1.2.3+build.5"), "1.2.3+build.5")
})

test("parseTag answers null for a ref that is not a version", () => {
  assert.equal(parseTag("main"), null)
  assert.equal(parseTag("v1.2"), null)
  assert.equal(parseTag("release-v1.2.3"), null)
  assert.equal(parseTag(""), null)
  assert.equal(parseTag(undefined), null)
})

test("compareVersions orders releases and their prereleases", () => {
  assert.equal(compareVersions("0.1.7", "0.1.7"), 0)
  assert.equal(compareVersions("0.1.7", "0.1.6"), 1)
  assert.equal(compareVersions("0.1.6", "0.1.7"), -1)
  assert.equal(compareVersions("0.10.0", "0.9.9"), 1)
  assert.equal(compareVersions("1.0.0", "1.0.0-rc.1"), 1)
  assert.equal(compareVersions("1.0.0-rc.1", "1.0.0"), -1)
  assert.equal(compareVersions("1.0.0-rc.2", "1.0.0-rc.10"), -1)
  assert.equal(compareVersions("1.0.0+build.9", "1.0.0+build.1"), 0)
  // the third number is a number, not a letter, so ten comes after nine
  assert.equal(compareVersions("0.1.10", "0.1.9"), 1)
  assert.equal(compareVersions("0.1.9", "0.1.10"), -1)
  assert.equal(compareVersions("0.1.10-rc.1", "0.1.9"), 1)
  assert.equal(compareVersions("0.2.0", "0.1.99"), 1)
})

test("formulaVersion reads the version stanza and answers null without one", () => {
  const source = 'class Widget < Formula\n  desc "x"\n  version "0.1.7"\nend\n'
  assert.equal(formulaVersion(source), "0.1.7")
  assert.equal(formulaVersion("class Widget < Formula\nend\n"), null)
  assert.equal(formulaVersion(null), null)
})

test("a file that pins its version through the url reads as no version stanza", () => {
  const source = '  url "https://example.test/widget-0.1.7.tar.gz"\n  sha256 "abc"\n'
  assert.equal(formulaVersion(source), null)
})

test("isVersion takes a plain semver version and refuses anything else", () => {
  for (const version of ["0.1.7", "10.20.30", "1.0.0-rc.1", "1.0.0+build.5", "1.0.0-rc.1+build.5"]) {
    assert.equal(isVersion(version), true, version)
  }
  for (const version of ["", "latest", "v0.1.7", "0.1", "0.1.7.8", "1.0.0 ", ":latest", "0.1.7\n"]) {
    assert.equal(isVersion(version), false, version)
  }
})
