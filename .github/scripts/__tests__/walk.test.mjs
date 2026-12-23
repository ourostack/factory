// The consumer shell: Overview at #/, explicit Tasks and legacy task/session
// routes, task names, finish order, status, bar scaling and public files.
// Viewer orientation/preferences are separate from operator/work evidence.
import assert from "node:assert/strict"
import { execFileSync, spawnSync } from "node:child_process"
import { mkdirSync, mkdtempSync, readFileSync, writeFileSync } from "node:fs"
import { createRequire } from "node:module"
import { tmpdir } from "node:os"
import { dirname, join } from "node:path"
import { test } from "node:test"

import { finishOrder, firstAdded } from "../../../site/scripts/finish-order.mjs"
import { cleanTitle, openedMs, taskNames } from "../../../site/scripts/task-names.mjs"
import { READ_WHOLE_BYTES, llmsText, publishData, sizeLine } from "../../../site/scripts/publish-files.mjs"
import { checkNumbers } from "../../../site/scripts/check-numbers.mjs"
import { fixNext } from "../../../site/scripts/fix-next.mjs"
import { measured, unavailable } from "../../../site/scripts/state.mjs"

const F = createRequire(import.meta.url)("../../../site/src/format.js")
const read = (p) => readFileSync(new URL(`../../../${p}`, import.meta.url), "utf8")
const write = (path, text) => {
  mkdirSync(dirname(path), { recursive: true })
  writeFileSync(path, text)
}

// ------------------------------------------------------------------ routes

test("Overview is the default, Tasks is explicit, and task evidence keeps its exact route", () => {
  assert.deepEqual(F.parseRoute(""), { view: "overview" })
  assert.deepEqual(F.parseRoute("#/"), { view: "overview" })
  assert.deepEqual(F.parseRoute("#"), { view: "overview" })
  assert.deepEqual(F.parseRoute("#/tasks"), { view: "tasks" })
  assert.deepEqual(F.parseRoute("#/improvements"), { view: "act" })
  assert.deepEqual(F.parseRoute("#/task/abc_12-x"), { view: "task", job: "abc_12-x" })
  assert.deepEqual(F.parseRoute("#/task/abc/session/s-1"), { view: "session", job: "abc", session: "s-1" })
  assert.deepEqual(F.parseRoute("#/session/s-1"), { view: "session", job: null, session: "s-1" })
  for (const v of ["compare", "causes", "act", "why", "about", "store"]) {
    assert.deepEqual(F.parseRoute(`#/${v}`), { view: v })
    assert.deepEqual(F.parseRoute(`#/${v}/`), { view: v })
  }
  assert.deepEqual(F.parseRoute("#main"), { view: "skip" })
  for (const bad of ["#/nope", "#/task", "#/task/a/b", "#/task/../x", "#/task/a b", "#/task/<x>", "#/session/a/b", "#nonsense", "javascript:alert(1)"]) {
    assert.deepEqual(F.parseRoute(bad), { view: "missing" }, bad)
  }
  // The tab that shows as current.
  assert.equal(F.stepOf("task"), "tasks")
  assert.equal(F.stepOf("session"), "tasks")
  for (const v of ["time", "compare", "causes", "cause"]) assert.equal(F.stepOf(v), "time")
  assert.equal(F.stepOf("act"), "act")
  for (const v of ["why", "about", "store", "missing"]) assert.equal(F.stepOf(v), null)
})

test("old links redirect: #job- to the task, #session- to the session under its task when the task is known", () => {
  const jobOf = (s) => ({ s1: "j1", bad: "../x" })[s] || null
  assert.deepEqual(F.parseRoute("#job-abc123", jobOf), { view: "redirect", to: "#/task/abc123" })
  assert.deepEqual(F.parseRoute("#session-s1", jobOf), { view: "redirect", to: "#/task/j1/session/s1" })
  assert.deepEqual(F.parseRoute("#session-s2", jobOf), { view: "redirect", to: "#/session/s2" })
  assert.deepEqual(F.parseRoute("#session-bad", jobOf), { view: "redirect", to: "#/session/bad" }, "a malformed job never reaches a link")
  assert.deepEqual(F.parseRoute("#session-s1"), { view: "redirect", to: "#/session/s1" })
  assert.deepEqual(F.parseRoute("#job-a/b"), { view: "missing" })
  // The first site's section anchors land on their new pages.
  assert.deepEqual(F.parseRoute("#fix"), { view: "redirect", to: "#/causes" })
  assert.deepEqual(F.parseRoute("#tasks"), { view: "redirect", to: "#/compare" })
  assert.deepEqual(F.parseRoute("#guide"), { view: "redirect", to: "#/about" })
  assert.deepEqual(F.parseRoute("#answer"), { view: "redirect", to: "#/store" })
  for (const to of Object.values(F.OLD_ANCHORS)) assert.notEqual(F.parseRoute(to).view, "missing", to)
  // Every redirect target is itself a route.
  for (const h of ["#job-abc", "#session-s1"]) assert.notEqual(F.parseRoute(F.parseRoute(h, jobOf).to).view, "missing")
})

test("route links built from data are plain segments only", () => {
  assert.equal(F.safeRoute("task", "abc"), "#/task/abc")
  assert.equal(F.safeRoute("task", "abc", "session", "s-1"), "#/task/abc/session/s-1")
  for (const bad of [["task", "../x"], ["task", "a b"], ["task", ""], ["task", 5], ["javascript:alert(1)"]]) assert.equal(F.safeRoute(...bad), null, String(bad))
})

test("#/ falls back by finish position when no task has a finish day: the finished task (done or cancelled) with the latest position, then any task with one", () => {
  const j = (id, status, order, basis) => ({ id, status, finish_order: order === null ? unavailable(["no_facts"]) : measured(order), finish_basis: basis })
  assert.equal(F.defaultTask([j("a", "done", 1, "labels"), j("b", "done", 3, "labels"), j("c", "processing", 4, "facts"), j("d", "done", 5, "facts")]).id, "d", "a done task not labeled yet is finished too (A1 B2)")
  assert.equal(F.defaultTask([j("c", "processing", 2, "facts"), j("d", "done", 1, "facts")]).id, "d")
  assert.equal(F.defaultTask([j("c", "processing", 2, "facts"), j("e", "drafting", 1, "facts")]).id, "c")
  assert.equal(F.defaultTask([j("x", "drafting", null, "none")]).id, "x")
  assert.equal(F.defaultTask([]), null)
})

test("#/ lands on the latest-finished task of at least an hour, named or private, as llms.txt and About say", () => {
  const H = 3600000
  const j = (id, order, day, leadMs, name, status = "done", basis = "labels") => ({ id, status, finish_order: measured(order), finish_basis: basis, finish_date: { state: "partial", value: day, basis: "desk_card_updated", bound: "upper", reasons: [] }, lead_time_ms: measured(leadMs), ...(name ? { name } : {}) })
  // The latest day wins, whether or not it has a public name or labels; a task under an hour does not.
  const jobs = [j("old", 1, "2026-09-26", 50 * H, "Old named"), j("tiny", 6, "2026-10-06", 30000), j("unnamed", 5, "2026-10-05", 40 * H), j("named", 4, "2026-10-04", 2 * H, "Fix the build", "done", "date")]
  assert.equal(F.defaultTask(jobs).id, "unnamed")
  assert.equal(F.LANDING_MIN_LEAD_MS, H)
  // An open task never lands while a finished one exists, however late its position.
  assert.equal(F.defaultTask([{ id: "open", status: "processing", finish_order: measured(30), finish_basis: "facts", lead_time_ms: measured(90 * H) }, j("old", 1, "2026-09-26", 50 * H)]).id, "old")
  // About and llms.txt state the same rule.
  const about = read("site/src/evidence.html")
  assert.match(about, /Tasks whose labels landed together are ordered by lead time, so the longest of them takes the latest position\./)
  assert.match(about, /Tasks are ordered by the UTC day they finished, earliest first\./)
  assert.match(about, /"Follow a task" opens on the latest-finished task that has something to teach and waste labels, named or private/)
  assert.match(about, /if no task has the other four, it opens on the latest-finished task whose lead time is at least an hour/)
  assert.match(read("site/src/llms-template.txt"), /a tie goes to the larger `lead_time_ms\.value`/)
})

test("tasks first labeled in the same commit share a finish group and are ordered by lead time, the longest latest", () => {
  const lead = (v) => (v === null ? unavailable(["not_recorded"]) : measured(v))
  const jobs = [
    { id: "short", lead_time_ms: lead(37000), sessions: [{ session_id: "s1" }] },
    { id: "long", lead_time_ms: lead(9e6), sessions: [{ session_id: "s2" }] },
    { id: "mid", lead_time_ms: { state: "partial", value: 5e6, reasons: ["censored"], bound: "lower" }, sessions: [{ session_id: "s3" }] },
    { id: "none", lead_time_ms: lead(null), sessions: [{ session_id: "s4" }] },
    { id: "first", lead_time_ms: lead(1), sessions: [{ session_id: "s5" }] },
  ]
  const labelAdded = new Map([["labels/first/a.json", 0], ...["short", "long", "mid", "none"].map((id) => [`labels/${id}/a.json`, 3])])
  const out = finishOrder(jobs, { labelAdded })
  const order = [...out].sort((a, b) => a[1].finish_order.value - b[1].finish_order.value).map(([id]) => id)
  assert.deepEqual(order, ["first", "none", "short", "mid", "long"])
  assert.deepEqual(out.get("first").finish_group, measured(1))
  for (const id of ["short", "long", "mid", "none"]) assert.deepEqual(out.get(id).finish_group, measured(2))
  assert.deepEqual(checkNumbers({ jobs: [...out.values()] }), [])
})

test("a task is named after its earliest-opened public pull request by GitHub's created_at, and the order is published without the time", async () => {
  const pr = (repo, n) => ({ ref: `#${n}`, url: `https://github.com/${repo}/pull/${n}` })
  // Listed (as the report lists them) by repository and number; opened in a different order.
  const list = [pr("o/app", 1), pr("o/app", 7), pr("o/desk", 2)]
  const pulls = {
    "o/app#1": { title: "Referenced first, opened last", private: false, created_at: "2026-03-05T10:00:00Z" },
    "o/app#7": { title: "Opened first", private: false, created_at: "2026-03-01T09:00:00Z" },
    "o/desk#2": { title: "Opened second", private: false, created_at: "2026-03-02T09:00:00Z" },
  }
  const out = await taskNames([{ id: "j", pull_requests: list }], async (repo, n) => pulls[`${repo}#${n}`] || null)
  const got = out.get("j")
  assert.equal(got.name, "Opened first")
  assert.deepEqual(got.more_prs, measured(2))
  assert.ok(!("name_basis" in got), "every pull request was read, so the name stands for the whole task")
  assert.deepEqual(got.order, ["https://github.com/o/app/pull/7", "https://github.com/o/desk/pull/2", "https://github.com/o/app/pull/1"])
  // No time leaves the function.
  assert.doesNotMatch(JSON.stringify(got), /2026|created_at|\d{12,}/)
  // A time that is missing or not a time is no time.
  assert.equal(openedMs({ created_at: "nope" }), null)
  assert.equal(openedMs({}), null)
  assert.equal(openedMs({ created_at: "2026-03-01T09:00:00Z" }), Date.parse("2026-03-01T09:00:00Z"))
})

test("when a pull request cannot be read, the name comes from what was read and says it is partial; with nothing read, there is no name", async () => {
  const pr = (repo, n) => ({ ref: `#${n}`, url: `https://github.com/${repo}/pull/${n}` })
  const pulls = {
    "o/a#2": { title: "Read, opened later", private: false, created_at: "2026-03-05T10:00:00Z" },
    "o/a#3": { title: "No time", private: false },
  }
  const get = async (repo, n) => pulls[`${repo}#${n}`] || null
  // o/a#1 could not be read (it may be the earliest): named from o/a#2, marked partial, never silently.
  const out = await taskNames([{ id: "p", pull_requests: [pr("o/a", 1), pr("o/a", 2), pr("o/a", 3)] }, { id: "none", pull_requests: [pr("o/a", 1)] }], get)
  assert.equal(out.get("p").name, "Read, opened later")
  assert.equal(out.get("p").name_basis, "partial")
  assert.deepEqual(out.get("p").order, ["https://github.com/o/a/pull/2", "https://github.com/o/a/pull/1", "https://github.com/o/a/pull/3"])
  assert.ok(!("name" in out.get("none")), "nothing read: no name, and the page says the titles were not read")
  // The page says a partial name is partial, and About states the rule the code follows.
  const tn = F.taskName({}, { id: "0123456789abcdef", name: "Read, opened later", name_basis: "partial", more_prs: measured(2) })
  assert.equal(tn.partial, true)
  const html = read("site/src/evidence.html")
  assert.match(html, /Otherwise the earliest-readable public pull-request title is only a reference/)
  assert.match(read("site/src/app.js"), /some could not be read for this build, so an earlier one may exist/)
  assert.doesNotMatch(html, /first public pull request its sessions opened/)
  // The numbers check accepts the basis as a word.
  assert.deepEqual(checkNumbers({ jobs: [{ id: "p", name: "x", name_basis: "partial", more_prs: measured(2), finish_order: measured(1) }] }), [])
})

test("Improvements distinguishes a completed inconclusive check from no check", () => {
  const html = read("site/src/evidence.html")
  const act = html.slice(html.indexOf('id="view-act"'), html.indexOf('id="view-why"'))
  assert.match(act, /A completed check can be inconclusive\. A missing check is different/)
  assert.doesNotMatch(act, /no issue has that yet|none has been checked/)
  assert.doesNotMatch(act, /a check that the countermeasure worked/)
})

test("ordinals read in words a reader expects", () => {
  assert.deepEqual([1, 2, 3, 4, 11, 12, 13, 21, 22, 23, 101, 111, 112].map(F.ordinal), ["1st", "2nd", "3rd", "4th", "11th", "12th", "13th", "21st", "22nd", "23rd", "101st", "111th", "112th"])
})

// -------------------------------------------------------------- task names

test("a task is named after its first public pull request and N more, or is a private task with a short key", () => {
  assert.deepEqual(F.taskName({}, { id: "0123456789abcdef", name: "Fix the build", more_prs: measured(3), pull_requests: [{}, {}, {}, {}] }), { title: "Fix the build", more: 3, kind: "public", short: "01234567", partial: false })
  assert.equal(F.taskNameText({}, { id: "x", name: "Fix the build", more_prs: measured(3) }), "Fix the build and 3 more")
  assert.equal(F.taskNameText({}, { id: "x", name: "Fix the build", more_prs: measured(0) }), "Fix the build")
  assert.equal(F.taskNameText({}, { id: "0123456789abcdef", pull_requests: [] }), "Private task 01234567")
  assert.equal(F.taskName({}, { id: "0123456789abcdef", pull_requests: [{ ref: "#1" }] }).kind, "unnamed", "public pull requests whose titles were not fetched are not called private")
  // On the operator's own machine, the local name wins.
  const names = F.parseLocalNames({ version: 1, jobs: { x: { title: "Real card title" } } })
  assert.equal(F.taskNameText(names, { id: "x", name: "PR title", more_prs: measured(2) }), "Real card title")
})

test("the build reads every pull request of a task, names it from a public repository only, and never from a private one", async () => {
  const pulls = {
    "o/pub#1": { title: "First  public\ttitle\u0007", private: false, created_at: "2026-01-01T00:00:00Z" },
    "o/pub#2": { title: "Second", private: false, created_at: "2026-01-02T00:00:00Z" },
    "o/pub#3": { title: "Third", private: false, created_at: "2026-01-03T00:00:00Z" },
    "o/priv#5": { title: "Secret", private: true, created_at: "2025-01-01T00:00:00Z" },
  }
  const calls = []
  const get = async (repo, n) => {
    calls.push(`${repo}#${n}`)
    return pulls[`${repo}#${n}`] || null
  }
  const pr = (repo, n) => ({ ref: `#${n}`, url: `https://github.com/${repo}/pull/${n}` })
  const out = await taskNames(
    [
      { id: "a", pull_requests: [pr("o/pub", 3), pr("o/pub", 1), pr("o/pub", 2)] },
      { id: "b", pull_requests: [pr("o/priv", 5)] },
      { id: "c", pull_requests: [] },
      { id: "e", pull_requests: [pr("o/priv", 5), pr("o/pub", 2)] },
    ],
    get,
  )
  const { order, ...a } = out.get("a")
  assert.deepEqual(a, { name: "First public title", more_prs: measured(2) })
  assert.equal(order.length, 3)
  assert.ok(!("name" in out.get("b")), "a private repository never names a task")
  assert.ok(!("name" in out.get("c")))
  assert.equal(out.get("e").name, "Second", "an earlier pull request in a private repository is passed over")
  assert.ok(calls.includes("o/pub#3"), "every pull request is read, so the earliest is found")
  assert.equal(cleanTitle("   "), null)
  assert.equal(cleanTitle("x".repeat(400)).length, 160)
  // A title that is only digits still passes the numbers check as a name.
  assert.deepEqual(checkNumbers({ jobs: [{ id: "a", name: "1234", more_prs: measured(0), finish_order: measured(1) }] }), [])
})

// ------------------------------------------------------------- finish order

test("finish order is the order of each task's first label commit, then open tasks by first facts, with ties broken the same way every time", () => {
  const jobs = [
    { id: "late", sessions: [{ session_id: "s3" }] },
    { id: "early", sessions: [{ session_id: "s1" }] },
    { id: "tieB", sessions: [{ session_id: "s2" }] },
    { id: "tieA", sessions: [{ session_id: "s4" }] },
    { id: "open2", sessions: [{ session_id: "s6" }] },
    { id: "open1", sessions: [{ session_id: "s5" }, { session_id: "s7" }] },
    { id: "nothing", sessions: [] },
  ]
  const labelAdded = new Map([
    ["labels/early/s1.json", 0],
    ["labels/tieA/s4.json", 2],
    ["labels/tieB/s2.json", 2],
    ["labels/late/s3.json", 5],
    ["labels/late/other.json", 1],
    ["labels/bad path/x.json", 0],
  ])
  const factsAdded = new Map([["facts/f1.json", 0], ["facts/f2.json", 1], ["facts/f3.json", 1], ["facts/f4.json", 3], ["facts/f5.json", 4], ["facts/f6.json", 2], ["facts/f7.json", 9]])
  const factsFileOf = new Map([["s1", "f1.json"], ["s2", "f2.json"], ["s3", "f3.json"], ["s4", "f4.json"], ["s5", "f5.json"], ["s6", "f6.json"], ["s7", "f7.json"]])
  const out = finishOrder(jobs, { labelAdded, factsAdded, factsFileOf })
  const order = [...out].filter(([, v]) => v.finish_order.state === "measured").sort((a, b) => a[1].finish_order.value - b[1].finish_order.value).map(([id]) => id)
  // "late" got its first label in commit 1, so it finished second; tieB and tieA landed together and tieB's first facts came first.
  assert.deepEqual(order, ["early", "late", "tieB", "tieA", "open2", "open1"])
  assert.equal(out.get("early").finish_basis, "labels")
  assert.equal(out.get("open1").finish_basis, "facts")
  assert.deepEqual(out.get("nothing"), { finish_order: unavailable(["no_facts"]), finish_basis: "none" })
  assert.deepEqual(checkNumbers({ jobs: [...out.values()] }), [])
})

test("finish order reads git history: the commit that first added a path, oldest first, and only the position", () => {
  const dir = mkdtempSync(join(tmpdir(), "finish-order-"))
  execFileSync("git", ["init", "-q", dir])
  const commit = (files, msg) => {
    for (const [p, t] of Object.entries(files)) write(join(dir, p), t)
    execFileSync("git", ["-C", dir, "add", "."])
    execFileSync("git", ["-C", dir, "-c", "user.name=x", "-c", "user.email=x@example.com", "commit", "-q", "-m", msg])
  }
  commit({ "facts/a.json": "{}", "facts/b.json": "{}" }, "intake")
  commit({ "labels/jb/b.json": "{}" }, "labels b")
  commit({ "labels/ja/a.json": "{}", "facts/c.json": "{}" }, "labels a")
  commit({ "labels/jb/b.json": "{\"changed\":1}" }, "relabel b")
  const labels = firstAdded(dir, "labels/")
  assert.deepEqual([...labels], [["labels/jb/b.json", 0], ["labels/ja/a.json", 1]], "a later change to a label file does not move its task")
  const facts = firstAdded(dir, "facts/")
  assert.equal(facts.get("facts/a.json"), 0)
  assert.equal(facts.get("facts/c.json"), 1)
  assert.deepEqual([...firstAdded(join(dir, "nope"), "labels/")], [])
  const out = finishOrder([{ id: "ja", sessions: [{ session_id: "a" }] }, { id: "jb", sessions: [{ session_id: "b" }] }], { labelAdded: labels, factsAdded: facts, factsFileOf: new Map([["a", "a.json"], ["b", "b.json"]]) })
  assert.equal(out.get("jb").finish_order.value, 1)
  assert.equal(out.get("ja").finish_order.value, 2)
  // No date anywhere in what is published.
  assert.doesNotMatch(JSON.stringify([...out]), /\d{4}-\d{2}-\d{2}|T\d{2}:/)
})

test("the build publishes finish order and the name fields on every task row", () => {
  const dir = mkdtempSync(join(tmpdir(), "walk-build-"))
  const reports = join(dir, "reports")
  // Public identities: 32-hex job IDs and UUID-v4 session IDs, as the session catalog requires.
  const DONE = "d".repeat(32), OPEN = "e".repeat(32)
  const S1 = "11111111-1111-4111-8111-111111111111", S2 = "22222222-2222-4222-8222-222222222222"
  const main = join(dir, "main")
  const json = (p, o) => write(p, JSON.stringify(o))
  json(join(reports, "rollups/coverage.json"), { sessions_with_facts: 2, jobs: 2, jobs_open: 1, labels: { files: 1 } })
  json(join(reports, "rollups/measures.json"), { groupings: {} })
  json(join(reports, "rollups/muda.json"), { groupings: { overall: { all: { jobs: 2, jobs_labeled: 1, wastes: [] } } }, wastes: [] })
  const job = (id, status, session) => ({ job: id, formulas: { status: { class: "declared", value: status }, lead_time_ms: { class: "declared", value: 1000 } }, timeline: { intervals: [{ session_id: session, host: "claude-code" }] } })
  json(join(reports, `jobs/${DONE}.json`), job(DONE, "done", S1))
  json(join(reports, `jobs/${OPEN}.json`), job(OPEN, "processing", S2))
  const facts = (id, jobId) => ({ schema: "desk.factory.published/1", session: { host: "claude-code", id, duration_ms: 600000, ended: true, entrypoint: "cli", host_version: "1" }, models: [], agents: [], intervals: [{ kind: "turn", start_ms: 0, end_ms: 400000 }], counts: { tool_calls: {}, tool_failures: {}, api_retries: 0, compactions: 0, tool_retries: 0 }, refs: { prs: [] }, jobs: [{ job: jobId }], unavailable: [] })
  json(join(main, `facts/claude-code-${S2}.json`), facts(S2, OPEN))
  execFileSync("git", ["init", "-q", main])
  const commit = (msg) => {
    execFileSync("git", ["-C", main, "add", "."])
    execFileSync("git", ["-C", main, "-c", "user.name=x", "-c", "user.email=x@example.com", "commit", "-q", "-m", msg])
  }
  commit("open task's facts first")
  json(join(main, `facts/claude-code-${S1}.json`), facts(S1, DONE))
  json(join(main, `labels/${DONE}/${S1}.json`), { job: DONE, session: S1, stretches: [] })
  commit("done task")
  const out = join(dir, "dist/data.json")
  const r = spawnSync("node", [new URL("../../../site/scripts/build-data.mjs", import.meta.url).pathname, "--reports", reports, "--main", main, "--out", out], { env: { ...process.env, FACTORY_SITE_OFFLINE: "1", GITHUB_TOKEN: "" }, encoding: "utf8" })
  assert.equal(r.status, 0, r.stderr)
  const data = JSON.parse(readFileSync(out, "utf8"))
  const by = Object.fromEntries(data.jobs.map((j) => [j.id, j]))
  assert.deepEqual([by[DONE].finish_order, by[DONE].finish_basis], [measured(1), "labels"], "a labeled task comes before open ones, even if its facts came later")
  assert.deepEqual([by[OPEN].finish_order, by[OPEN].finish_basis], [measured(2), "facts"])
  // Offline, no title is read, so no task is named.
  assert.ok(!("name" in by[DONE]) && !("name" in by[OPEN]))
  assert.deepEqual(checkNumbers(data), [])
})

// -------------------------------------------------------------- status line

const healthyLoop = { verdict: { status: "healthy", missing: [] }, alarms: [] }
const measuredCapture = { share: { state: "measured", value: 0.9, reasons: [] }, alarms: [] }
const alive = { status: "alive", reason: "fine" }

test("the status line is normal only when everything it rests on was checked, and names what was checked", () => {
  const s = F.statusLine({ verdict: alive, andon: [], andonVerification: "verified", capture: measuredCapture, loop: healthyLoop })
  assert.equal(s.state, "normal")
  assert.deepEqual(s.checked, ["the site's own build", "andon issues", "capture coverage", "the improvement loop"])
  assert.deepEqual(s.alarms, [])
})

test("empty alarms with no monitoring data read not monitored, never normal, and say what is not recorded", () => {
  // Today's store: no capture records, no loop records, no andon issue.
  const s = F.statusLine({
    verdict: alive,
    andon: [],
    andonVerification: "verified",
    capture: { share: { state: "unavailable", reasons: ["no_records"] }, alarms: [] },
    loop: { verdict: { status: "cannot_tell", missing: [{ figure: "x", codes: ["no_loop_records"] }] }, alarms: [] },
  })
  assert.equal(s.state, "not_monitored")
  assert.equal(s.missing.length, 2)
  assert.match(s.missing[0], /capture coverage \(no machine has published a capture record yet\)/)
  assert.match(s.missing[1], /improvement loop's health \(no machine has sent its improvement loop's health yet\)/)
  // Nothing at all: still not monitored.
  assert.equal(F.statusLine({}).state, "not_monitored")
  assert.equal(F.statusLine({ verdict: alive, andonVerification: "unavailable", capture: measuredCapture, loop: healthyLoop }).state, "not_monitored")
  assert.equal(F.statusLine({ verdict: { status: "unknown", reason: "no health record" }, andonVerification: "verified", capture: measuredCapture, loop: healthyLoop }).state, "not_monitored")
})

test("any alarm retains abnormal state and its public repair record without guessing private ownership", () => {
  const andon = [{ ref: "#9", url: "https://github.com/o/r/issues/9", issue_state: "open" }, { ref: "#8", url: "https://github.com/o/r/issues/8", issue_state: "closed" }]
  const s = F.statusLine({ verdict: alive, andon, andonVerification: "verified", capture: { ...measuredCapture, alarms: [{ host: "codex", code: "coverage_low" }] }, loop: { verdict: { status: "alarm", missing: [] }, alarms: [{ code: "steps_stale" }] } })
  assert.equal(s.state, "abnormal")
  assert.equal(s.alarms.length, 3, "a closed andon issue is not an alarm")
  assert.deepEqual(s.alarms[0].owner, { ref: "#9", url: "https://github.com/o/r/issues/9" })
  assert.match(s.alarms[1].text, /codex/)
  assert.equal(s.alarms[1].owner, null)
  assert.match(s.alarms[2].text, /stopped succeeding/)
  // A stale or broken site is abnormal too, even with nothing else recorded.
  assert.equal(F.statusLine({ verdict: { status: "stale", reason: "built 3 days ago" } }).state, "abnormal")
  assert.equal(F.statusLine({ verdict: { status: "broken", reason: "reports missing" } }).state, "abnormal")
  const unlinked = F.statusLine({ verdict: alive, alarmIssues: [], capture: { ...measuredCapture, alarms: [{ host: "codex", code: "coverage_low" }] } })
  assert.match(unlinked.alarms[0].ownerText, /public repair link not recorded/)
  assert.doesNotMatch(unlinked.alarms[0].ownerText, /no one|unassigned/)
})

test("the status line reads abnormal whenever Rank causes raises any alarm, including a labels mismatch", () => {
  const healthy = { verdict: alive, andon: [], andonVerification: "verified", capture: measuredCapture, loop: healthyLoop }
  // Every monitor healthy, and one task whose labels name a session outside its timeline.
  const jobs = [{ id: "j1", waste: { foreign_sessions: measured(2) } }]
  const items = fixNext({ jobs })
  assert.ok(items.some((i) => i.id === "labels_mismatch" && i.severity === "alarm"))
  const s = F.statusLine({ ...healthy, fixNext: items })
  assert.equal(s.state, "abnormal")
  assert.equal(s.alarms.length, 1)
  assert.match(s.alarms[0].text, /^waste labels name sessions that are not on their task's timeline/)
  assert.equal(s.alarms[0].owner, null)
  // Without it, the same inputs are normal.
  assert.equal(F.statusLine({ ...healthy, fixNext: fixNext({ jobs: [] }) }).state, "normal")
  // Any alarm-severity item fix-next can raise makes the line abnormal, and an alarm already told from its own source is not told twice.
  const andonOpen = [{ ref: "#9", url: "https://github.com/o/r/issues/9", issue_state: "open" }]
  const all = fixNext({ jobs, andonIssues: andonOpen, capture: { alarms: [{ host: "codex", code: "coverage_low" }] }, loop: { alarms: [{ code: "steps_stale" }] } })
  assert.deepEqual(all.filter((i) => i.severity === "alarm").map((i) => i.id).sort(), ["andon", "capture_alarm", "labels_mismatch", "loop_alarm"])
  const told = F.statusLine({ ...healthy, andon: andonOpen, capture: { ...measuredCapture, alarms: [{ host: "codex", code: "coverage_low" }] }, loop: { verdict: { status: "alarm", missing: [] }, alarms: [{ code: "steps_stale" }] }, fixNext: all })
  assert.equal(told.alarms.length, 4)
  // An alarm whose own source the line did not receive still reaches it through fix-next.
  for (const item of all.filter((i) => i.severity === "alarm")) assert.equal(F.statusLine({ ...healthy, fixNext: [item] }).state, "abnormal", item.id)
  // Non-alarm items never raise the line.
  assert.equal(F.statusLine({ ...healthy, fixNext: [{ id: "x", severity: "act", title: "T" }] }).state, "normal")
  // The page passes fix-next to the line.
  assert.match(read("site/src/app.js"), /fixNext: data\.fix_next/)
})

// --------------------------------------------------------------- bar scales

test("bar scales are linear from zero: shares run 0 to 100%, counts and durations to a stated round maximum", () => {
  const share = F.barScale([0.092, 0.055], { kind: "pct1" })
  assert.equal(share.max, 1)
  assert.equal(share.label, "scale 0 to 100%")
  // 9.2% draws longer than 5.5%, in proportion, on the same scale.
  assert.ok(share.width(0.092) > share.width(0.055))
  assert.ok(Math.abs(share.width(0.092) / share.width(0.055) - 0.092 / 0.055) < 1e-9)
  assert.equal(share.width(0.092), 9.2)
  const counts = F.barScale([1830, 12, 0], { kind: "count" })
  assert.equal(counts.max, 2000)
  assert.equal(counts.label, "scale 0 to 2,000")
  assert.equal(counts.width(1000), 50)
  assert.equal(counts.width(0), 0)
  assert.equal(counts.width(-5), 0)
  assert.equal(F.barScale([7], { kind: "compact" }).max, 8)
  // The scale is stated in the unit its values are written in: from 48 hours, values read in days, and so does the scale.
  const days = F.barScale([53.7 * 3600000, 600000], { kind: "duration" })
  assert.equal(days.max, 2.5 * 86400000)
  assert.equal(days.label, "scale 0 to 2.5 days")
  assert.equal(F.toText(measured(53.7 * 3600000), "duration"), "2.2d")
  const hours = F.barScale([30 * 3600000], { kind: "duration" })
  assert.equal(hours.label, "scale 0 to 30 hours")
  assert.equal(F.barScale([45 * 3600000], { kind: "duration" }).label, "scale 0 to 48 hours", "below 48 hours the scale stays in hours")
  assert.equal(F.barScale([84 * 3600000], { kind: "duration" }).label, "scale 0 to 4 days")
  const minutes = F.barScale([37 * 60000], { kind: "duration" })
  assert.equal(minutes.label, "scale 0 to 40 minutes")
  assert.equal(F.barScale([], { kind: "count" }).max, 1, "an empty list still has a scale, never a division by zero")
  // A bar never runs past its track.
  assert.equal(counts.width(5000), 100)
  for (const v of [1, 7, 9.5, 10, 11, 99, 101, 1234567]) assert.ok(F.niceMax(v) >= v && F.niceMax(v) <= v * 2.5, v)
})

test("a bar that was not measured has no track and says no data; a measured zero draws an empty track", () => {
  const scale = F.barScale([3600000], { kind: "duration" })
  assert.deepEqual(F.barRow(unavailable(["no_member_measured"]), null, scale), { draw: "none" })
  assert.deepEqual(F.barRow(unavailable(["x"]), measured(1800000), scale), { draw: "none" }, "a second figure never draws a bar for an unmeasured first one")
  assert.deepEqual(F.barRow(measured(0), null, scale), { draw: "bar", width: 0, secondaryWidth: null })
  const half = F.barRow({ state: "partial", value: 1800000, reasons: ["censored"], bound: "lower" }, measured(3600000), scale)
  assert.equal(half.draw, "bar")
  assert.equal(half.width, 50)
  assert.equal(half.secondaryWidth, 100)
  // Every bar list goes through one renderer, which draws the no-data row without a track and with the reason, and gives rows no tab stop.
  const app = read("site/src/app.js")
  const body = app.slice(app.indexOf("function renderBarList("), app.indexOf("// -------------------------------------------------------- intake chart"))
  assert.match(body, /F\.barRow\(row\.number, row\.secondary, scale\)/)
  assert.match(body, /"bar-row bar-row-unavailable"/)
  assert.doesNotMatch(body, /tabIndex/)
  const css = read("site/src/styles.css")
  assert.match(css, /\.bar-nodata \.num-value \{ font-style: italic; \}/)
  // No other code draws a bar track.
  assert.equal((app.match(/"bar-track"/g) || []).length, 1)
})

test("a log scale is never drawn as bars, and every bar list states its scale", () => {
  assert.throws(() => F.barScale([1, 100], { kind: "count", scale: "log" }), /never drawn as bars/)
  assert.throws(() => F.barScale([1], { kind: "text" }), /no bar scale/)
  const app = read("site/src/app.js")
  assert.doesNotMatch(app, /scale: "log"/)
  assert.doesNotMatch(app, /Math\.log1p/)
  // The one bar renderer takes its scale from barScale and writes the scale's words in the list's title.
  const body = app.slice(app.indexOf("function renderBarList("), app.indexOf("// -------------------------------------------------------- intake chart"))
  assert.match(body, /F\.barScale\(/)
  assert.match(body, /"bars-scale"/)
  assert.match(body, /scale\.label/)
  // The track spans the row and the fill sits inside it, so the track stays visible behind a full bar.
  const css = read("site/src/styles.css").replace(/\/\*[\s\S]*?\*\//g, "")
  const fill = /(?:^|\n)\.bar-fill \{([^}]*)\}/.exec(css)[1]
  assert.match(fill, /position:\s*absolute/)
  assert.match(fill, /max-width:\s*calc\(100% - 4px\)/)
  assert.doesNotMatch(css, /grid-template-columns: minmax\(72px, 130px\) 1fr auto/)
})

// ------------------------------------------------------- the color system

test("every meaning color is defined for light and dark, in one fixed stacking order", () => {
  const css = read("site/src/styles.css")
  const dark = css.slice(css.indexOf("@media (prefers-color-scheme: dark)"))
  const light = css.slice(0, css.indexOf("@media (prefers-color-scheme: dark)"))
  const tokens = [...F.SEGMENTS.map((x) => x.token), "--c-alarm", "--c-accent"]
  for (const t of tokens) {
    assert.match(light, new RegExp(`${t}: #[0-9a-f]{6};`), `light ${t}`)
    assert.match(dark, new RegExp(`${t}: #[0-9a-f]{6};`), `dark ${t}`)
  }
  assert.deepEqual(F.SEGMENTS.slice(0, 2).map((x) => x.key), ["value", "support"], "value-adding at the base, necessary next")
  assert.deepEqual(F.SEGMENTS.slice(-3).map((x) => x.key), ["agents_working_unlabeled", "not_labeled", "no_session"])
  assert.equal(new Set(F.SEGMENTS.map((x) => x.token)).size, F.SEGMENTS.length, "one color per meaning")
  // Hatches come from the tokens, for CSS and for SVG.
  assert.match(css, /--hatch-agents-working: repeating-linear-gradient\(135deg, var\(--c-agents-working\)/)
  const html = read("site/src/evidence.html")
  assert.match(html, /<pattern id="hatch-agents-working"[\s\S]*?var\(--c-agents-working\)/)
  assert.match(html, /<pattern id="hatch-no-session"[\s\S]*?var\(--c-no-session\)/)
})

// ------------------------------------------------------- the page's rules

test("no decorative cards: no stat tiles, takeaway cards, pipeline steps or chart cards remain", () => {
  const html = read("site/src/evidence.html")
  const app = read("site/src/app.js")
  const css = read("site/src/styles.css")
  for (const cls of ["stat-tile", "chart-card", "pipeline-step", "takeaway\"", "featured-card", "kpi-row\" class"]) {
    assert.ok(!html.includes(cls) && !app.includes(`"${cls.replace(/"$/, "")}"`), cls)
  }
  for (const sel of [".stat-tile", ".chart-card", ".pipeline", ".featured-card", ".takeaway {"]) assert.ok(!css.includes(sel), sel)
  // The privacy rules and the data's journey are prose lists on About, with the finish-order rule.
  const about = html.slice(html.indexOf('id="view-about"'), html.indexOf('id="view-store"'))
  assert.match(about, /<h2 class="block-title">How this data gets here<\/h2>\s*<ol class="plain-list">/)
  assert.match(about, /<h2 class="block-title">No who, no content, just how<\/h2>\s*<ul class="plain-list">/)
  assert.match(about, /never a time of day/)
  assert.match(about, /ranked accuracy and precision above privacy for now and left the decision to the agent/)
  assert.doesNotMatch(about, /only as counts|No when|shows no calendar date/)
})

test("viewer orientation and supported instants do not redefine operator evidence or UTC day precision", () => {
  const html = read("site/src/evidence.html")
  // The new first-visit briefing addresses the viewer. Keep the old operator
  // wording guard on the retained work/evidence/learning surfaces, rather
  // than banning the approved heading "Needs your attention".
  const legacyStart = html.indexOf("<!-- ============ STEP 1: FOLLOW A TASK")
  const legacyEnd = html.indexOf("<footer")
  assert.ok(legacyStart >= 0 && legacyEnd > legacyStart)
  const text = html.slice(legacyStart, legacyEnd).replace(/<script[\s\S]*?<\/script>/g, "").replace(/<[^>]+>/g, " ")
  assert.doesNotMatch(text, /\byou(r|rs|rself)?\b/i)
  const app = read("site/src/app.js")
  const viewerStart = app.indexOf("  const B = window.FactoryBriefing;")
  const viewerEnd = app.indexOf("  function num(")
  assert.ok(viewerStart >= 0 && viewerEnd > viewerStart)
  const workApp = app.slice(0, viewerStart) + app.slice(viewerEnd)
  // The drawer's button and the cause page's button keep the wording the design gives them, "Copy as a prompt for your agent" and "Start an A3 with your agent": they name the reader's own agent, not the operator.
  const strings = workApp.match(/"[^"\n]*"|`[^`\n]*`/g).join("\n").replaceAll("Copy as a prompt for your agent", "").replaceAll("Start an A3 with your agent", "").replaceAll("Check or extend the A3 with your agent", "")
  assert.doesNotMatch(strings, /\byou(r|rs|rself)?\b/i)
  assert.doesNotMatch(workApp, /dateStyle|toLocaleDateString|toISOString/)
  assert.match(html, /Needs your attention/)
  // A published UTC day is not a local midnight instant; supported display
  // instants can convert zones without changing task/acceptance precision.
  assert.equal(F.formatInstant("2026-10-11", "America/Los_Angeles"), "UTC day: 2026-10-11")
  assert.equal(F.finishDay({ state: "measured", value: "2026-10-11", reasons: [] }).key, "2026-10-11")
  assert.match(F.formatInstant("2026-03-08T09:30:00Z", "America/Los_Angeles"), /01:30/)
  assert.match(F.formatInstant("2026-03-08T10:30:00Z", "America/Los_Angeles"), /03:30/)
  const unknownRequest = { class: "unavailable", state: "unavailable", reasons: ["original_request_not_recorded"], basis: ["original_request_not_recorded"], so_far: false }
  assert.deepEqual(checkNumbers({ arbitrary: unknownRequest }).map((v) => v.code).includes("bad_basis"), true, "a Clock never gains a generic measurement exemption")
})

test("Why Lean? gives the eight wastes as our mapping, the glossary, and its sources inline", () => {
  const html = read("site/src/evidence.html")
  const why = html.slice(html.indexOf('id="view-why"'), html.indexOf('id="view-about"'))
  for (const w of ["Waiting", "Defects", "Extra processing", "Overproduction", "Motion", "Transportation", "Inventory", "Non-utilized talent"]) assert.match(why, new RegExp(`</span>${w}</dt>`), w)
  assert.match(why, /our own mapping/)
  for (const term of ["Lead time", "Working time", "Waiting", "Flow efficiency", "Value-adding", "Necessary", "Waste", "Recorded work on other tasks", "Evaluator-labeled pause \\(inside working time\\)", "The evaluator", "Session", "Card", "The operator", "Sign-off", "Capture coverage", "Improvement loop", "Job-hours", "Value stream map", "Timeline ladder", "Inventory triangle", "Yamazumi", "Pareto chart", "A3", "Kaizen", "Andon"]) assert.match(why, new RegExp(`<dt id="g-[a-z0-9-]+">(<span[^>]*></span>)?${term}`), term)
  // The ladder's "+5m" steps are explained, and "Labeled wait" is gone everywhere.
  assert.match(why, /A step labeled with a plus sign, such as "\+5m", is the short waits folded inside the box before it\./)
  assert.doesNotMatch(html + read("site/src/app.js") + read("site/src/walk.js"), /Labeled wait/)
  assert.match(why, /its time is waiting, not the inventory waste/)
  assert.match(why, /classic yamazumi stacks each operator's work against takt/)
  assert.ok((why.match(/href="https:/g) || []).length >= 10, "sources are linked inline")
})

// ---------------------------------------------------- publishing the files

test("the Pages build copies the job and rollup files, tolerates missing ones, and writes the size line and llms.txt", () => {
  const dir = mkdtempSync(join(tmpdir(), "publish-"))
  const reports = join(dir, "reports")
  const dist = join(dir, "dist")
  write(join(dist, "data.json"), "{}")
  write(join(dist, "health.json"), "{}")
  write(join(reports, "jobs/aaaaaaaa11.json"), JSON.stringify({ x: "y".repeat(300 * 1024) }))
  write(join(reports, "jobs/aaaaaaaa11.md"), "# not published")
  write(join(reports, "jobs/aaaaaaaa11/session-1.json"), "{}")
  write(join(reports, "jobs/aaaaaaaa11/deeper/nope.json"), "{}")
  write(join(reports, "rollups/muda.json"), "{}")
  write(join(reports, "rollups/tasks.json"), "{}")
  write(join(reports, "rollups/index.md"), "#")
  const { copied, files } = publishData({ reports, dist })
  assert.deepEqual(copied.sort(), ["jobs/aaaaaaaa11.json", "jobs/aaaaaaaa11/session-1.json", "rollups/muda.json", "rollups/tasks.json"])
  assert.deepEqual(files.map((f) => f.path).sort(), ["data.json", "health.json", "jobs/aaaaaaaa11.json", "jobs/aaaaaaaa11/session-1.json", "reasons.json", "rollups/muda.json", "rollups/tasks.json"])
  assert.match(sizeLine(files), /^Published data files: 7 files, 0\.30 MB total, largest jobs\/aaaaaaaa11\.json \(0\.29 MB\)$/)
  assert.equal(sizeLine([]), "Published data files: none")
  const txt = llmsText(read("site/src/llms-template.txt"), files)
  assert.match(txt, /^# The factory/)
  assert.match(txt, /1\. Follow a task[\s\S]*2\. Compare tasks[\s\S]*3\. Rank causes[\s\S]*4\. Act/)
  assert.match(txt, /- data\.json \(1 KB, small enough to read whole\)/)
  assert.match(txt, /- jobs\/aaaaaaaa11\.json \(\d+ KB, large: read only the parts you need\)/)
  assert.match(txt, /- rollups\/tasks\.json \(1 KB, small enough to read whole\): one row per task, keyed by `job`: its lead time/)
  assert.match(txt, /- reasons\.json \(\d+ KB, small enough to read whole\): every reason code/)
  // A file the pipeline does not write yet is not listed.
  assert.doesNotMatch(txt, /stackup\.json|causes\.json \(/)
  assert.doesNotMatch(txt, /\{\{/)
  assert.ok(READ_WHOLE_BYTES >= 64 * 1024)
  // Nothing at all to copy is fine.
  assert.deepEqual(publishData({ reports: join(dir, "missing"), dist: join(dir, "empty") }).files.map((f) => f.path), ["reasons.json"], "the reason words need no report")
})

test("the Pages workflow publishes the data files and llms.txt, and writes the size line to the step summary", () => {
  const wf = read(".github/workflows/pages.yml")
  assert.match(wf, /node site\/scripts\/publish-files\.mjs --reports _reports --dist site\/dist --template site\/src\/llms-template\.txt --pulls "\$RUNNER_TEMP\/pulls\.json" \| tee -a "\$GITHUB_STEP_SUMMARY"/)
  // The build's GitHub reads for the PR clock go to the runner's temp folder, never into site/dist.
  assert.match(wf, /node site\/scripts\/build-data\.mjs --reports _reports --main \. --desk _desk --out site\/dist\/data\.json --pulls-out "\$RUNNER_TEMP\/pulls\.json" --pulls-cache "\$RUNNER_TEMP\/pulls-cache\.json" \| tee -a "\$GITHUB_STEP_SUMMARY"/)
  // The pull request reads are cached across builds (never under site/dist): restored before the data build, saved after it.
  const restore = wf.indexOf("uses: actions/cache/restore@v4")
  const save = wf.indexOf("uses: actions/cache/save@v4")
  assert.ok(restore > 0 && restore < wf.indexOf("Build site data") && wf.indexOf("Build site data") < save, "restore, build, save")
  assert.equal((wf.match(/path: \$\{\{ runner\.temp \}\}\/pulls-cache\.json/g) || []).length, 2)
  assert.match(wf, /key: pr-pulls-\$\{\{ github\.run_id \}\}\n\s+restore-keys: pr-pulls-/)
  // It runs after the data build and before the upload.
  assert.ok(wf.indexOf("Build site data") < wf.indexOf("Publish data files") && wf.indexOf("Publish data files") < wf.indexOf("Upload Pages artifact"))
})

// A text cell must never collapse to a few characters wide on a phone (the
// store page's sign-off labels once rendered one letter per line at 390 px).
// The browser check behind this is in the S1 report; these are the CSS rules
// that cause or prevent it, checked without a browser.
test("no label or value column can collapse to a sliver at 320 or 390 px", () => {
  const css = read("site/src/styles.css").replace(/\/\*[\s\S]*?\*\//g, "")
  const rules = [...css.matchAll(/([^{}]+)\{([^{}]*)\}/g)].map((m) => ({ sel: m[1].trim(), body: m[2], at: m.index }))
  // 1. No grid gives its text column a zero minimum beside an auto column sized by the content.
  for (const r of rules) {
    assert.doesNotMatch(r.body, /grid-template-columns:\s*minmax\(0,\s*1fr\)\s+auto/, `${r.sel} lets its label column shrink to nothing`)
  }
  // 2. Every grid of label/value pairs becomes one column at phone width, and that phone rule comes after (or is as specific as) any wider rule for it.
  const phoneOneCol = (sel) => {
    const re = new RegExp(`@media \\(max-width: (\\d+)px\\)\\s*\\{[^@]*?${sel.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}\\s*(,[^{]*)?\\{\\s*grid-template-columns:\\s*1fr;`, "g")
    return [...css.matchAll(re)].filter((m) => Number(m[1]) >= 560).map((m) => m.index)
  }
  for (const sel of [".health-facts", ".outcome-block .health-facts", ".facts-list"]) {
    const wide = rules.filter((r) => r.sel === sel && /grid-template-columns/.test(r.body) && !/grid-template-columns:\s*1fr;/.test(r.body)).map((r) => r.at)
    const phone = phoneOneCol(sel)
    assert.ok(phone.length, `${sel} has no one-column rule for phones`)
    assert.ok(Math.max(...phone) > Math.max(...wide), `${sel}: a wider rule after its phone rule would win on a phone`)
  }
  // 3. A label column that does keep two columns keeps a readable minimum width.
  const outcome = rules.find((r) => r.sel === ".outcome-block .health-facts" && /minmax/.test(r.body))
  assert.match(outcome.body, /minmax\(min\(12em, 100%\)/)
  // 4. A bar label keeps a readable minimum width; its value wraps between its own parts instead of squeezing the label.
  const label = rules.find((r) => r.sel === ".bar-label")
  const value = rules.find((r) => r.sel === ".bar-value")
  assert.match(label.body, /min-width:\s*min\(9em, 45%\)/)
  assert.match(value.body, /white-space:\s*normal/)
  assert.match(value.body, /min-width:\s*5em/)
  // 5. Grid and table cells may wrap long words rather than force their column wider.
  assert.match(css, /\.health-facts dt, \.health-facts dd \{ min-width: 0; overflow-wrap: break-word; \}/)
})

test("the store page renders each outcome section once, and the headline figure only once", () => {
  const app = read("site/src/app.js")
  const body = app.slice(app.indexOf("function renderOutcomes("), app.indexOf("// --------------------------------------------------------------- jobs"))
  for (const h of ["Sign-off", "First-pass yield", "What was sent back, and where it was caught"]) {
    assert.equal(body.split(`"${h}"`).length - 1, 1, h)
  }
  // The cost per accepted outcome is the headline above; this section does not repeat it.
  assert.doesNotMatch(body, /attention per accepted outcome|o\.attention\.headline/)
  assert.equal((app.match(/renderOutcomes\(document/g) || []).length, 1)
})

test("the task table shows a finish position for every finished task, and the task page places it among the dated tasks by day (A1 B2)", () => {
  const lab = (id, pos, group, status = "done") => ({ id, status, finish_basis: "labels", finish_order: measured(pos), finish_group: measured(group), finish_date: { state: "measured", value: `2026-10-0${pos}`, basis: "desk_transition", reasons: [] } })
  const jobs = [lab("a", 1, 1), lab("b", 2, 2), lab("c", 3, 2), lab("d", 4, 2), { id: "o", status: "processing", finish_basis: "facts", finish_order: measured(5) }, { id: "u", status: "done", finish_basis: "facts", finish_order: measured(6) }, { id: "n", status: "processing", finish_basis: "none", finish_order: unavailable(["no_facts"]) }]
  const by = Object.fromEntries(jobs.map((j) => [j.id, j]))
  assert.equal(F.finishCell(by.c), "3rd")
  assert.equal(F.finishCell(by.o), "open")
  assert.equal(F.finishCell(by.u), "6th")
  assert.equal(F.finishCell(by.n), "no session")
  assert.equal(F.finishWords(by.a, jobs, { year: 2026 }), "It finished on 1 Oct (UTC), the 1st of 4 dated tasks.")
  // A labeling batch is never named: the order is by day.
  assert.equal(F.finishWords(by.c, jobs, { year: 2026 }), "It finished on 3 Oct (UTC), the 3rd of 4 dated tasks.")
  assert.match(F.finishWords(by.o, jobs), /still open/)
  assert.match(F.finishWords(by.u, jobs), /no source gives its finish day .* It is not labeled for waste yet\./)
  assert.match(F.finishWords(by.n, jobs), /no place in finish order/)
})

test("a reload at #main opens the default view, and the view routes before the store page's charts draw", () => {
  assert.deepEqual(F.parseRoute("#main"), { view: "skip" })
  const app = read("site/src/app.js")
  // The skip link itself never changes the hash.
  assert.match(app, /skipLink\.addEventListener\("click", \(evt\) => \{[\s\S]*?evt\.preventDefault\(\);\n      main\.focus\(\);/)
  const routeFn = app.slice(app.indexOf("function route(data) {"), app.indexOf("// -------------------------------------------------------------- health"))
  // On first load a #main is dropped and the default route renders; later it only moves focus.
  assert.match(routeFn, /if \(r\.view === "skip"\) \{[\s\S]*?if \(routedOnce\) \{[\s\S]*?return;\n      \}\n      history\.replaceState\(null, "", window\.location\.pathname \+ window\.location\.search\);\n      r = F\.parseRoute\("", jobOfSession\);/)
  const main = app.slice(app.indexOf("async function main() {"))
  // The router runs under its own guard (routeSafely), first.
  assert.ok(main.indexOf("routeSafely(data);") > 0 && main.indexOf("routeSafely(data);") < main.indexOf("safely(\""), "routing comes before every store-page chart")
  assert.match(app, /function routeSafely\(data\) \{\n    try \{\n      route\(data\);\n    \} catch/)
  // Each chart after routing draws on its own.
  assert.doesNotMatch(main.slice(main.indexOf("routeSafely(data);")), /\n    render(?!Health|StatusLine)[A-Za-z]+\(/)
})

test("Improvements never treats a countermeasure merge or issue closure as its measured result", () => {
  const app = read("site/src/app.js")
  assert.match(app, /fact\("Countermeasure", span\)/)
  assert.match(app, /merged; current result unavailable in this view/)
  assert.doesNotMatch(app, /merged, not yet checked/)
  assert.doesNotMatch(app, /"fixed by "/)
  assert.doesNotMatch(app, /: "var\(--status-good\)"\);\n/)
  assert.match(read("site/src/evidence.html"), /A merged change, a closed issue and a measured benefit are independent facts/)
})

test("one term for the time agents were busy: Working time", () => {
  const app = read("site/src/app.js")
  assert.doesNotMatch(app, /"Agent time"/)
  assert.match(app, /"Working time"/)
  // The task and session views do not re-announce the whole page; focus moves to the heading instead.
  assert.doesNotMatch(read("site/src/evidence.html"), /id="(job|session)-detail" aria-live/)
})
