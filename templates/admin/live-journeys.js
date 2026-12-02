/* the admin · Journeys. The board (journeys.js) reads JUsage.usage(flow, {days}) for every count, JUsage.peopleAt
   for who reached a screen, and JPeople.roster for the People tab. The design built all three from an invented world; here
   each is the API's: GET /admin/journeys (the three windows, read with the page) and GET /admin/journeys/:flow/people
   (read when a screen or the People tab is opened). A screen the API says it cannot measure has null figures, and the board
   says "not measured": there is no zero and no time that was not measured. Runs after journey-user.js, before journeys.js. */
(function () {
  "use strict";
  var V3 = window.V3LIVE, U = window.JUsage, J = window.JPeople, F = window.FLOWS;
  var P = V3.page || {};
  var L = (V3.journeys = { windows: P.windows || {}, people: {}, journeys: {} });
  var MIN = 6e4;
  var NO = "Not measured";

  var report = function (days) { var w = L.windows[days]; return w && w.ok ? w : null; };
  /** Why a window has no figures: the API said so, or the read failed. */
  L.reason = function (days) {
    var w = L.windows[days];
    if (w && w.ok === false) return w.reason || "The event log could not be read.";
    if (!w) return "The report could not be read.";
    return null;
  };
  var apiFlow = function (fid, days) { var r = report(days); return r ? r.flows.filter(function (f) { return f.id === fid; })[0] || null : null; };
  var minutes = function (ms) { return ms == null ? null : ms / MIN; };

  /** One flow's usage in the shape the board draws. Every figure the API could not measure stays null. */
  function usage(fid, opt) {
    opt = opt || {};
    var days = [7, 30, 90].indexOf(+opt.days) >= 0 ? +opt.days : 30;
    var f = F.journeys[fid];
    var a = apiFlow(fid, days);
    var byId = {};
    (a ? a.steps : []).forEach(function (s) { byId[s.id] = s; });
    var main = a && a.path ? a.path.slice() : [];
    var end = a && a.end ? a.end : main.length ? main[main.length - 1] : f.start;
    var st = {}, edges = [];
    f.states.forEach(function (s) {
      var x = byId[s.id];
      var measured = !!(x && x.measured);
      st[s.id] = {
        id: s.id, measured: measured, source: x ? x.source : null,
        why: !a ? L.reason(days) || (f.side === "admin" ? "What an admin does is not in the event log." : NO) : x && !x.measured ? x.why || NO : null,
        reached: measured ? x.reached : null, share: measured ? x.share : null,
        came: 0, back: 0, startHere: 0, out: {}, inFrom: {}, elsewhere: 0,
        terminal: !!a && s.id === end && main.length > 1,
        stopped: null, finished: null,
        med: measured ? minutes(x.medMs) : null, medFrom: measured && x.medMs != null ? x.from : null,
        err: measured && x.errors ? { kind: "error", n: x.errors, what: "raised an error" } : null,
      };
      if (measured) {
        if (s.id === main[0]) st[s.id].startHere = x.reached;
        if (x.next) { st[s.id].out[x.next] = x.wentOn; st[s.id].stopped = x.stopped; }
        else if (st[s.id].terminal) st[s.id].stopped = x.reached; // "finished here"
      }
    });
    main.forEach(function (id, i) {
      if (i && st[id].measured && st[main[i - 1]].measured) st[id].inFrom[main[i - 1]] = st[main[i - 1]].out[id] || 0;
    });
    // the arrows the design drew, with a count only where both ends are measured path screens one step apart
    f.edges.forEach(function (e, i) {
      if (f.edges.findIndex(function (y) { return y.from === e.from && y.to === e.to; }) !== i) return;
      var pi = main.indexOf(e.from), onPath = pi >= 0 && main[pi + 1] === e.to;
      if (!onPath) return; // any other arrow is not counted: it is left out, not drawn as zero
      var x = byId[e.to];
      edges.push({ from: e.from, to: e.to, d: e.d, n: st[e.from].out[e.to] || 0, med: x ? minutes(x.medMs) : null, loop: false });
    });
    var big = a && a.biggest ? { id: a.biggest.id, n: a.biggest.stopped, rate: a.biggest.rate } : null;
    return {
      fid: fid, days: days, seg: {}, prev: false, unit: f.side === "user" ? "people" : "runs",
      measured: !!a && a.measured, why: a ? a.why : L.reason(days) || "What an admin does is not in the event log.",
      starters: a ? a.starters : null, st: st, edges: edges, main: main, end: end,
      finished: a ? a.finished : null, conv: a ? a.conv : null, medTotal: a ? minutes(a.medTotalMs) : null,
      biggest: big, elsewhere: [], elsewhereTotal: 0, errors: a ? a.errors : null, spark: [],
    };
  }

  // ── who reached a screen ────────────────────────────────────────────────────────────────────────
  var key = function (fid, sid, days) { return fid + "|" + sid + "|" + days; };
  var planWord = function (p) { return p.status === "none" || !p.plan ? "none" : p.plan.charAt(0).toUpperCase() + p.plan.slice(1); };
  var STATUS = { member: "Member", paused: "Paused", lapsed: "Lapsed", none: "Not paid" };
  function personOf(p) {
    var who = { id: p.id, name: p.name || p.email || "A user", email: p.email || "", photo: null, school: p.school || "No school yet", mb: p.exam || "—", plan: planWord(p), status: p.status };
    U.byPerson[p.id] = who;
    return who;
  }
  function ask(fid, sid, days, cursor) {
    var k = key(fid, sid, days), c = L.people[k] || (L.people[k] = { state: "loading", rows: [], total: 0, anonymous: 0, cursor: null, reason: null });
    c.state = "loading";
    var path = "/admin/journeys/" + encodeURIComponent(fid) + "/people?days=" + days + "&step=" + encodeURIComponent(sid) + (cursor ? "&cursor=" + encodeURIComponent(cursor) : "");
    return V3.get(path).then(function (r) {
      var d = r.data;
      if (!r.ok || !d) { c.state = "error"; c.reason = r.message || "The list could not be read."; }
      else if (d.ok === false) { c.state = "error"; c.reason = d.reason; }
      else {
        c.state = "ok"; c.total = d.total; c.anonymous = d.anonymous; c.cursor = d.cursor || null;
        d.people.forEach(function (p) { c.rows.push({ who: personOf(p), at: p.at, outcome: p.outcome || "on", to: p.outcome === "on" ? d.next : null, scripted: false, status: p.status }); });
      }
      document.dispatchEvent(new CustomEvent("v3:people", { detail: { fid: fid, sid: sid, days: days } }));
    });
  }
  /** The people who reached a screen, newest first: what has been read so far (the first page starts reading). */
  function peopleAt(fid, sid, opt) {
    var days = [7, 30, 90].indexOf(+(opt && opt.days)) >= 0 ? +opt.days : 30;
    var a = apiFlow(fid, days), s = a && a.steps.filter(function (x) { return x.id === sid; })[0];
    if (!s || !s.measured) return [];
    var c = L.people[key(fid, sid, days)];
    if (!c) { ask(fid, sid, days, null); return []; }
    return c.rows;
  }
  /** What the list says when it has no rows: reading, not measured, an error, or really nobody. */
  L.peopleNote = function (fid, sid, days) {
    var a = apiFlow(fid, days), s = a && a.steps.filter(function (x) { return x.id === sid; })[0];
    if (!a) return L.reason(days) || "Not measured: what an admin does is not in the event log.";
    if (!s || !s.measured) return "Not measured: " + (s && s.why ? s.why : "no event or record says who reached this screen.");
    var c = L.people[key(fid, sid, days)];
    if (!c || c.state === "loading") return "Reading who reached it…";
    if (c.state === "error") return "Couldn't read the list: " + c.reason;
    return c.anonymous ? c.anonymous + " visitor" + (c.anonymous === 1 ? "" : "s") + " reached it before signing in, and are not named." : "Nobody reached it in this period.";
  };
  L.peopleState = function (fid, sid, days) { return L.people[key(fid, sid, days)] || null; };
  L.more = function (fid, sid, days) { var c = L.peopleState(fid, sid, days); if (c && c.cursor && c.state === "ok") return ask(fid, sid, days, c.cursor); return null; };

  // ── the People tab: who walked the open flow (its first screen), from the same list ─────────────────
  var firstStep = function (fid, days) { var a = apiFlow(fid, days); return a ? a.path[0] || (a.steps.filter(function (s) { return s.measured; })[0] || {}).id || null : null; };
  var FILTERS = [["", "Everyone"], ["on", "Went on"], ["stopped", "Stopped"]];
  function roster(o) {
    var fid = o.flow, days = o.days || 30;
    var sid = fid ? firstStep(fid, days) : null;
    if (!sid) return [];
    var F0 = F.journeys[fid], title = (F0.states.filter(function (s) { return s.id === sid; })[0] || {}).title || sid;
    return peopleAt(fid, sid, { days: days }).map(function (r) {
      var p = r.who;
      return {
        id: p.id, p: p, j: { meta: { plan: p.plan === "none" ? "No plan" : p.plan, status: p.status === "member" ? "active" : p.status === "paused" ? "paused" : "lapsed", statusLabel: STATUS[p.status] || "Not paid" } },
        last: { title: "reached " + title }, lastAt: r.at, lastPlace: null, first: r.at, paid: p.status !== "none", risk: [], isNew: false, lit: [], outcome: r.outcome,
      };
    });
  }
  function filterRoster(list, k, q) {
    var t = (q || "").trim().toLowerCase();
    return list.filter(function (x) { return (!k || (k === "stopped" ? x.outcome === "stopped" : x.outcome !== "stopped")) && (!t || (x.p.name + " " + x.p.email).toLowerCase().indexOf(t) >= 0); });
  }
  L.rosterNote = function (fid, days) {
    if (!fid) return "Open a flow to see who walked it.";
    var sid = firstStep(fid, days);
    return sid ? L.peopleNote(fid, sid, days) : "Not measured: " + (apiFlow(fid, days) && apiFlow(fid, days).why ? apiFlow(fid, days).why : "no screen of this flow can be measured.");
  };

  // ── a user's own walk, opened over the board: read when asked, then drawn by the same view as their own page ──
  L.ensureJourney = function (id) {
    if (L.journeys[id]) return Promise.resolve(L.journeys[id]);
    return V3.get("/admin/users/" + encodeURIComponent(id) + "/journey?days=90").then(function (r) {
      if (r.ok && r.data) L.journeys[id] = V3.shapeJourney(r.data);
      return L.journeys[id] || null;
    });
  };

  /** The "Load more" button of a screen's people list, when the API has a cursor for more. */
  L.cur = null;
  L.moreBtn = function (fid, sid, days) {
    var c = L.peopleState(fid, sid, days);
    L.cur = { fid: fid, sid: sid, days: days };
    return c && c.cursor && c.state === "ok" ? '<button type="button" class="pill" data-v3more>Load more</button>' : "";
  };
  document.addEventListener("click", function (e) {
    var b = e.target.closest ? e.target.closest("[data-v3more]") : null;
    if (b && L.cur) { b.disabled = true; L.more(L.cur.fid, L.cur.sid, L.cur.days); }
  });

  U.usage = usage;
  U.peopleAt = peopleAt;
  U.walks = function () { return []; };
  U.people = [];
  U.SCRIPTED = {};
  J.roster = roster;
  J.filterRoster = filterRoster;
  J.FILTERS = FILTERS;
  J.whereNow = function () { return {}; };
  J.journeyOf = function (id) { return L.journeys[id] || null; };
  J.factsOf = function () { return null; };
  J.boardList = function () { return { list: [], label: "", a: 0, b: 0, seg: {}, k: "", text: "" }; };
  L.usage = usage;
})();
