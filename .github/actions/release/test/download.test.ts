import assert from "node:assert/strict"
import test from "node:test"

import { MAX_CHECKSUM_BYTES, fetchDigest, fetchText, parseChecksums, sha256 } from "../src/download.ts"
import { digest, startMockService } from "./helpers.ts"

test("fetchDigest streams a large body and answers its digest", async (t) => {
  // a dmg runs far past what a checksums file needs, and it still has to hash in one pass
  const body = Buffer.alloc(4 * 1024 * 1024, 7)
  const service = await startMockService(() => ({ body, contentType: "application/octet-stream" }))
  t.after(() => service.close())

  const result = await fetchDigest(`${service.url}/app.dmg`)
  assert.equal(result.sha256, digest(body))
  assert.equal(result.bytes, body.length)
})

test("fetchDigest refuses a body past the cap, on the declared size", async (t) => {
  const service = await startMockService(() => ({
    body: Buffer.alloc(64, 1),
    contentType: "application/octet-stream",
    headers: { "content-length": String(1024 * 1024) },
  }))
  t.after(() => service.close())

  await assert.rejects(fetchDigest(`${service.url}/big.dmg`, { maxBytes: 1024 }), /declares .* past the 1024 byte cap/)
})

test("fetchDigest refuses a body that runs past the cap without declaring it", async (t) => {
  const service = await startMockService(() => ({
    body: Buffer.alloc(4096, 1),
    contentType: "application/octet-stream",
  }))
  t.after(() => service.close())

  await assert.rejects(fetchDigest(`${service.url}/sneaky.dmg`, { maxBytes: 1024 }), /ran past the 1024 byte cap/)
})

test("fetchDigest reports a server that refuses the download", async (t) => {
  const service = await startMockService(() => ({ status: 403, body: "no" }))
  t.after(() => service.close())

  await assert.rejects(fetchDigest(`${service.url}/private.tar.gz`), /answered 403/)
})

test("fetchText keeps a checksums file small and refuses something that is not one", async (t) => {
  const service = await startMockService(() => ({
    body: Buffer.alloc(MAX_CHECKSUM_BYTES + 1, 0x61),
    contentType: "text/plain",
  }))
  t.after(() => service.close())

  await assert.rejects(fetchText(`${service.url}/checksums.txt`), /is not a checksums file/)
})

test("sha256 answers the lowercase hex a checksums file holds", () => {
  assert.equal(sha256(Buffer.from("abc")), "ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad")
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
