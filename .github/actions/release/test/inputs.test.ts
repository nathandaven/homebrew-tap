import assert from "node:assert/strict"
import test from "node:test"

import { readInput, readRepository } from "../src/inputs.ts"

test("readInput keeps a hyphen, because the runner only turns spaces into underscores", () => {
  assert.equal(readInput("tap-token", { "INPUT_TAP-TOKEN": "a-token" }), "a-token")
  assert.equal(readInput("release-token", { "INPUT_RELEASE-TOKEN": "another" }), "another")
  assert.equal(readInput("tap-repository", { "INPUT_TAP-REPOSITORY": "nathan/tap" }), "nathan/tap")
})

test("readInput reads a plain name the obvious way", () => {
  assert.equal(readInput("package", { INPUT_PACKAGE: "go-template" }), "go-template")
  assert.equal(readInput("tag", { INPUT_TAG: "v0.1.7" }), "v0.1.7")
})

test("readInput turns a space in the input name into an underscore", () => {
  assert.equal(readInput("tap repository", { INPUT_TAP_REPOSITORY: "nathan/tap" }), "nathan/tap")
})

test("readInput answers undefined for an empty or missing input", () => {
  assert.equal(readInput("tag", { "INPUT_TAG": "" }), undefined)
  assert.equal(readInput("tag", { "INPUT_TAG": "   " }), undefined)
  assert.equal(readInput("package", {}), undefined)
})

test("readInput trims what the runner exported", () => {
  assert.equal(readInput("package", { INPUT_PACKAGE: "  go-template\n" }), "go-template")
})

test("readRepository accepts owner/name and refuses other paths", () => {
  assert.equal(readRepository("tap-repository", { "INPUT_TAP-REPOSITORY": "nathan/tap" }), "nathan/tap")
  assert.equal(readRepository("tap-repository", {}), undefined)
  assert.throws(() => readRepository("tap-repository", { "INPUT_TAP-REPOSITORY": "../tap" }), /owner\/name/)
  assert.throws(() => readRepository("tap-repository", { "INPUT_TAP-REPOSITORY": "nathan/tap/extra" }), /owner\/name/)
})
