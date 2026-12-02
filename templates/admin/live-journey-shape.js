/* the admin · a user's journey, in the shape the journey view reads (journey-user.js). Shared by the user's own page
   (live-journey-user.js) and the Journeys board, which opens a user over the board (live-journeys.js).
   V3LIVE.shapeJourney(j) takes GET /admin/users/:id/journey and returns the view's journey: the moments, each placed on
   the designed screen it happened on (the same rule as apps/admin-next/src/module/journeys/designed.ts), with the page's
   own sessions and the records they open. */
(function () {
  "use strict";
  var V3 = window.V3LIVE;
  var MIN = 6e4;
  var ONB = { habits: "habit" };

  /** Where a moment sits in the designed flows: [flow, screen], or null. */
  function place(m) {
    var k = m.kind, t = m.title || "";
    var mm = /^Finished “(.+)” step$/.exec(t) || /^Saw the “(.+)” step/.exec(t);
    var step = mm ? mm[1] : null;
    if (k === "site.landed" || k === "referral.clicked") return ["ujsign", "land"];
    if (k === "signup.started") return ["ujsign", "email"];
    if (k === "signup.completed" || k === "users") return ["ujsign", "new"];
    if ((k === "onboarding.step" || k === "onboarding.viewed") && step) return ["ujonb", ONB[step] || step];
    if (k === "supporter.check") return ["ujonb", "sup"];
    if (k === "profiles") return ["ujonb", "done"];
    if (k === "pricing.viewed") return ["ujpay", "months"];
    if (k === "checkout.started" || (k === "payments" && t.indexOf("Opened") === 0)) return ["ujpay", "method"];
    if (k === "checkout.abandoned" || k === "payment.failed") return ["ujpay", "stuck"];
    if (k === "payment.confirmed" || (k === "payments" && t.indexOf("Paid") === 0)) return ["ujpay", "paid"];
    if (k === "answers") return t.indexOf("Mock") === 0 ? ["ujmock", "marked"] : t.indexOf("Revised") === 0 ? ["ujrev", "card"] : ["ujdaily", "q1"];
    if (k === "practice.first_question" || k === "practice.tenth_question") return ["ujdaily", "marked"];
    if (k === "study_sessions") return ["ujmock", m.bad ? "sit" : "marked"];
    if (k === "notes" || k === "slides" || k === "video") return ["ujlearn", "cover"];
    if (k === "question_reports" || k === "flags") return ["ujrep", "sent"];
    if (k === "question_submissions") return ["ujsub", "upload"];
    if (k === "assistant" || k === "assistant_threads") return ["ujassistant", "answer"];
    if (k === "roleplay_sessions") return ["ujroleplay", m.bad ? "history" : "marks"];
    if (k === "study_group_members") return ["ujgroup", "join"];
    if (k === "membership_pauses" || k === "membership.paused") return ["ujacct", t.indexOf("Resumed") === 0 ? "me" : "paused"];
    if (k === "chatbot_links") return ["ujacct", "tgdone"];
    return null;
  }

  V3.shapeJourney = function (j) {
    var R = window.JPeople ? window.JPeople.REC : null, email = j.user.email;
    var ref = function (r) {
      if (!r || !R) return null;
      if (r.type === "checkout") return R.checkout(r.id, email);
      if (r.type === "group") return R.group(r.id, null);
      if (r.type === "review") return R.review(r.id, email);
      if (r.type === "report") return R.report(r.id);
      if (r.type === "submission") return R.submission(r.id);
      if (r.type === "thread") return R.thread(r.id);
      if (r.type === "roleplay") return R.roleplay(r.id);
      return null;
    };
    var ms = (j.moments || []).map(function (m) {
      return { id: m.id, at: Date.parse(m.at), until: m.until ? Date.parse(m.until) : null, stage: m.stage, kind: m.kind, title: m.title, detail: m.detail || "", facts: m.facts || [], count: m.count || 1, milestone: !!m.milestone, bad: !!m.bad, channel: m.channel || "app", device: m.device || null, session: null, source: m.source, ref: ref(m.ref), place: place(m) };
    }).sort(function (a, b) { return a.at - b.at; });
    // a session: moments on a device with under 30 minutes between them (messages we send are not sessions)
    var n = 0, lastEnd = -Infinity;
    ms.forEach(function (m) {
      if (m.stage === "messages") { m.session = null; return; }
      if (m.at - lastEnd > 30 * MIN) n++;
      m.session = n; lastEnd = Math.max(lastEnd, m.until || m.at);
    });
    var u = j.user, mem = u.member || {};
    var plan = mem.plan ? mem.plan.charAt(0).toUpperCase() + mem.plan.slice(1) : "No plan";
    var until = mem.until ? V3.longDate(mem.until) : "";
    var status = mem.status === "paused" ? "paused" : mem.active ? "active" : "lapsed";
    var statusLabel = mem.status === "paused" ? "Paused" + (until ? " · to " + until : "") : mem.active ? "Member · " + plan + (until ? " to " + until : "") : mem.plan ? "Lapsed · " + plan : "Not paid";
    var devices = {}; ms.forEach(function (m) { if (m.device) devices[m.device] = (devices[m.device] || 0) + 1; });
    var device = Object.keys(devices).sort(function (a, b) { return devices[b] - devices[a]; })[0] || "—";
    var placed = ms.filter(function (m) { return m.place; }).pop();
    var last = j.last;
    var out = {
      user: { id: u.id, name: u.name || u.email, email: u.email, photo: null, school: u.school || "No school yet", schoolFull: u.school || "No school yet", mb: u.exam || "—", joined: u.createdAt ? V3.longDate(u.createdAt) : null, last: last ? V3.agoWords(last.at) : null },
      moments: ms,
      meta: { eventsOk: j.events ? j.events.ok !== false : true, plan: plan, status: status, statusLabel: statusLabel, flow: placed ? placed.place[0] : null, device: device, lastDid: last ? last.title + " (" + V3.agoWords(last.at).toLowerCase() + ")" : "—", reason: j.events && j.events.ok === false ? j.events.reason : null },
      capped: !!j.truncated, sessions: n,
    };
    // the page's header reads the person from the usage model: give it this user
    var UU = window.JUsage; if (UU && UU.byPerson) UU.byPerson[u.id] = { id: u.id, name: out.user.name, email: u.email, school: out.user.school, mb: out.user.mb, plan: plan, real: true };
    return out;
  };
})();
