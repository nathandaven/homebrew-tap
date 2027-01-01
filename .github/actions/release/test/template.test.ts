import assert from "node:assert/strict"
import test from "node:test"

import { parseChecksums, sha256 } from "../src/download.ts"
import { render } from "../src/template.ts"

test("render fills a flat path and a nested path", () => {
  const rendered = render('version "{{version}}"\nurl "{{url.macos_arm64}}"\n', {
    version: "0.1.7",
    url: { macos_arm64: "https://example.test/a.tar.gz" },
  })
  assert.equal(rendered, 'version "0.1.7"\nurl "https://example.test/a.tar.gz"\n')
})

test("render accepts spaces inside the braces", () => {
  assert.equal(render("{{ version }}", { version: "1.0.0" }), "1.0.0")
})

test("render leaves text with no placeholder alone", () => {
  assert.equal(render("class Widget < Formula\nend\n", {}), "class Widget < Formula\nend\n")
})

test("render stops when a path has no value, so no blank reaches a formula", () => {
  assert.throws(() => render('version "{{version}}"', {}), /the template wants version/)
  assert.throws(() => render("{{url.macos_arm64}}", { url: {} }), /the template wants url\.macos_arm64/)
  assert.throws(() => render("{{url.a}}", { url: null }), /the template wants url\.a/)
})

test("render keeps ruby interpolation out of its own way", () => {
  const rendered = render('assert_match "widget #{version}"', {})
  assert.equal(rendered, 'assert_match "widget #{version}"')
})

test("parseChecksums reads both sha256sum spacings and skips other lines", () => {
  const text = [
    `${"a".repeat(64)}  widget.tar.gz`,
    `${"b".repeat(64)} *widget.zip`,
    "",
    "not a checksum line",
    `${"c".repeat(64)}   spaced.tar.gz`,
  ].join("\n")

  const digests = parseChecksums(text)
  assert.equal(digests.get("widget.tar.gz"), "a".repeat(64))
  assert.equal(digests.get("widget.zip"), "b".repeat(64))
  assert.equal(digests.get("spaced.tar.gz"), "c".repeat(64))
  assert.equal(digests.size, 3)
})

test("sha256 answers the lowercase hex a checksums file holds", () => {
  assert.equal(sha256(Buffer.from("abc")), "ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad")
})
