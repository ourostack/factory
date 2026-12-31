import assert from "node:assert/strict";
import { test } from "node:test";
import { createRequire } from "node:module";
import { existsSync, readFileSync } from "node:fs";
import { buildImprovementChecks } from "../../../site/scripts/improvement-checks.mjs";
import { buildByWeek } from "../../../site/scripts/by-week.mjs";
import { projection } from "./fixtures/task-context.mjs";

const require = createRequire(import.meta.url);
const F = require("../../../site/src/format.js");
const L = require("../../../site/src/learning.js");
const S = require("../../../site/src/steps.js");
const readerPath = new URL("../../../site/src/reader.js", import.meta.url);
const R = existsSync(readerPath) ? require(readerPath.pathname) : {};
const G = await import("../../../site/scripts/verify-v12-browser.mjs");
const A = "c87c243fe6149fafb9296c32cd11dca0";
const m = (value) => ({ state: "measured", value, reasons: [] });
const p = (value) => ({ state: "partial", value, bound: "lower", reasons: ["log_truncated"] });

// Only the DOM operations used to construct a tree; no renderer logic lives here.
class Node {
  constructor(tag = "") { this.tagName = tag.toUpperCase(); this.children = []; this.dataset = {}; this.attributes = {}; this.listeners = {}; this.style = {}; this._text = ""; }
  set textContent(value) { this._text = String(value); this.children = []; }
  get textContent() { return this._text + this.children.map((c) => typeof c === "string" ? c : c.textContent).join(""); }
  append(...nodes) { this.children.push(...nodes); }
  appendChild(node) { this.append(node); return node; }
  replaceChildren(...nodes) { this._text = ""; this.children = [...nodes]; }
  setAttribute(key, value) { this.attributes[key] = String(value); }
  addEventListener(key, fn) { this.listeners[key] = fn; }
}
const document = { createElement: (tag) => new Node(tag), createTextNode: (text) => String(text) };
const nodes = (root) => [root, ...root.children.filter((n) => typeof n !== "string").flatMap(nodes)];
const by = (root, tag) => nodes(root).filter((n) => n.tagName === tag.toUpperCase());
const render = (method, doc, ...args) => {
  assert.equal(typeof R.createReader, "function", "the actual learning reader must exist");
  const host = new Node("div");
  R.createReader({ document })[method](host, doc, ...args);
  return host;
};

test("several task stories explain actual work, prerequisite Waiting, resumption and result without nested controls", () => {
  for (const job of ["a".repeat(32), "b".repeat(32)]) {
    const context = projection(job);
    if (job[0] === "b") {
      context.record.heading = "Publish a verified release";
      context.record.events[0].explanation = "Prepared the release and started its required build.";
      context.record.events[1].explanation = "Publication required a successful build.";
      context.record.events[1].reason = "The required build had not finished.";
      context.record.events[1].prerequisite = "Complete the required build.";
      context.record.events[1].resumption = "Publication resumed after the build passed.";
    }
    const root = render("context", context, { job });
    assert.match(root.textContent, /Waiting for a prerequisite/);
    assert.ok(root.textContent.includes(context.record.events[1].reason));
    assert.ok(root.textContent.includes(context.record.events[1].prerequisite));
    assert.ok(root.textContent.includes(context.record.events[1].resumption));
    assert.ok(root.textContent.includes(context.record.events.at(-1).explanation));
    assert.match(root.textContent, /not a measured waiting duration/i);
    assert.equal(by(root, "details").length, 0);
    assert.ok(by(root, "a").some((a) => a.href === `context/${job}.json`));
    assert.ok(by(root, "a").some((a) => a.href.includes(`/session/${context.record.sources[0].session}`)));
    assert.equal(R.taskIdentity({ id: job, context: { availability: "published", heading: context.record.heading, reason: null } }).title, context.record.heading);
  }
});

test("unavailable, withheld and malformed context cannot imply no work or no waiting", () => {
  for (const context of [null, { ...projection(), availability: "unavailable", reason: "source_changed", record: null, placements: [] },
    { ...projection(), availability: "withheld", reason: null, record: null, placements: [] }]) {
    const root = render("context", context, { job: "a".repeat(32) });
    assert.match(root.textContent, /not published|unavailable|withheld|changed/i);
    assert.doesNotMatch(root.textContent, /no work|no waiting|software update|connection worked/i);
    assert.equal(by(root, "details").length, 0);
  }
  const unsafe = projection(); unsafe.record.events[0].explanation = "Private path /Users/hidden";
  assert.doesNotMatch(render("context", unsafe, { job: "a".repeat(32) }).textContent, /hidden|software update/);
});

test("the task timeline distinguishes actual work from pauses without popup controls", () => {
  const map = {
    job: A,
    lead_window: { state: "measured", start_ms: 0, end_ms: 7200000 },
    bursts_state: m(null),
    bursts: [
      { start_ms: 0, end_ms: 60000, working_ms: m(1000), idle_by_waited_on_ms: { next_prompt: 59000 } },
      { start_ms: 7140000, end_ms: 7200000, working_ms: m(2000) },
    ],
    gaps: [{ start_ms: 60000, end_ms: 7140000, waited_on: "no_session" }],
    transitions: [{ offset_ms: 59000, to: "blocked" }],
    observations: [{ offset_ms: 7199000, status: "done" }],
  };
  const root = render("journey", map, { job: A });
  const facts = by(root, "dl")[0];
  assert.deepEqual(by(facts, "dd").map((node) => node.textContent), ["2h", "3s"]);
  const periods = nodes(root).filter((node) => node.className === "journey-part");
  assert.equal(periods.length, 3);
  assert.match(periods[0].textContent, /1s/);
  assert.match(periods[0].textContent, /59s/);
  assert.match(periods[1].textContent, /1h 58m/);
  assert.match(periods[2].textContent, /2s/);
  assert.match(root.textContent, /58s/);
  assert.match(root.textContent, /blocked/i);
  assert.match(root.textContent, /Delivered/);
  assert.equal(by(root, "button").length, 0);
  assert.doesNotMatch(root.textContent, /work burst|clock bounds|factory utilization|folded|capture boundary/i);
  assert.ok(root.textContent.split(/\s+/).length < 160, "the actual consumer must tell this story without paragraphs of definitions");
  const strip = nodes(root).find((n) => n.className === "journey-scale");
  assert.equal(strip.attributes["aria-hidden"], "true", "the list carries the same account without tiny interactive targets");
  assert.equal(strip.children.length, 3);
  assert.equal(strip.children[0].className, "journey-mixed", "a partially working minute must not be drawn as a full minute of work");
  assert.equal(strip.children[1].className, "journey-pause");
  assert.equal(strip.children[2].className, "journey-mixed");
  const comparison = by(root, "a").find((n) => n.textContent.includes("all recorded tasks"));
  assert.ok(comparison, "the same task remains followable in the full comparison population");
  assert.equal(comparison.href, `#/compare?return=%23%2Ftask%2F${A}`);
  assert.ok(!comparison.href.includes("task="), "do not filter the other tasks out");
})

test("the timeline keeps missing capture distinct from zero work and refuses conflicting windows", () => {
  const map = { job: A, lead_window: { state: "measured", start_ms: 0, end_ms: 60000 },
    bursts: [{ start_ms: 0, end_ms: 60000, working_ms: m(0) }], gaps: [] };
  const zero = render("journey", map, { job: A });
  assert.equal(by(by(zero, "dl")[0], "dd")[1].textContent, "0s");
  const missing = structuredClone(map); delete missing.bursts[0].working_ms;
  const unknown = render("journey", missing, { job: A });
  assert.equal(nodes(unknown).filter((node) => node.className === "journey-scale").length, 0);
  assert.doesNotMatch(unknown.textContent, /\b0s\b/);
  const conflict = render("journey", map, { job: A, row: { lead_time_ms: m(120000), working_ms: m(0) } });
  assert.match(conflict.textContent, /different|disagree/i);
  assert.equal(nodes(conflict).filter((node) => node.className === "journey-scale").length, 0);
  const wrongWork = render("journey", map, { job: A, row: { lead_time_ms: m(60000), working_ms: m(30000) } });
  assert.match(wrongWork.textContent, /different|disagree/i);
  assert.equal(nodes(wrongWork).filter((node) => node.className === "journey-scale").length, 0);
});

test("time covered and work figures retain partial bounds when the timeline is unavailable", () => {
  const root = render("journey", null, { job: A, row: {
    lead_time_ms: { state: "partial", value: 120000, bound: "lower", reasons: ["log_truncated"] },
    working_ms: { state: "partial", value: 1000, bound: null, bound_reason: "log_truncated", reasons: ["log_truncated"] },
  } });
  const figures = by(root, "dl")[0];
  assert.ok(figures, "available task figures remain readable when the timeline is missing");
  const values = by(figures, "dd").map((node) => node.textContent);
  assert.match(values[0], /at least/i);
  assert.match(values[0], /2/);
  assert.match(values[1], /higher or lower|direction.*known/i);
  assert.equal(nodes(root).filter((node) => node.className === "journey-scale").length, 0);
  assert.doesNotMatch(root.textContent, /\b0s\b/);
});

test("a partition never upgrades bounded or missing rollup work into exact work", () => {
  const map = { job: A, lead_window: m(null), bursts: [{ start_ms: 0, end_ms: 60000, working_ms: m(1000) }], gaps: [] };
  Object.assign(map.lead_window, { start_ms: 0, end_ms: 60000 });
  for (const [bound, value, expected] of [
    ["lower", 1000, /at least/i], ["upper", 1000, /at most/i],
    [null, 1000, /higher or lower/i], ["lower", 0, /none recorded/i],
  ]) {
    const copy = structuredClone(map); copy.bursts[0].working_ms = m(value);
    const root = render("journey", copy, { job: A, row: { lead_time_ms: m(60000),
      working_ms: { state: "partial", value, bound, bound_reason: "log_truncated", reasons: ["log_truncated"] } } });
    assert.match(by(by(root, "dl")[0], "dd")[1].textContent, expected);
    assert.equal(nodes(root).filter((node) => node.className === "journey-scale").length, 0);
    assert.equal(nodes(root).filter((node) => node.className === "journey-share").length, 0);
  }
  const exactWindow = render("journey", map, { job: A, row: { lead_time_ms: m(60000),
    working_ms: { state: "partial", value: 1000, bound: null, bound_reason: "bound_not_moved", reasons: ["card_dates_shorter_than_work"] } } });
  assert.equal(by(by(exactWindow, "dl")[0], "dd")[1].textContent, "1s");
  assert.equal(nodes(exactWindow).filter((node) => node.className === "journey-scale").length, 1);
  const boundedWindow = render("journey", map, { job: A, row: {
    lead_time_ms: { state: "partial", value: 60000, bound: "lower", reasons: ["card_dates_shorter_than_work"] },
    working_ms: m(1000), flow_efficiency: { state: "partial", value: 1 / 60, bound: "upper", reasons: ["card_dates_shorter_than_work"] },
  } });
  assert.equal(by(by(boundedWindow, "dl")[0], "dd")[0].textContent, "at least 1m");
  assert.match(nodes(boundedWindow).find((node) => node.className === "journey-share").textContent, /^at most 1\.7%/);
});

test("unknown-direction window or share withholds an exact-looking timeline", () => {
  const map = { job: A, lead_window: { state: "partial", start_ms: 0, end_ms: 60000, reasons: ["log_truncated"] },
    bursts: [{ start_ms: 0, end_ms: 60000, working_ms: m(30000) }], gaps: [] };
  for (const bound of ["unknown", null]) {
    const row = { lead_time_ms: { state: "partial", value: 60000, bound, bound_reason: "log_truncated", reasons: ["log_truncated"] },
      working_ms: m(30000), flow_efficiency: { state: "partial", value: .5, bound, bound_reason: "log_truncated", reasons: ["log_truncated"] } };
    const root = render("journey", map, { job: A, row });
    assert.match(by(by(root, "dl")[0], "dd")[0].textContent, /higher or lower/i);
    assert.equal(nodes(root).filter((node) => node.className === "journey-scale").length, 0);
    assert.equal(nodes(root).filter((node) => node.className === "journey-share").length, 0);
  }
});

test("a strict near-hundred share survives reader extraction and the actual gate", () => {
  const root = render("journey", { job: A, lead_window: { state: "partial", start_ms: 0, end_ms: 1000000 },
    bursts: [{ start_ms: 0, end_ms: 1000000, working_ms: m(999999) }], gaps: [] }, { job: A, row: {
    lead_time_ms: { state: "partial", value: 1000000, bound: "lower", reasons: ["card_dates_shorter_than_work"] },
    working_ms: m(999999), flow_efficiency: { state: "partial", value: .999999, bound: "upper", reasons: ["card_dates_shorter_than_work"] },
  } });
  const elements = nodes(root);
  const document = { querySelector: (selector) => selector.includes("journey-share") ? elements.find((n) => n.className === "journey-share") :
    selector.includes("journey-scale") ? elements.find((n) => n.className === "journey-scale") :
      elements.find((n) => n.dataset.figure === (/data-figure="([^"]+)"/.exec(selector) || [])[1] && n.dataset.figure),
  };
  const extract = new Function("document", `return (${G.taskShareFigures.toString()})();`);
  const actual = extract(document);
  assert.equal(actual.recorded.share, "under 100%");
  assert.deepEqual(G.assessShareEdges(actual), []);
});

test("the task journey withholds a complete-looking overview when capture cannot partition the clock", () => {
  const root = render("journey", { lead_window: { state: "unavailable" } });
  assert.match(root.textContent, /not recorded|incomplete/i);
  assert.equal(by(root, "button").length, 0);
  assert.doesNotMatch(root.textContent, /0s|0 periods/);
})

test("the full-population journey link explicitly bypasses inherited task filters", () => {
  const host = new Node("div")
  const reader = R.createReader({ document, setLocalHref: (link, href, opts) => {
    link.href = opts?.plain ? href : F.contextualRoute(href, `#/task/${A}?cause=waiting%3Anext_prompt`)
  } })
  reader.journey(host, { job: A, lead_window: { state: "measured", start_ms: 0, end_ms: 1000 },
    bursts: [{ start_ms: 0, end_ms: 1000, working_ms: m(1000) }], gaps: [] })
  const link = by(host, "a").find((n) => n.textContent === "Compare with all recorded tasks")
  assert.equal(link.href, `#/compare?return=%23%2Ftask%2F${A}`)
})

test("the_reader_refuses_foreign_task_evidence_before_it_can_change_the_followed_task", () => {
  const root = render("journey", { job: "foreign", lead_window: { state: "measured", start_ms: 0, end_ms: 1000 },
    bursts: [{ start_ms: 0, end_ms: 1000, working_ms: m(1000) }], gaps: [] }, { job: A })
  assert.match(root.textContent, /identity|different task/i)
  assert.equal(by(root, "button").length, 0)
  assert.equal(by(root, "a").length, 0)
})
function learning({ verdict = "too_few_jobs", status = "checked", partial = false, returns = [], failures = [], trend, by_week, capture, outcomes,
  comparison = { before: { jobs: 0, groups: 0, median: null }, after: { jobs: 20, groups: 9, median: 0 }, change: null, interval: null, direction: null } } = {}) {
  const checks = buildImprovementChecks({
    issues: [{ number: 53, url: "https://github.com/ourostack/factory/issues/53", state: "closed", body: "PRIVATE BODY" }],
    records: [],
    parseCard: () => ({ ok: true, card: { signal: "human_wait", job_class: "any", hypothesis: { measure: "human_wait", direction: "down" },
      plugin: "desk", version: status === "waiting_for_version" ? null : "3.2.0-alpha.108",
      countermeasure: "https://github.com/ourostack/desk/pull/65", evidence_jobs: [] } }),
    checkCard: () => status !== "checked" ? { status } : { status, verdict, state: partial ? "partial" : "measured",
      reasons: partial ? ["host_records_partly"] : [], jobs: 24, excluded: [{ reason: "open_job", jobs: 4 }], comparison },
  });
  return L.buildLearning({
    data: { schema: "factory-site/3", jobs: [{ id: A, lead_time_ms: p(400000) }], outcomes: { rework: { returns }, ...outcomes }, trend, capture_coverage: capture && { share: capture },
      kaizen_issues: [{ url: "https://github.com/ourostack/factory/issues/53", cause: "waiting:next_prompt",
        resolution: { url: "https://github.com/ourostack/desk/pull/65", merged: true } }] },
    causes: { schema: "desk.factory.rollups/1", basis: "job_hours", n: 1, N: 2, state: "partial", reasons: ["log_truncated"], bound: "lower",
      causes: [{ cause: "waiting:other_task", total_ms: 300000, jobs: [A], spans: [{ job: A, start_ms: 0, end_ms: 300000 }] },
        { cause: "waiting:next_prompt", total_ms: 33467, jobs: [A], spans: [{ job: A, start_ms: 238212, end_ms: 271679 }] }, ...failures] },
    history: { by_week, evidence: [{ job: A, timeline: { agents: [{ n: 0, parent: null, session: "abc" }, { n: 1, parent: 0, session: "abc" }],
      waits: [{ start_ms: 238212, end_ms: 271679, stop: null, why: "stopped_short", why_source: "evaluator", confidence: "medium", reasons: [] }] } }] },
    checks,
  });
}

test("new exact routes preserve safe return context without accepting arbitrary URLs", () => {
  assert.equal(F.parseRoute("#/time").view, "time");
  assert.equal(F.loadingView("#/time"), "time");
  assert.deepEqual(F.parseRoute("#/improvements/ourostack/factory/53"), { view: "act", improvement: "ourostack/factory#53" });
  assert.equal(F.stepOf("compare"), "time");
  assert.equal(F.stepOf("cause"), "time");
  assert.equal(F.stepOf("session"), "tasks");
  assert.equal(F.localDestination("#/improvements/ourostack/factory/53"), true);
  for (const path of ["#/time/anything", "#/improvements/a/b/0", "#/improvements/a/b/53/extra", "#/improvements/../../53", "https://evil.test", "#/improvements/%2f/b/53"]) {
    assert.equal(F.localDestination(path), false, path);
  }
  const back = "#/improvements/ourostack/factory/53";
  const href = F.routeWithContext(`#/task/${A}`, { cause: "waiting:next_prompt", return: back });
  assert.equal(F.navigationContext(href).return, back);
  assert.equal(F.navigationContext(F.contextualRoute("#/time", href)).return, back);
  assert.equal(F.routeContext("return=https%3A%2F%2Fevil.test").return, undefined);
});

test("overview leads with the published finding, a material limit and an actual next destination", () => {
  const doc = learning(), root = render("overview", doc);
  const conclusion = nodes(root).find((n) => n.dataset.role === "conclusion");
  const caveat = nodes(root).find((n) => n.dataset.role === "caveat");
  const next = by(root, "a").find((n) => n.className === "reader-next");
  assert.match(conclusion.textContent, /Recorded work on other tasks/);
  assert.match(conclusion.textContent, /at least 5 minutes/);
  assert.match(caveat.textContent, /not.*waste|not.*saving/i);
  assert.equal(next.href, "#/time");
  assert.ok(root.children.indexOf(next) < root.children.findIndex((n) => n.tagName === "SECTION"), "next destination is before history/diagnostic inventories");
  assert.match(root.textContent, /inconclusive/i);
  assert.match(root.textContent, /monitoring.*not|not.*all.clear/i);
  assert.match(root.textContent, /task mix|comparable/i);
});

// Every figure the two pages could draw, each made partial where the contract allows it, so a new
// figure is covered as soon as it's published. Each has its own reason, so no figure's note can stand
// for another's.
const CODES = Object.keys(F.reasonTable()).filter((code, _, all) => {
  const core = (c) => F.reasonCore(c).toLowerCase();
  return all.every((other) => other === code || !core(other).includes(core(code)));
});
function everythingPartial() {
  const B = "b".repeat(32);
  const jobs = [A, B].map((job) => ({ job, status: m("done"), lead_time_ms: m(400000), working_ms: m(200000), idle_ms: m(200000) }));
  const by_week = buildByWeek({ stackup: { jobs }, tasks: { jobs: [] },
    finishDates: new Map([[A, { ...m("2026-09-22"), basis: "desk_transition" }], [B, { ...m("2026-09-29"), basis: "desk_transition" }]]) });
  const per = (value) => ({ ...m(value), kind: "rollup", n: 5, N: 5, of: "accepted outcomes", out_of_scope: 0 });
  const doc = learning({ partial: true, verdict: "confirmed", by_week, capture: m(0.5),
    outcomes: { signoff: { jobs: m(9), accepted: m(5) }, attention: { headline: per(60000), turns_per_accepted: per(2) } },
    comparison: { before: { jobs: 10, groups: 6, median: 900000 }, after: { jobs: 10, groups: 6, median: 300000 }, change: -600000, interval: [-700000, -500000], direction: "down" },
    trend: ["3.2.1", "mixed"].map((version) => ({ version, jobs: m(9), accepted: m(5), sent_back: m(1), first_pass_yield: m(0.8),
      attention: per(60000), flow_efficiency: m(0.5) })) });
  assert.ok(L.validateLearning(doc).ok);
  let n = 0;
  const kept = [];
  const visit = (value, path = "") => {
    if (!value || typeof value !== "object") return;
    if (typeof value.state === "string" && Array.isArray(value.reasons) && !("low" in value)) {
      if (value.state === "partial") return;
      const was = { ...value };
      if (was.state === "unavailable") value.value = 1;
      Object.assign(value, { state: "partial", bound: "lower", reasons: [CODES[n++ % CODES.length]] });
      if (!L.validateLearning(doc).ok) { for (const k of Object.keys(value)) delete value[k]; Object.assign(value, was); kept.push(path); }
      return;
    }
    for (const [key, v] of Object.entries(value)) visit(v, `${path}.${key}`);
  };
  visit(doc);

  // The contract never lets these be partial. Anything else here is a figure the tests below would miss.
  assert.deepEqual([...new Set(kept.map((path) => path.replace(/\.\d+/g, "")))],
    [".behaviors.duration", ".evolution.weeks.rows.production_ms", ".evolution.weeks.tasks.finish_date"]);
  for (const w of doc.evolution.weeks.rows) { w.population.n = 0; w.partial_tasks = w.population.N; }
  assert.ok(L.validateLearning(doc).ok);
  return doc;
}
// The markers of partial figures in one section or disclosure, and the notes there: not those of a
// section or disclosure inside it, which has its own.
function partialGroups(root) {
  const groups = [];
  const visit = (node, group) => {
    if (typeof node === "string" ? /\((?:partial|unverified)\b|\d partial\b/.test(node) : node.className === "num-flag") {
      group.marked.push({ text: typeof node === "string" ? node : node.textContent, reason: node.title });
    }
    if (typeof node === "string") return;
    if (node.className === "partial-note") { group.notes.push(node.textContent.toLowerCase()); return; }
    if (["SECTION", "DETAILS"].includes(node.tagName)) {
      const title = node.children.find((n) => ["H2", "H3", "SUMMARY"].includes(n.tagName));
      groups.push(group = { title: title?.textContent, marked: [], notes: [] });
    }
    if (node._text) visit(node._text, group);
    node.children.forEach((n) => visit(n, group));
  };
  groups.push({ title: "the page itself", marked: [], notes: [] });
  visit(root, groups[0]);
  return groups.filter((g) => g.marked.length || g.notes.length);
}

for (const [page, titles] of [
  ["overview", ["the page itself", "Inspect all finish weeks and their samples", "2026-W39 · contributing tasks", "2026-W40 · contributing tasks",
    "All 2 captured release groups · inspect tradeoffs", "What these populations cover"]],
  ["improvements", ["Observed problem and related work", "Current check: sample and measured change"]],
]) {
  test(`${page} says why in plain view, once, wherever anything is marked partial`, () => {
    const doc = everythingPartial(), root = render(page, doc, [], page === "improvements" ? doc.improvements.rows[0].ref : undefined);
    const groups = partialGroups(root);
    assert.deepEqual(groups.map((g) => g.title), titles);
    for (const { title, marked, notes } of groups) {
      assert.ok(marked.length, `${title}: a note with nothing marked partial`);
      assert.equal(notes.length, 1, `${title}: ${marked.map((x) => x.text).join(", ")} need one note`);
      for (const { reason } of marked) if (reason) assert.ok(notes[0].includes(reason.toLowerCase().replace(/, so .*$/, "")), `${title} doesn't say: ${reason}`);
      const times = CODES.map((code) => notes[0].split(F.reasonCore(code).toLowerCase()).length - 1).filter(Boolean);
      assert.ok(times.every((t) => t === 1), `${title} repeats a reason`);
      // A figure written in a sentence has no reason of its own to look for, so count them: a week's
      // count of partial tasks isn't a figure, and the contract gives
      // all of a check's figures one reason (the next test names those written as text).
      const figures = title.startsWith("Current check") ? 1 : marked.filter((x) => !/\d partial\b/.test(x.text)).length;
      assert.equal(times.length, figures, `${title} explains ${times.length} of ${figures} figures`);
    }
    assert.equal(nodes(root).filter((n) => n.className === "sr-only").length, 0, "a reason in view isn't read out again from hidden text");
  });
}

test("the change and its interval say what makes them partial and that their direction isn't known", () => {
  const doc = everythingPartial(), root = render("improvements", doc, [], doc.improvements.rows[0].ref);
  const note = partialGroups(root).find((g) => g.title.startsWith("Current check")).notes[0];
  assert.ok(note.includes(F.reasonCore("host_records_partly").toLowerCase()));
  assert.match(note, /higher or lower isn't known\. this applies to: change; 95% bootstrap interval\./);
});

test("a long table's note comes before it, and names weeks that share a reason together", () => {
  const doc = everythingPartial();
  for (const w of doc.evolution.weeks.rows) { w.working_ms.reasons = ["partial"]; w.idle_ms.reasons = ["partial"]; w.flow_efficiency.median.reasons = ["log_truncated"]; }
  const root = render("overview", doc);
  for (const title of ["Inspect all finish weeks and their samples", "All 2 captured release groups · inspect tradeoffs"]) {
    const { children } = by(root, "details").find((d) => d.children[0].textContent === title);
    const note = children.findIndex((n) => n.className === "partial-note");
    assert.ok(note > 0 && note < children.findIndex((n) => by(n, "table").length), title);
  }
  assert.match(partialGroups(root).find((g) => g.title.startsWith("Inspect all")).notes[0], /this applies to every partial figure here except: working share: 2026-w39, 2026-w40\./);
  assert.match(partialGroups(root).find((g) => g.title.startsWith("Inspect all")).notes[0], /this applies to: working share: 2026-w39, 2026-w40\./);
  doc.evolution.weeks.rows[0].working_ms.reasons = ["cancelled"]; doc.evolution.weeks.rows[0].idle_ms.reasons = ["cancelled"];
  assert.match(partialGroups(render("overview", doc)).find((g) => g.title.startsWith("Inspect all")).notes[0], /this applies to: working and interruptions: 2026-w39\./);
});

test("nothing marked partial leaves no note, and a week's count of partial tasks is explained on its own", () => {
  const doc = everythingPartial();
  const measure = (value) => {
    if (!value || typeof value !== "object") return;
    if (value.state === "partial" && "value" in value) { value.state = "measured"; value.reasons = []; delete value.bound; delete value.bound_reason; }
    else Object.values(value).forEach(measure);
  };
  measure(doc.scope); measure(doc.findings); measure(doc.evolution);
  assert.ok(L.validateLearning(doc).ok);
  const groups = partialGroups(render("overview", doc));
  assert.deepEqual(groups.map((g) => g.title), ["Inspect all finish weeks and their samples"]);
  assert.match(groups[0].notes[0], /a task counts as partial when its finish day isn't exact/);
  for (const w of doc.evolution.weeks.rows) { w.population.n = w.population.N; w.partial_tasks = 0; }
  const none = render("overview", doc);
  assert.equal(nodes(none).filter((n) => n.className === "partial-note").length, 0);
});

test("missing or malformed learning withholds only the learning view, never claims a healthy empty factory", () => {
  const root = render("overview", L.buildLearning({}));
  assert.match(root.textContent, /does not yet establish/);
  assert.doesNotMatch(root.textContent, /0 tasks|no problems|all clear/i);
  const invalid = learning(); invalid.overview.href = "https://evil.test";
  assert.throws(() => render("time", invalid), /learning.*invalid/i);
});

test("Time & waste says why figures are partial once, and a time before the start without a minus sign", () => {
  const doc = learning();
  const sentence = F.reasonCore("card_dates_shorter_than_work"), none = { state: "unavailable", reasons: ["not_labeled"] };
  const part = { state: "partial", value: 1000, reasons: ["card_dates_shorter_than_work"], bound: "lower" };
  doc.evolution.weeks = { state: "available", basis: "by_finish_week", week_basis: "iso_week_utc_monday_start",
    tasks: [{ job: A, finish_date: { state: "measured", value: "2026-09-22", basis: "desk_card_updated", reasons: [] }, flow_efficiency: none, lead_time_ms: part, working_ms: part }],
    unplaced: { n: 0, jobs: [], reasons: [] },
    rows: [{ week: "2026-W39", starts_on: "2026-09-21", population: { n: 0, N: 1, of: "finished_tasks_in_week" }, jobs: [A], partial_tasks: 1,
      date_counts: { measured: 1, before: 0, after: 0, unknown: 0 }, unsplit: { n: 0, reasons: [] }, lead_ms: part, working_ms: part, idle_ms: part,
      production_ms: none, by_class_ms: {}, by_waste_ms: {}, idle_by_waited_on_ms: {}, agents_working_unlabeled_ms: part, not_labeled_ms: part,
      flow_efficiency: { median: none, n: 0, N: 1 } }] };
  assert.ok(L.validateLearning(doc).ok);
  const text = render("time", doc).textContent.toLowerCase();
  assert.equal(text.split(sentence.toLowerCase()).length - 1, 1);
  assert.match(text, /this applies to every partial figure here/);
  const early = learning();
  early.findings[0].examples[0].start_ms = -447036;
  assert.ok(L.validateLearning(early).ok);
  assert.match(render("time", early).textContent, /[^−]7 minutes 27 seconds before task origin/);
});

test("Time & waste gives every partial finding and recurring count one shared, visible reason", () => {
  const part = { state: "partial", value: 2, reasons: ["card_dates_shorter_than_work"], bound: "lower" };
  const doc = learning({ returns: ["in_task", "at_review"].map((caught) => ({ caught, total: part,
    by_reason: { agent_error: part, changed_ask: m(0), new_information: m(0), external: m(0) } })) });
  const cut = F.reasonCore("log_truncated").toLowerCase(), missing = F.reasonCore("card_dates_shorter_than_work").toLowerCase();
  assert.ok(L.validateLearning(doc).ok);
  const root = render("time", doc), text = root.textContent.toLowerCase();
  assert.ok(doc.findings.length > 1);
  assert.equal(text.split(cut).length - 1, 1);
  assert.equal(text.split(missing).length - 1, 1);
  assert.equal(nodes(root).filter((n) => n.className === "partial-note").length, 2);
});

test("reasons for the same partial figures share a line, and a long list is told by its exceptions", () => {
  const doc = learning({ failures: [{ cause: "waiting:tool_failure", total_ms: 1000, jobs: [A], spans: [{ job: A, start_ms: 0, end_ms: 1000 }] }] });
  for (const f of doc.findings) f.figure = { ...f.figure, state: "partial", bound: "lower",
    reasons: f.id === "waiting:next_prompt" ? ["log_truncated"] : ["cancelled", "open_job"] };
  assert.ok(L.validateLearning(doc).ok);
  const note = nodes(render("time", doc)).find((n) => n.className === "partial-note"), lines = by(note, "li").map((n) => n.textContent);
  assert.equal(lines.length, 2);
  assert.match(lines[0], /cancelled\..*still open\. These apply to every partial figure here except: Stops awaiting the next prompt\.$/);
  assert.match(lines[1], /cut short\. This applies to: Stops awaiting the next prompt\.$/);
});

test("a task named like another's title after its lead-in keeps its own reason", () => {
  for (const names of [["Public reference: Fix login", "Fix login"], ["Fix login", "Public reference: Fix login"]]) {
    const doc = everythingPartial(), jobs = doc.evolution.weeks.tasks;
    const host = new Node("div"), labels = [...names, "Other", "Another", "A third"];
    const week = doc.evolution.weeks.rows[0], ids = labels.map((_, i) => String(i + 1).repeat(32));
    doc.evolution.weeks.tasks = [...ids.map((job, i) => ({ ...jobs[0], job, lead_time_ms: { ...jobs[0].lead_time_ms, reasons: [i < 2 ? "log_truncated" : "session_open"] } })), jobs[1]];
    week.jobs = ids; week.population.N = week.partial_tasks = week.date_counts.measured = ids.length; week.flow_efficiency.N = ids.length;
    const check = L.validateLearning(doc); assert.ok(check.ok, JSON.stringify(check));
    R.createReader({ document, taskLabel: (id) => labels[ids.indexOf(id)] ?? "Elsewhere" }).overview(host, doc, []);
    const { notes } = partialGroups(host).find((g) => g.title === "2026-W39 · contributing tasks");
    assert.match(notes[0], /cut short\. this applies to: (public reference: fix login; fix login|fix login; public reference: fix login)\./);
  }
});

test("figures that share a lead-in are named after it once", () => {
  const cause = (cause) => ({ cause, total_ms: 1000, jobs: [A], spans: [{ job: A, start_ms: 0, end_ms: 1000 }] });
  const doc = learning({ failures: ["waiting:next_prompt:question", "waiting:next_prompt:decision", "waiting:tool_failure", "waiting:no_session"].map(cause) });
  const stops = doc.findings.filter((f) => f.title.startsWith("Reported stop classification: "));
  assert.equal(stops.length, 2);
  for (const f of doc.findings) f.figure = { ...f.figure, state: "partial", bound: "lower", reasons: stops.includes(f) ? ["cancelled"] : ["log_truncated"] };
  assert.ok(L.validateLearning(doc).ok);
  const note = nodes(render("time", doc)).find((n) => n.className === "partial-note");
  const line = by(note, "li").map((n) => n.textContent).find((t) => /cancelled/.test(t));
  assert.equal(line.split("Reported stop classification").length - 1, 1);
  for (const f of stops) assert.ok(line.includes(f.title.split(": ")[1]), line);
});

test("unavailable and truncated issue collections cannot read as complete empty improvement lists", () => {
  for (const [verification, truncated, expected] of [
    ["unavailable", false, /improvement evidence.*unavailable|could not.*read.*improvement/i],
    ["verified", true, /first page.*more.*may exist/i],
  ]) {
    const checks = buildImprovementChecks({ issues: { verification, truncated, issues: [] }, records: [],
      parseCard: () => ({ ok: false, errors: [{ code: "no_block" }] }), checkCard: () => null });
    const doc = L.buildLearning({ data: { schema: "factory-site/3", jobs: [] }, checks });
    const root = render("improvements", doc, []);
    assert.match(root.textContent, expected);
    assert.doesNotMatch(root.textContent, /No published card is in this state/);
  }
});

test("each historical median shows its own sample rather than the readable-task denominator", () => {
  const by_week = buildByWeek({ stackup: { jobs: [{ job: A, status: m("done"), lead_time_ms: m(100), working_ms: m(50), idle_ms: m(50) }] },
    tasks: { jobs: [] }, finishDates: new Map([[A, { ...m("2026-09-22"), basis: "desk_transition" }]]) });
  const doc = L.buildLearning({ data: { schema: "factory-site/3", jobs: [{ id: A, lead_time_ms: m(100) }] }, history: { by_week } });
  const week = doc.evolution.weeks.rows[0];
  week.population.n = 0;
  week.flow_efficiency = { median: m(0.5), n: 1, N: 1 };
  assert.equal(L.validateLearning(doc).ok, true);
  const root = render("overview", doc);
  assert.match(root.textContent, /1 of 1 tasks support this median/);
  assert.ok(by(root, "details").some((d) => d.children[0].textContent === "Inspect all finish weeks and their samples" && by(d, "table").length),
    "complete history is available on demand rather than an inventory on arrival");
});

test("one scoped alarm exposes the blocked operation and recovery, not speculative task-data or private-ownership claims", () => {
  assert.equal(typeof R.materialWarning, "function");
  assert.equal(R.materialWarning({ alarms: [] }), null);
  const warning = R.materialWarning({ alarms: [{ key: "loop:loop_alarms_open", owner: null }] });
  assert.match(warning.effect, /improvement system/i);
  assert.doesNotMatch(warning.effect, /capture.*stale|nobody|ownership|recommendations.*stale/i);
  const specific = R.materialWarning({ alarms: [{ key: "loop:annotation_refresh", reason: "resource_unrecoverable", owner: null }] });
  assert.match(specific.effect, /improvement.*refresh|annotation.*refresh/i);
  assert.match(specific.effect, /retained writer state/i);
  assert.match(specific.action, /recover|recovery/i);
  assert.equal(specific.href, "#/store");
  const capture = R.materialWarning({ alarms: [{ key: "loop:annotation_refresh" }, { key: "capture:claude-code" }] });
  assert.match(capture.effect, /capture/i, "an actual task-data warning takes priority over unrelated automation");
  const html = readFileSync(new URL("../../../site/src/evidence.html", import.meta.url), "utf8");
  assert.doesNotMatch(html, /id="material-warning"/, "do not repeat the same warning in a second header row");
  const app = readFileSync(new URL("../../../site/src/app.js", import.meta.url), "utf8");
  assert.doesNotMatch(app.slice(app.indexOf("function renderStatusLine"), app.indexOf("// A headline figure")), /el\("details"|public ownership incomplete|Impact and repair/);
});

test("a direction-unknown partial finding is never an exact number in the opening conclusion", () => {
  const doc = learning();
  doc.findings[0].figure.bound = "unknown";
  const root = render("overview", doc);
  const conclusion = nodes(root).find((n) => n.dataset.role === "conclusion");
  assert.match(conclusion.textContent, /partial.*could be higher or lower/i);
  assert.doesNotMatch(conclusion.textContent, /at least|at most/);
});

test("Time and waste puts observations and behavior evidence before optional analysis", () => {
  const root = render("time", learning());
  assert.match(root.textContent, /not automatically.*waste|not.*proven.*waste/i);
  assert.match(root.textContent, /production.*unavailable|production.*not available/i);
  assert.ok(by(root, "a").some((n) => n.href === "#/compare?mode=production"));
  assert.ok(by(root, "a").some((n) => n.href === "#/compare"));
  assert.equal(by(root, "input").filter((n) => n.type === "checkbox").length, 0);
  assert.ok(by(root, "a").some((n) => n.href.includes(`/task/${A}`)));
  assert.match(root.textContent, /coordination.*unavailable|coordination.*not recorded/i);
  assert.match(root.textContent, /Host observation: not recorded/);
  assert.match(root.textContent, /Judgment: stopped short.*evaluator.*medium/i);
  assert.doesNotMatch(root.textContent, /Host observation:.*end.turn/);
});

test("a completed inconclusive check is a result and merge and closure remain independent", () => {
  const root = render("improvements", learning(), []);
  const headings = by(root, "h2").map((n) => n.textContent);
  assert.deepEqual(headings, ["Results available", "Awaiting a result", "Investigating or changing the process"]);
  const result = nodes(root).find((n) => n.dataset.ref === "ourostack/factory#53");
  assert.match(result.textContent, /Inconclusive/);
  assert.match(result.textContent, /baseline.*missing|no baseline/i);
  assert.match(result.textContent, /20 tasks.*9 independent groups/);
  assert.match(result.textContent, /closed.*not.*effect|closure.*independent/i);
  assert.match(result.textContent, /merged.*not.*effect/i);
  assert.ok(by(result, "a").some((n) => n.href === "#/improvements/ourostack/factory/53"));
});

test("awaiting version has no completed-result claim; detail exposes the actual check, exclusions and links", () => {
  const doc = learning({ status: "waiting_for_version" });
  const root = render("improvements", doc, []);
  const awaiting = nodes(root).find((n) => n.dataset.section === "awaiting_result");
  assert.match(awaiting.textContent, /version.*not.*recorded|version.*not.*published/i);
  assert.doesNotMatch(awaiting.textContent, /check completed/i);
  const detail = render("improvements", learning({ partial: true }), [], "ourostack/factory#53");
  assert.match(detail.textContent, /original.*trigger.*not.*published/i);
  assert.match(detail.textContent, /3\.2\.0-alpha\.108/);
  assert.match(detail.textContent, /open.*4|4.*open/i);
  assert.match(detail.textContent, /partial/i);
  assert.match(detail.textContent, /95%|95 percent/);
  assert.match(detail.textContent, /retain.*revise.*not.*published|decision.*not.*published/i);
  assert.ok(by(detail, "a").some((n) => n.href.startsWith("#/causes/waiting:next_prompt")));
  assert.ok(by(detail, "a").some((n) => n.href.includes(`/task/${A}`) && F.navigationContext(n.href).return === "#/improvements/ourostack/factory/53"));
});

test("measured improvement directions retain signed changes and do not claim causal effects", () => {
  for (const [verdict, after, interval, direction, label] of [
    ["confirmed", 800, [-250, -150], "down", "Better on the chosen measure"],
    ["not_confirmed", 1200, [150, 250], "up", "Worse on the chosen measure"],
    ["no_clear_change", 1000, [-50, 50], null, "No detected change"],
  ]) {
    const checks = buildImprovementChecks({
      issues: [{ number: 53, url: "https://github.com/ourostack/factory/issues/53", state: "closed", body: "" }],
      records: [],
      parseCard: () => ({ ok: true, card: { signal: "human_wait", job_class: "any",
        hypothesis: { measure: "human_wait", direction: "down" }, plugin: "desk", version: "3.2.0-alpha.108",
        countermeasure: "https://github.com/ourostack/desk/pull/65", evidence_jobs: [] } }),
      checkCard: () => ({ status: "checked", verdict, state: "measured", reasons: [], jobs: 20, excluded: [],
        comparison: { before: { jobs: 10, groups: 6, median: 1000 }, after: { jobs: 10, groups: 6, median: after },
          change: after - 1000, interval, direction } }),
    });
    const projection = L.buildLearning({ data: { schema: "factory-site/3", jobs: [] }, checks });
    const root = render("improvements", projection, [], "ourostack/factory#53");
    assert.match(root.textContent, new RegExp(label));
    assert.match(root.textContent, /before\/after association, not a causal effect/);
    assert.match(root.textContent, /10 tasks; 6 independent groups/);
    if (direction === "down") assert.match(root.textContent, /−200 milliseconds/);
    assert.doesNotMatch(root.textContent, /effect proved|caused an improvement/i);
  }
});

test("task naming never turns public pull-request titles into requested outcomes", () => {
  assert.equal(typeof R.taskIdentity, "function");
  const job = { id: A, name: "A public PR title", more_prs: m(4), pull_requests: [{ url: "https://github.com/ourostack/desk/pull/65" }] };
  const identity = R.taskIdentity(job, {});
  assert.equal(identity.title, "Public reference: A public PR title");
  assert.match(identity.basis, /requested outcome.*not published/i);
  assert.equal(identity.reference, "A public PR title");
  assert.doesNotMatch(identity.title, /and 4 more/);
  assert.equal(R.taskIdentity(job, { [A]: { title: "Authorized local request" } }).title, "Authorized local request");
});

test("legacy issue summaries do not contradict a current completed check or confuse merge with effect", () => {
  const doc = learning();
  const rows = S.actRows([{ url: "https://github.com/ourostack/factory/issues/53", issue_state: "closed",
    resolution: { url: "https://github.com/ourostack/desk/pull/65", merged: true } }], null, undefined, doc.improvements.rows);
  assert.match(rows[0].check, /inconclusive/i);
  assert.doesNotMatch(S.actSummary(rows), /none.*checked|not enough labeled/i);
  assert.doesNotMatch(S.takenOnWords(S.causeIssues(rows, "waiting:next_prompt")), /not yet checked/);
  const reviewStatus = S.improvementStatus({ queue: { schema: "factory-improvements/1", state: "not_reviewed", rows: [] }, issues: 1, issuesVerified: true, placement: "details" });
  assert.doesNotMatch(reviewStatus, /Problems in hand|listed below/);
  assert.match(reviewStatus, /above/);
  const app = readFileSync(new URL("../../../site/src/app.js", import.meta.url), "utf8");
  assert.doesNotMatch(app, /merged, not yet checked/, "every live cause and issue route must defer to the actual current check");
});

test("primary HTML exposes four direct destinations and loads the learning reader in dependency order", () => {
  const html = readFileSync(new URL("../../../site/src/evidence.html", import.meta.url), "utf8");
  const nav = html.slice(html.indexOf('<nav class="steps"'), html.indexOf("</nav>"));
  assert.deepEqual([...nav.matchAll(/href="([^"]+)"/g)].map((m) => m[1]), ["#/", "#/time", "#/improvements", "#/tasks"]);
  assert.match(html, /data-step="store" href="#\/store">Data health/);
  assert.ok(html.indexOf('src="format.js"') < html.indexOf('src="learning.js"'));
  assert.ok(html.indexOf('src="learning.js"') < html.indexOf('src="reader.js"'));
  assert.ok(html.indexOf('src="reader.js"') < html.indexOf('src="app.js"'));
  assert.doesNotMatch(html, /Step [1-4] of 4|none has been checked|none.*checked yet/);
});
