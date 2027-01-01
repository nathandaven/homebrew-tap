import assert from "node:assert/strict"
import test from "node:test"

import {
  checkPackageName,
  checkRelativePath,
  checkRepository,
  checkTargetPath,
  checkTemplatePath,
} from "../src/paths.ts"

/** Names that would let a caller write outside the folder it names */
const ESCAPES = ["../Formula/x.rb", "../../etc/passwd", "Formula/../Casks/x.rb", "./Formula/x.rb", "Formula//x.rb"]

test("checkPackageName takes a plain name", () => {
  assert.equal(checkPackageName("go-template"), "go-template")
  assert.equal(checkPackageName("grexp_app.v2"), "grexp_app.v2")
})

test("checkPackageName refuses a name that could reach another file", () => {
  for (const name of ["../secrets", "a/b", "", ".", "..", "a b", "a\\b", "a?b", "a#b", "A", "-lead"]) {
    assert.throws(() => checkPackageName(name), name)
  }
})

test("checkRepository takes owner/name and refuses anything else", () => {
  assert.equal(checkRepository("nathandaven/homebrew-tap"), "nathandaven/homebrew-tap")
  for (const repository of ["nathandaven", "nathandaven/", "/tap", "a/b/c", "../x", "a/..", "a b/c"]) {
    assert.throws(() => checkRepository(repository), repository)
  }
})

test("checkTargetPath puts a formula in Formula and a cask in Casks", () => {
  assert.equal(checkTargetPath("Formula/go-template.rb", "formula"), "Formula/go-template.rb")
  assert.equal(checkTargetPath("Casks/grexp-app.rb", "cask"), "Casks/grexp-app.rb")

  assert.throws(() => checkTargetPath("Casks/go-template.rb", "formula"), /Formula/)
  assert.throws(() => checkTargetPath("Formula/grexp-app.rb", "cask"), /Casks/)
})

test("checkTargetPath refuses a path that steps out of the tap", () => {
  for (const path of ESCAPES) {
    assert.throws(() => checkTargetPath(path, "formula"), path)
  }
  for (const path of ["/tmp/x.rb", "~/x.rb", "Formula\\x.rb", "Formula/x.rb?raw=1", "Formula/x.rb#f", "Formula/%2e%2e/x.rb"]) {
    assert.throws(() => checkTargetPath(path, "formula"), path)
  }
})

test("checkTargetPath keeps the file a tap file, and only one folder deep", () => {
  for (const path of ["Formula/x.sh", "Formula/nested/x.rb", "Formula", "Formula/", "Other/x.rb"]) {
    assert.throws(() => checkTargetPath(path, "formula"), path)
  }
})

test("checkTemplatePath keeps a template inside packages", () => {
  assert.equal(checkTemplatePath("packages/go-template.rb.template"), "packages/go-template.rb.template")
  for (const path of ["../x.template", "packages/../x.template", "Formula/x.template", "/packages/x.template"]) {
    assert.throws(() => checkTemplatePath(path), path)
  }
  assert.throws(() => checkTemplatePath("packages/go-template.rb"), /\.template/)
})

test("checkRelativePath refuses a dot segment anywhere in the path", () => {
  assert.throws(() => checkRelativePath("Formula/../../etc/passwd/x.rb", { folder: "Formula", suffix: ".rb" }))
  assert.throws(() => checkRelativePath("Formula/./x.rb", { folder: "Formula", suffix: ".rb" }))
})
