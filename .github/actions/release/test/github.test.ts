import assert from "node:assert/strict"
import test from "node:test"

import { GitHubTap } from "../src/github.ts"
import { redact } from "../src/log.ts"
import { TAP_TOKEN, startMockService } from "./helpers.ts"
import type { MockHandler, MockService } from "./helpers.ts"

/** A route table the github api tests answer from */
type Routes = Record<string, MockHandler>

/**
 * Starts a mock github api that answers from a route table.
 * @param routes the routes, keyed by method and path
 * @returns the running api and a tap on it
 */
async function startApi(routes: Routes): Promise<{ service: MockService; tap: GitHubTap }> {
  const service = await startMockService((request) => {
    if (request.headers.authorization !== `Bearer ${TAP_TOKEN}`) {
      return { status: 401, body: JSON.stringify({ message: "Bad credentials" }) }
    }
    const handler = routes[`${request.method} ${request.path}`]
    return handler ? handler(request) : null
  })

  return {
    service,
    tap: new GitHubTap({ repository: "nathandaven/homebrew-tap", token: TAP_TOKEN, apiUrl: service.url }),
  }
}

test("readFile decodes the base64 the api answers with", async (t) => {
  const api = await startApi({
    "GET /repos/nathandaven/homebrew-tap/contents/packages/widget.json": () => ({
      body: JSON.stringify({
        type: "file",
        encoding: "base64",
        sha: "abc123",
        content: Buffer.from('{"package":"widget"}', "utf8").toString("base64"),
      }),
    }),
  })
  t.after(() => api.service.close())

  const file = await api.tap.readFile("packages/widget.json")
  assert.equal(file?.content, '{"package":"widget"}')
  assert.equal(file?.sha, "abc123")
})

test("readFile answers null for a path the repository does not hold", async (t) => {
  const api = await startApi({})
  t.after(() => api.service.close())
  assert.equal(await api.tap.readFile("packages/missing.json"), null)
})

test("readFile sends the branch it was asked for", async (t) => {
  const api = await startApi({
    "GET /repos/nathandaven/homebrew-tap/contents/Formula/widget.rb?ref=release%2Fwidget-0.1.7": () => ({
      body: JSON.stringify({ type: "file", encoding: "base64", sha: "abc", content: Buffer.from("class Widget\n").toString("base64") }),
    }),
  })
  t.after(() => api.service.close())

  const file = await api.tap.readFile("Formula/widget.rb", "release/widget-0.1.7")
  assert.equal(file?.content, "class Widget\n")
})

test("writeFile puts base64 content and the blob sha it found", async (t) => {
  const writes: { branch: string; message: string; sha?: string; content: string }[] = []
  const api = await startApi({
    "GET /repos/nathandaven/homebrew-tap/contents/Formula/widget.rb?ref=release%2Fwidget-0.1.7": () => ({
      body: JSON.stringify({ type: "file", encoding: "base64", sha: "oldsha", content: Buffer.from("old\n").toString("base64") }),
    }),
    "PUT /repos/nathandaven/homebrew-tap/contents/Formula/widget.rb": (request) => {
      writes.push(JSON.parse(request.body) as { branch: string; message: string; sha?: string; content: string })
      return { body: JSON.stringify({ content: { sha: "newsha" } }) }
    },
  })
  t.after(() => api.service.close())

  await api.tap.writeFile("Formula/widget.rb", "class Widget\n", { branch: "release/widget-0.1.7", message: "Update widget to 0.1.7" })

  assert.equal(writes.length, 1)
  const write = writes[0]
  assert.ok(write)
  assert.equal(write.branch, "release/widget-0.1.7")
  assert.equal(write.message, "Update widget to 0.1.7")
  assert.equal(write.sha, "oldsha")
  assert.equal(Buffer.from(write.content, "base64").toString("utf8"), "class Widget\n")
})

test("writeFile leaves the sha out on a path that is not there yet", async (t) => {
  const writes: Record<string, unknown>[] = []
  const api = await startApi({
    "PUT /repos/nathandaven/homebrew-tap/contents/Formula/widget.rb": (request) => {
      writes.push(JSON.parse(request.body) as Record<string, unknown>)
      return { body: JSON.stringify({ content: { sha: "newsha" } }) }
    },
  })
  t.after(() => api.service.close())

  await api.tap.writeFile("Formula/widget.rb", "class Widget\n", { branch: "release/widget-0.1.7", message: "Add widget" })
  assert.equal("sha" in (writes[0] ?? {}), false)
})

test("ensureBranch keeps the slashes a branch name carries", async (t) => {
  const paths: string[] = []
  const api = await startApi({
    "GET /repos/nathandaven/homebrew-tap": () => ({ body: JSON.stringify({ default_branch: "main" }) }),
    "GET /repos/nathandaven/homebrew-tap/git/ref/heads/main": () => ({ body: JSON.stringify({ object: { sha: "basesha" } }) }),
    "GET /repos/nathandaven/homebrew-tap/git/ref/heads/release/widget-0.1.7": (request) => {
      paths.push(request.path)
      return { body: JSON.stringify({ object: { sha: "oldsha" } }) }
    },
    "PATCH /repos/nathandaven/homebrew-tap/git/refs/heads/release/widget-0.1.7": () => ({
      body: JSON.stringify({ object: { sha: "basesha" } }),
    }),
  })
  t.after(() => api.service.close())

  await api.tap.ensureBranch("release/widget-0.1.7")
  assert.deepEqual(paths, ["/repos/nathandaven/homebrew-tap/git/ref/heads/release/widget-0.1.7"])
})

test("ensureBranch resets an existing branch to the default branch head", async (t) => {
  const patches: Record<string, unknown>[] = []
  const api = await startApi({
    "GET /repos/nathandaven/homebrew-tap": () => ({ body: JSON.stringify({ default_branch: "main" }) }),
    "GET /repos/nathandaven/homebrew-tap/git/ref/heads/main": () => ({ body: JSON.stringify({ object: { sha: "basesha" } }) }),
    "GET /repos/nathandaven/homebrew-tap/git/ref/heads/release/widget-0.1.7": () => ({
      body: JSON.stringify({ object: { sha: "leftover" } }),
    }),
    "PATCH /repos/nathandaven/homebrew-tap/git/refs/heads/release/widget-0.1.7": (request) => {
      patches.push(JSON.parse(request.body) as Record<string, unknown>)
      return { body: JSON.stringify({ object: { sha: "basesha" } }) }
    },
  })
  t.after(() => api.service.close())

  await api.tap.ensureBranch("release/widget-0.1.7")

  // the commit that follows must not sit on top of whatever the branch was holding
  assert.deepEqual(patches, [{ sha: "basesha", force: true }])
  assert.equal(api.service.requests.some((request) => request.method === "POST"), false)
})

test("ensureBranch cuts a new branch off the default branch", async (t) => {
  const posts: Record<string, unknown>[] = []
  const api = await startApi({
    "GET /repos/nathandaven/homebrew-tap": () => ({ body: JSON.stringify({ default_branch: "trunk" }) }),
    "GET /repos/nathandaven/homebrew-tap/git/ref/heads/trunk": () => ({ body: JSON.stringify({ object: { sha: "headsha" } }) }),
    "GET /repos/nathandaven/homebrew-tap/git/ref/heads/release/widget-0.1.7": () => ({ status: 404, body: "no" }),
    "POST /repos/nathandaven/homebrew-tap/git/refs": (request) => {
      posts.push(JSON.parse(request.body) as Record<string, unknown>)
      return { body: JSON.stringify({ ref: "refs/heads/new" }) }
    },
  })
  t.after(() => api.service.close())

  await api.tap.ensureBranch("release/widget-0.1.7")
  assert.deepEqual(posts, [{ ref: "refs/heads/release/widget-0.1.7", sha: "headsha" }])
})

test("findPullRequest asks for the owner prefixed head and answers the first match", async (t) => {
  const api = await startApi({
    "GET /repos/nathandaven/homebrew-tap/pulls?state=open&head=nathandaven%3Arelease%2Fwidget-0.1.7": () => ({
      body: JSON.stringify([{ html_url: "https://github.com/nathandaven/homebrew-tap/pull/4" }]),
    }),
  })
  t.after(() => api.service.close())

  const found = await api.tap.findPullRequest("release/widget-0.1.7")
  assert.equal(found?.url, "https://github.com/nathandaven/homebrew-tap/pull/4")
})

test("findPullRequest answers null when no pull request is open", async (t) => {
  const api = await startApi({
    "GET /repos/nathandaven/homebrew-tap/pulls?state=open&head=nathandaven%3Arelease%2Fwidget-0.1.7": () => ({ body: "[]" }),
  })
  t.after(() => api.service.close())
  assert.equal(await api.tap.findPullRequest("release/widget-0.1.7"), null)
})

test("openPullRequest posts the pull request and answers its url", async (t) => {
  const posts: Record<string, unknown>[] = []
  const api = await startApi({
    "POST /repos/nathandaven/homebrew-tap/pulls": (request) => {
      posts.push(JSON.parse(request.body) as Record<string, unknown>)
      return { body: JSON.stringify({ html_url: "https://github.com/nathandaven/homebrew-tap/pull/5" }) }
    },
  })
  t.after(() => api.service.close())

  const opened = await api.tap.openPullRequest({
    title: "Update widget to 0.1.7",
    body: "bumps the formula",
    head: "release/widget-0.1.7",
    base: "main",
  })

  assert.equal(opened.url, "https://github.com/nathandaven/homebrew-tap/pull/5")
  assert.deepEqual(posts, [
    { title: "Update widget to 0.1.7", body: "bumps the formula", head: "release/widget-0.1.7", base: "main" },
  ])
})

test("the api refuses a call the token cannot make", async (t) => {
  const api = await startApi({})
  t.after(() => api.service.close())

  const stranger = new GitHubTap({ repository: "nathandaven/homebrew-tap", token: "not-the-token", apiUrl: api.service.url })
  await assert.rejects(stranger.defaultBranch(), /answered 401/)
})

test("redact blanks a secret and leaves short values alone", () => {
  const line = "posting with tap-token-value and a very short one"
  assert.equal(redact(line, ["tap-token-value"]), "posting with *** and a very short one")
  assert.equal(redact(line, ["abc"]), line)
  assert.equal(redact(line, [undefined, ""]), line)
})

test("ensureBranch confirms a branch another run created instead of failing on the 422", async (t) => {
  const patches: { path: string; body: Record<string, unknown> }[] = []
  let reads = 0
  const api = await startApi({
    "GET /repos/nathandaven/homebrew-tap": () => ({ body: JSON.stringify({ default_branch: "main" }) }),
    "GET /repos/nathandaven/homebrew-tap/git/ref/heads/main": () => ({ body: JSON.stringify({ object: { sha: "basesha" } }) }),
    "GET /repos/nathandaven/homebrew-tap/git/ref/heads/release/widget-0.1.7": () => {
      reads += 1
      // missing on the first look, there on the second, because the other run got in between
      return reads === 1 ? { status: 404, body: "no" } : { body: JSON.stringify({ object: { sha: "othersha" } }) }
    },
    "POST /repos/nathandaven/homebrew-tap/git/refs": () => ({
      status: 422,
      body: JSON.stringify({ message: "Reference already exists" }),
    }),
    "PATCH /repos/nathandaven/homebrew-tap/git/refs/heads/release/widget-0.1.7": (request) => {
      patches.push({ path: request.path, body: JSON.parse(request.body) as Record<string, unknown> })
      return { body: JSON.stringify({ object: { sha: "basesha" } }) }
    },
  })
  t.after(() => api.service.close())

  await api.tap.ensureBranch("release/widget-0.1.7")

  // the api spells the update in the plural, and the branch still ends up at the base head
  assert.deepEqual(patches, [
    { path: "/repos/nathandaven/homebrew-tap/git/refs/heads/release/widget-0.1.7", body: { sha: "basesha", force: true } },
  ])
})

test("writeFile stops when another run already wrote the same content", async (t) => {
  const content = "class Widget\n"
  const puts: Record<string, unknown>[] = []
  let reads = 0
  const api = await startApi({
    "GET /repos/nathandaven/homebrew-tap/contents/Formula/widget.rb?ref=release%2Fwidget-0.1.7": () => {
      reads += 1
      // the first read finds nothing, the second finds what the other run committed
      return reads === 1
        ? { status: 404, body: "no" }
        : {
            body: JSON.stringify({
              type: "file",
              encoding: "base64",
              sha: "newsha",
              content: Buffer.from(content, "utf8").toString("base64"),
            }),
          }
    },
    "PUT /repos/nathandaven/homebrew-tap/contents/Formula/widget.rb": (request) => {
      puts.push(JSON.parse(request.body) as Record<string, unknown>)
      return { status: 409, body: JSON.stringify({ message: "Formula/widget.rb does not match 1234" }) }
    },
  })
  t.after(() => api.service.close())

  await api.tap.writeFile("Formula/widget.rb", content, { branch: "release/widget-0.1.7", message: "Update widget" })

  // one attempt lost the race, and the write settled because the content was already there
  assert.equal(puts.length, 1)
  assert.equal("sha" in (puts[0] ?? {}), false)
})

test("writeFile retries once with the sha the other run committed", async (t) => {
  const puts: Record<string, unknown>[] = []
  let attempts = 0
  const api = await startApi({
    "GET /repos/nathandaven/homebrew-tap/contents/Formula/widget.rb?ref=release%2Fwidget-0.1.7": () => ({
      body: JSON.stringify({ type: "file", encoding: "base64", sha: "oldsha", content: Buffer.from("class Old\n").toString("base64") }),
    }),
    "PUT /repos/nathandaven/homebrew-tap/contents/Formula/widget.rb": (request) => {
      puts.push(JSON.parse(request.body) as Record<string, unknown>)
      attempts += 1
      return attempts === 1
        ? { status: 409, body: JSON.stringify({ message: "is at 4321 but expected 1234" }) }
        : { body: JSON.stringify({ content: { sha: "newsha" } }) }
    },
  })
  t.after(() => api.service.close())

  await api.tap.writeFile("Formula/widget.rb", "class Widget\n", {
    branch: "release/widget-0.1.7",
    message: "Update widget",
  })

  assert.equal(puts.length, 2)
  assert.equal(puts[1]?.sha, "oldsha")
})

test("openPullRequest answers the pull request another run opened on the same branch", async (t) => {
  const api = await startApi({
    "POST /repos/nathandaven/homebrew-tap/pulls": () => ({
      status: 422,
      body: JSON.stringify({ message: "A pull request already exists for nathandaven:release/widget-0.1.7" }),
    }),
    "GET /repos/nathandaven/homebrew-tap/pulls?state=open&head=nathandaven%3Arelease%2Fwidget-0.1.7": () => ({
      body: JSON.stringify([{ html_url: "https://github.com/nathandaven/homebrew-tap/pull/6" }]),
    }),
  })
  t.after(() => api.service.close())

  const opened = await api.tap.openPullRequest({
    title: "Update widget to 0.1.7",
    body: "bumps the formula",
    head: "release/widget-0.1.7",
    base: "main",
  })
  assert.equal(opened.url, "https://github.com/nathandaven/homebrew-tap/pull/6")
})

test("findPullRequest carries the number the api answers with", async (t) => {
  const api = await startApi({
    "GET /repos/nathandaven/homebrew-tap/pulls?state=open&head=nathandaven%3Arelease%2Fwidget-0.1.7": () => ({
      body: JSON.stringify([{ html_url: "https://github.com/nathandaven/homebrew-tap/pull/4", number: 4 }]),
    }),
  })
  t.after(() => api.service.close())

  const found = await api.tap.findPullRequest("release/widget-0.1.7")
  assert.equal(found?.number, 4)
})

test("requiredChecks reads the contexts branch protection names", async (t) => {
  const api = await startApi({
    "GET /repos/nathandaven/homebrew-tap": () => ({ body: JSON.stringify({ default_branch: "main", allow_auto_merge: true }) }),
    "GET /repos/nathandaven/homebrew-tap/branches/main/protection": () => ({
      body: JSON.stringify({
        required_status_checks: {
          strict: true,
          contexts: ["action", "formula"],
          checks: [{ context: "action" }, { context: "formula" }],
        },
      }),
    }),
  })
  t.after(() => api.service.close())

  assert.deepEqual(await api.tap.requiredChecks("main"), ["action", "formula"])
})

test("requiredChecks refuses a branch nobody protects", async (t) => {
  const api = await startApi({
    "GET /repos/nathandaven/homebrew-tap": () => ({ body: JSON.stringify({ default_branch: "main", allow_auto_merge: true }) }),
  })
  t.after(() => api.service.close())

  await assert.rejects(api.tap.requiredChecks("main"), /protects no main branch/)
})

test("requiredChecks refuses a repository that does not allow auto-merge", async (t) => {
  const api = await startApi({
    "GET /repos/nathandaven/homebrew-tap": () => ({ body: JSON.stringify({ default_branch: "main", allow_auto_merge: false }) }),
  })
  t.after(() => api.service.close())

  await assert.rejects(api.tap.requiredChecks("main"), /does not allow auto-merge.*Settings, General, Pull requests/)
  // the protection read never starts, so a disabled setting fails before a pull request exists
  assert.equal(api.service.requests.some((request) => request.path.endsWith("/protection")), false)
})

test("requiredChecks refuses a repository document with no auto-merge field", async (t) => {
  const api = await startApi({
    "GET /repos/nathandaven/homebrew-tap": () => ({ body: JSON.stringify({ default_branch: "main" }) }),
  })
  t.after(() => api.service.close())

  await assert.rejects(api.tap.requiredChecks("main"), /does not allow auto-merge/)
})

test("requiredChecks answers with nothing when protection names no check", async (t) => {
  const api = await startApi({
    "GET /repos/nathandaven/homebrew-tap": () => ({ body: JSON.stringify({ default_branch: "main", allow_auto_merge: true }) }),
    "GET /repos/nathandaven/homebrew-tap/branches/main/protection": () => ({
      body: JSON.stringify({ required_status_checks: { strict: false, contexts: [] } }),
    }),
  })
  t.after(() => api.service.close())

  assert.deepEqual(await api.tap.requiredChecks("main"), [])
})

test("enableAutoMerge reads the state and then asks for a squash merge", async (t) => {
  const calls: { query: string; variables: Record<string, unknown> }[] = []
  const api = await startApi({
    "POST /graphql": (request) => {
      const body = JSON.parse(request.body) as { query: string; variables: Record<string, unknown> }
      calls.push(body)
      if (body.query.startsWith("mutation")) {
        return { body: JSON.stringify({ data: { enablePullRequestAutoMerge: { pullRequest: { autoMergeRequest: { enabledAt: "now" } } } } }) }
      }
      return { body: JSON.stringify({ data: { repository: { pullRequest: { id: "PR_id", autoMergeRequest: null } } } }) }
    },
  })
  t.after(() => api.service.close())

  const result = await api.tap.enableAutoMerge(
    { url: "https://github.com/nathandaven/homebrew-tap/pull/7" },
    { headline: "bump widget to 0.1.7", body: "verified release assets and ci checks" },
  )

  assert.equal(result, "enabled")
  assert.equal(calls.length, 2)

  const state = calls[0]
  assert.ok(state)
  assert.match(state.query, /autoMergeRequest \{ enabledAt \}/)
  assert.deepEqual(state.variables, { owner: "nathandaven", name: "homebrew-tap", number: 7 })

  const mutation = calls[1]
  assert.ok(mutation)
  assert.match(mutation.query, /enablePullRequestAutoMerge/)
  assert.match(mutation.query, /mergeMethod: SQUASH/)
  assert.deepEqual(mutation.variables, {
    pullRequestId: "PR_id",
    headline: "bump widget to 0.1.7",
    body: "verified release assets and ci checks",
  })
})

test("enableAutoMerge leaves a pull request that already asked for auto-merge", async (t) => {
  let calls = 0
  const api = await startApi({
    "POST /graphql": () => {
      calls += 1
      return { body: JSON.stringify({ data: { repository: { pullRequest: { id: "PR_id", autoMergeRequest: { enabledAt: "then" } } } } }) }
    },
  })
  t.after(() => api.service.close())

  const result = await api.tap.enableAutoMerge(
    { url: "https://github.com/nathandaven/homebrew-tap/pull/7", number: 7 },
    { headline: "bump widget to 0.1.7", body: "verified release assets and ci checks" },
  )

  // one query is all a repeated run costs, and the mutation never goes out
  assert.equal(result, "already")
  assert.equal(calls, 1)
})

test("enableAutoMerge squashes a pull request github already calls clean", async (t) => {
  const puts: { path: string; body: Record<string, unknown> }[] = []
  const api = await startApi({
    "POST /graphql": (request) => {
      const body = JSON.parse(request.body) as { query: string }
      if (body.query.startsWith("mutation")) {
        return { body: JSON.stringify({ errors: [{ message: "Pull request is in clean status" }] }) }
      }
      return { body: JSON.stringify({ data: { repository: { pullRequest: { id: "PR_id", autoMergeRequest: null } } } }) }
    },
    "PUT /repos/nathandaven/homebrew-tap/pulls/7/merge": (request) => {
      puts.push({ path: request.path, body: JSON.parse(request.body) as Record<string, unknown> })
      return { body: JSON.stringify({ merged: true, message: "Pull Request successfully merged" }) }
    },
  })
  t.after(() => api.service.close())

  const state = await api.tap.enableAutoMerge(
    { url: "https://github.com/nathandaven/homebrew-tap/pull/7", number: 7 },
    { headline: "bump widget to 0.1.7", body: "verified release assets and ci checks" },
  )

  assert.equal(state, "merged")
  assert.deepEqual(puts, [
    {
      path: "/repos/nathandaven/homebrew-tap/pulls/7/merge",
      body: {
        merge_method: "squash",
        commit_title: "bump widget to 0.1.7",
        commit_message: "verified release assets and ci checks",
      },
    },
  ])
})

test("enableAutoMerge squashes on the clean status github really sends, prefix and all", async (t) => {
  const puts: string[] = []
  const api = await startApi({
    "POST /graphql": (request) => {
      const body = JSON.parse(request.body) as { query: string }
      if (body.query.startsWith("mutation")) {
        return { body: JSON.stringify({ errors: [{ message: "Pull request Pull request is in clean status" }] }) }
      }
      return { body: JSON.stringify({ data: { repository: { pullRequest: { id: "PR_id", autoMergeRequest: null } } } }) }
    },
    "PUT /repos/nathandaven/homebrew-tap/pulls/7/merge": (request) => {
      puts.push(request.path)
      return { body: JSON.stringify({ merged: true, message: "Pull Request successfully merged" }) }
    },
  })
  t.after(() => api.service.close())

  const state = await api.tap.enableAutoMerge(
    { url: "https://github.com/nathandaven/homebrew-tap/pull/7", number: 7 },
    { headline: "bump widget to 0.1.7", body: "verified release assets and ci checks" },
  )

  assert.equal(state, "merged")
  assert.deepEqual(puts, ["/repos/nathandaven/homebrew-tap/pulls/7/merge"])
})

test("enableAutoMerge never merges on any other graphql refusal", async (t) => {
  const api = await startApi({
    "POST /graphql": (request) => {
      const body = JSON.parse(request.body) as { query: string }
      if (body.query.startsWith("mutation")) {
        return { body: JSON.stringify({ errors: [{ message: "Pull request is not mergeable" }] }) }
      }
      return { body: JSON.stringify({ data: { repository: { pullRequest: { id: "PR_id", autoMergeRequest: null } } } }) }
    },
  })
  t.after(() => api.service.close())

  await assert.rejects(
    api.tap.enableAutoMerge(
      { url: "https://github.com/nathandaven/homebrew-tap/pull/7", number: 7 },
      { headline: "bump widget to 0.1.7", body: "verified release assets and ci checks" },
    ),
    /Pull request is not mergeable/,
  )
  assert.equal(api.service.requests.some((request) => request.method === "PUT"), false)
})

test("enableAutoMerge never merges when another message rides along with the clean status", async (t) => {
  const api = await startApi({
    "POST /graphql": (request) => {
      const body = JSON.parse(request.body) as { query: string }
      if (body.query.startsWith("mutation")) {
        return {
          body: JSON.stringify({
            errors: [{ message: "Pull request is in clean status" }, { message: "Something else broke" }],
          }),
        }
      }
      return { body: JSON.stringify({ data: { repository: { pullRequest: { id: "PR_id", autoMergeRequest: null } } } }) }
    },
  })
  t.after(() => api.service.close())

  await assert.rejects(
    api.tap.enableAutoMerge(
      { url: "https://github.com/nathandaven/homebrew-tap/pull/7", number: 7 },
      { headline: "bump widget to 0.1.7", body: "verified release assets and ci checks" },
    ),
    /Something else broke/,
  )
  assert.equal(api.service.requests.some((request) => request.method === "PUT"), false)
})

test("enableAutoMerge refuses a clean status the merge endpoint then declines", async (t) => {
  const api = await startApi({
    "POST /graphql": (request) => {
      const body = JSON.parse(request.body) as { query: string }
      if (body.query.startsWith("mutation")) {
        return { body: JSON.stringify({ errors: [{ message: "Pull request is in clean status" }] }) }
      }
      return { body: JSON.stringify({ data: { repository: { pullRequest: { id: "PR_id", autoMergeRequest: null } } } }) }
    },
    "PUT /repos/nathandaven/homebrew-tap/pulls/7/merge": () => ({
      body: JSON.stringify({ merged: false, message: "Pull Request is not mergeable" }),
    }),
  })
  t.after(() => api.service.close())

  await assert.rejects(
    api.tap.enableAutoMerge(
      { url: "https://github.com/nathandaven/homebrew-tap/pull/7", number: 7 },
      { headline: "bump widget to 0.1.7", body: "verified release assets and ci checks" },
    ),
    /did not merge pull request 7: Pull Request is not mergeable/,
  )
})

test("a graphql error reaches the caller with the message github gave", async (t) => {
  const api = await startApi({
    "POST /graphql": (request) => {
      const body = JSON.parse(request.body) as { query: string }
      return {
        body: JSON.stringify({
          errors: [{ message: body.query.startsWith("mutation") ? "Pull request is not mergeable" : "state says no" }],
        }),
      }
    },
  })
  t.after(() => api.service.close())

  await assert.rejects(
    api.tap.enableAutoMerge(
      { url: "https://github.com/nathandaven/homebrew-tap/pull/7" },
      { headline: "bump widget to 0.1.7", body: "verified release assets and ci checks" },
    ),
    /graphql on nathandaven\/homebrew-tap answered state says no/,
  )
})

test("a plain failure is not mistaken for a race", async (t) => {
  const api = await startApi({
    "POST /repos/nathandaven/homebrew-tap/pulls": () => ({ status: 500, body: "boom" }),
    "GET /repos/nathandaven/homebrew-tap/pulls?state=open&head=nathandaven%3Arelease%2Fwidget-0.1.7": () => ({ body: "[]" }),
  })
  t.after(() => api.service.close())

  await assert.rejects(
    api.tap.openPullRequest({ title: "t", body: "b", head: "release/widget-0.1.7", base: "main" }),
    /answered 500/,
  )
})
