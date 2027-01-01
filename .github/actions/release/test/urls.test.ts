import assert from "node:assert/strict"
import test from "node:test"

import { allowedOrigins, checkAssetUrl, checkBaseUrl, checkRedirectTarget, safeUrl } from "../src/urls.ts"

test("checkBaseUrl takes an https forge and drops a trailing slash", () => {
  assert.equal(checkBaseUrl("https://git.daven.cc/"), "https://git.daven.cc")
  assert.equal(checkBaseUrl("https://api.github.com"), "https://api.github.com")
})

test("checkBaseUrl refuses a plain http host that is not the local machine", () => {
  assert.throws(() => checkBaseUrl("http://git.daven.cc"), /https/)
  // a test server on the loopback address is the one exception
  assert.equal(checkBaseUrl("http://127.0.0.1:8080"), "http://127.0.0.1:8080")
  assert.equal(checkBaseUrl("http://localhost:8080"), "http://localhost:8080")
})

test("checkBaseUrl refuses a url that carries credentials or a path trick", () => {
  assert.throws(() => checkBaseUrl("https://user:secret@git.daven.cc"), /password/)
  assert.throws(() => checkBaseUrl("https://git.daven.cc/?token=abc"), /query/)
  // the url parser resolves a dot segment, written or encoded, before the action sees it,
  // and the origin it resolves inside is the one that was checked, so there is nothing left to escape
  assert.equal(checkBaseUrl("https://git.daven.cc/../elsewhere"), "https://git.daven.cc/elsewhere")
  assert.equal(checkBaseUrl("https://git.daven.cc/%2e%2e/elsewhere"), "https://git.daven.cc/elsewhere")
})

test("checkAssetUrl takes a release asset on an origin the manifest names", () => {
  const origins = allowedOrigins("https://git.daven.cc", "https://api.github.com")
  const url = "https://git.daven.cc/nathan/go-template/releases/download/v0.1.7/go-template_0.1.7_linux_amd64.tar.gz"
  assert.equal(checkAssetUrl(url, origins), url)
})

test("checkAssetUrl refuses an asset on a host the manifest never named", () => {
  const origins = allowedOrigins("https://git.daven.cc", "https://api.github.com")
  assert.throws(() => checkAssetUrl("https://evil.example/asset.tar.gz", origins), /origin/)
})

test("checkAssetUrl refuses a signed or credential bearing asset url", () => {
  const origins = allowedOrigins("https://git.daven.cc", "https://api.github.com")
  assert.throws(() => checkAssetUrl("https://git.daven.cc/a.tar.gz?token=abc", origins), /query/)
  assert.throws(() => checkAssetUrl("https://token:abc@git.daven.cc/a.tar.gz", origins), /password/)
  assert.throws(() => checkAssetUrl("http://git.daven.cc/a.tar.gz", origins), /https/)
})

test("allowedOrigins covers the github asset host a download redirects to", () => {
  const origins = allowedOrigins("https://git.daven.cc", "https://api.github.com")
  assert.ok(origins.includes("https://objects.githubusercontent.com"))
  assert.ok(origins.includes("https://github.com"))
  assert.ok(origins.includes("https://git.daven.cc"))
})

test("checkRedirectTarget allows a signed query, which is how storage answers", () => {
  const signed = "https://objects.githubusercontent.com/x.tar.gz?X-Amz-Signature=abc"
  assert.equal(checkRedirectTarget(signed), signed)
})

test("checkRedirectTarget still refuses a downgrade and a credential", () => {
  assert.throws(() => checkRedirectTarget("http://objects.githubusercontent.com/x"), /https/)
  assert.throws(() => checkRedirectTarget("https://user:pass@objects.githubusercontent.com/x"), /password/)
})

test("safeUrl cuts the credentials out of a url meant for a log", () => {
  assert.equal(safeUrl("https://user:secret@git.daven.cc/a.tar.gz?token=abc#x"), "https://git.daven.cc/a.tar.gz")
  assert.equal(safeUrl("not a url"), "<unparseable url>")
})
