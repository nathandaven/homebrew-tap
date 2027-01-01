import assert from "node:assert/strict"
import test from "node:test"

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
