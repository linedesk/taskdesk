// The Bots section's animation. Three styles share the same Bots and the same stories of work:
//   relay  - the Bots as a board, like the app's All Bots page: status lines change, work flies from card to card
//   orbit  - Taskdesk in the middle, the Bots around it, each next to its tools; work travels along the spokes
//   office - the little office (bots-office.js): Bots get up from their desks and walk to the tools
// ?bots=<style> picks one (for comparing); the stage's data-variant is the default. Plain DOM, no dependencies.
(function () {
  var stage = document.getElementById('bots-stage');
  if (!stage) return;
  var pick = new URLSearchParams(location.search).get('bots') || stage.dataset.variant || 'relay';
  if (pick === 'office' && stage.clientWidth < 640) pick = 'relay';   // the office is unreadable on a phone
  if (pick === 'office') {
    stage.innerHTML = '<div class="office" id="office"><div class="office-stage" id="office-stage"></div></div>';
    var s = document.createElement('script'); s.src = 'bots-office.js'; document.body.appendChild(s); return;
  }
  var reduced = matchMedia('(prefers-reduced-motion: reduce)').matches;

  var BOTS = {
    sup: { n: 'Support', job: 'First reply within an hour', c: '#5B84B8', tools: ['whatsapp', 'zendesk', 'notion'] },
    ex: { n: 'Assistant', job: 'Inbox and calendar under control', c: '#4F9C98', tools: ['gmail', 'googlecalendar'] },
    rel: { n: 'Release', job: 'Main green, errors triaged', c: '#7D74B8', tools: ['linear', 'github', 'sentry'] },
    bk: { n: 'Bookkeeper', job: 'Books closed by the 5th', c: '#5E9B6E', tools: ['quickbooks', 'stripe'] },
    soc: { n: 'Social', job: 'Four posts a week', c: '#C77B93', tools: ['instagram', 'buffer'] },
    sal: { n: 'Sales', job: 'Every lead followed up same day', c: '#D49A55', tools: ['hubspot', 'calendly'] }
  };
  var ORDER = ['sup', 'ex', 'rel', 'bk', 'soc', 'sal'];
  var TOOL = { whatsapp: ['WhatsApp', '#25D366'], zendesk: ['Zendesk'], notion: ['Notion'], gmail: ['Gmail', '#EA4335'], googlecalendar: ['Calendar', '#4285F4'],
    linear: ['Linear', '#5E6AD2'], github: ['GitHub'], sentry: ['Sentry'], quickbooks: ['QuickBooks', '#2CA01C'], stripe: ['Stripe', '#635BFF'],
    instagram: ['Instagram', '#FF0069'], buffer: ['Buffer'], hubspot: ['HubSpot', '#FF7A59'], calendly: ['Calendly', '#006BFF'] };
  // A story: a Bot uses a tool ({b, t, s}), or hands the work to another Bot ({b, to, s}).
  var STORIES = [
    [{ b: 'ex', t: 'gmail', s: 'Found an invoice in the inbox' }, { b: 'ex', to: 'bk', s: 'Invoice for the books' }, { b: 'bk', t: 'quickbooks', s: 'Booked and matched' }],
    [{ b: 'sup', t: 'whatsapp', s: 'A customer asks about a refund' }, { b: 'sup', t: 'notion', s: 'Looked up the policy' }, { b: 'sup', t: 'whatsapp', s: 'Replied, refund on its way' }],
    [{ b: 'rel', t: 'sentry', s: 'New error on checkout' }, { b: 'rel', t: 'github', s: 'Fix merged, checks green' }, { b: 'rel', to: 'sup', s: 'Fixed, tell the customer' }, { b: 'sup', t: 'zendesk', s: 'Told the customer' }],
    [{ b: 'sal', t: 'hubspot', s: 'Call finished, deal moved' }, { b: 'sal', to: 'ex', s: 'Book a follow-up' }, { b: 'ex', t: 'googlecalendar', s: 'Follow-up booked for Tuesday' }],
    [{ b: 'soc', t: 'instagram', s: 'Answered 12 comments' }, { b: 'soc', t: 'buffer', s: 'Scheduled Thursday’s post' }],
    [{ b: 'bk', t: 'stripe', s: 'Payout reconciled' }, { b: 'bk', to: 'sal', s: 'Customer paid, upsell?' }, { b: 'sal', t: 'calendly', s: 'Sent a booking link' }]
  ];
  var IDLE = { sup: 'Watching the support inbox', ex: 'Sorting the inbox', rel: 'Watching the error feed', bk: 'Waiting for new receipts', soc: 'Next post Thursday', sal: 'Checking for new leads' };

  function logo(id, cls) { var t = TOOL[id] || []; return '<svg class="lg ' + (cls || 'sm') + '" style="color:' + (t[1] || 'var(--ink)') + '" aria-hidden="true"><use href="logos.svg#' + id + '"/></svg>'; }
  // The Bot's face: the same little robot as in the app's Bot tiles
  function face(c) {
    return '<svg viewBox="18 8 84 60" aria-hidden="true"><rect x="22" y="12" width="76" height="54" rx="17" fill="' + c + '"/>' +
      '<rect x="30" y="22" width="60" height="34" rx="11" fill="#1c1917"/><circle cx="47" cy="38" r="4.2" fill="#8FE9B1"/><circle cx="73" cy="38" r="4.2" fill="#8FE9B1"/>' +
      '<path d="M54 48q6 4 12 0" stroke="#8FE9B1" stroke-width="3" fill="none" stroke-linecap="round"/></svg>';
  }

  // One timeline for both styles: a step every BEAT ms, two stories interleaved so the stage is never empty or busy.
  var BEAT = 1500, timer = null, lanes = [{ i: 0, k: 0 }, { i: 1, k: 0 }], lane = 0, nextStory = 2, view = null, seen = false;
  function tick() {
    var L = lanes[lane]; lane = 1 - lane;
    var story = STORIES[L.i], step = story[L.k];
    view.step(step, L.k === story.length - 1);
    L.k++;
    if (L.k >= story.length) { L.k = 0; L.i = nextStory++ % STORIES.length; }
  }
  function start() { if (timer || reduced) return; tick(); timer = setInterval(tick, BEAT); }
  function stop() { clearInterval(timer); timer = null; }

  // Fly a small work item from one point to another inside the stage (screen coordinates of two elements).
  function fly(from, to, color) {
    var r = stage.getBoundingClientRect(), a = from.getBoundingClientRect(), b = to.getBoundingClientRect();
    var x1 = a.left + a.width / 2 - r.left, y1 = a.top + a.height / 2 - r.top, x2 = b.left + b.width / 2 - r.left, y2 = b.top + b.height / 2 - r.top;
    var p = document.createElement('i'); p.className = 'bs-packet'; p.style.background = color; stage.appendChild(p);
    var mx = (x1 + x2) / 2, my = Math.min(y1, y2) - 40 - Math.abs(x2 - x1) * .08;   // a gentle arc, never a straight jump
    var t0 = performance.now(), D = 900;
    (function f(now) {
      var t = Math.min(1, (now - t0) / D), e = t < .5 ? 4 * t * t * t : 1 - Math.pow(-2 * t + 2, 3) / 2, u = 1 - e;
      var x = u * u * x1 + 2 * u * e * mx + e * e * x2, y = u * u * y1 + 2 * u * e * my + e * e * y2;
      p.style.transform = 'translate(' + (x - 6) + 'px,' + (y - 6) + 'px) scale(' + (1 - Math.abs(t - .5) * .5) + ')';
      p.style.opacity = t > .92 ? (1 - t) / .08 : 1;
      if (t < 1) requestAnimationFrame(f); else p.remove();
    })(t0);
    return D;
  }

  // ---- relay: the Bots as a board ----
  function relay() {
    stage.className += ' bs-relay';
    stage.innerHTML = ORDER.map(function (id) {
      var b = BOTS[id];
      return '<div class="bs-card" data-bot="' + id + '"><div class="bs-face">' + face(b.c) + '</div><div class="bs-main"><div class="bs-top"><b>' + b.n + '</b><span class="r-tools">' + b.tools.map(function (t) { return logo(t); }).join('') + '</span></div>' +
        '<p class="bs-job">' + b.job + '</p><p class="bs-status"><span class="bs-dot"></span><span class="bs-tool"></span><span class="bs-text">' + IDLE[id] + '</span></p></div></div>';
    }).join('');
    var cards = {}; [].forEach.call(stage.querySelectorAll('.bs-card'), function (c) { cards[c.dataset.bot] = c; });
    var idleAt = {};
    function status(id, tool, text, busy) {
      var c = cards[id], st = c.querySelector('.bs-status');
      st.classList.add('out');
      setTimeout(function () {
        c.querySelector('.bs-tool').innerHTML = tool ? logo(tool) : '';
        c.querySelector('.bs-text').textContent = text;
        c.classList.toggle('busy', !!busy); st.classList.remove('out');
      }, 180);
      clearTimeout(idleAt[id]);
      idleAt[id] = setTimeout(function () { status(id, null, IDLE[id], false); }, 4200);
    }
    return { step: function (s) {
      if (s.to) { status(s.b, null, 'Handed over: ' + s.s, true); var d = fly(cards[s.b].querySelector('.bs-face'), cards[s.to].querySelector('.bs-face'), BOTS[s.b].c);
        setTimeout(function () { cards[s.to].classList.add('got'); setTimeout(function () { cards[s.to].classList.remove('got'); }, 700); status(s.to, null, 'From ' + BOTS[s.b].n + ': ' + s.s, true); }, d); }
      else status(s.b, s.t, s.s, true);
    } };
  }

  // ---- orbit: Taskdesk in the middle, the Bots around it, their tools beside them ----
  function orbit() {
    stage.className += ' bs-orbit';
    var W = 1080, H = 560, cx = W / 2, cy = H / 2, html = '<div class="bs-orbit-in"><svg class="bs-lines" viewBox="0 0 ' + W + ' ' + H + '" aria-hidden="true">';
    var pos = {}, tpos = {};
    ORDER.forEach(function (id, i) {
      var a = -Math.PI / 2 + (i + .5) * Math.PI * 2 / ORDER.length, x = cx + Math.cos(a) * 300, y = cy + Math.sin(a) * 170;
      pos[id] = [x, y];
      // the Bot's tools in an even fan pointing away from Taskdesk
      var out = Math.atan2(y - cy, x - cx);
      BOTS[id].tools.forEach(function (t, k, all) {
        var ta = out + (k - (all.length - 1) / 2) * .62;
        tpos[id + t] = [x + Math.cos(ta) * 118, y + Math.sin(ta) * 104];
      });
    });
    ORDER.forEach(function (id) { var p = pos[id]; html += '<line x1="' + cx + '" y1="' + cy + '" x2="' + p[0] + '" y2="' + p[1] + '"/>';
      BOTS[id].tools.forEach(function (t) { var q = tpos[id + t]; html += '<line class="t" x1="' + p[0] + '" y1="' + p[1] + '" x2="' + q[0] + '" y2="' + q[1] + '"/>'; }); });
    html += '</svg><div class="bs-hub" style="left:' + cx + 'px;top:' + cy + 'px"><img src="icon.png" alt=""></div>';
    ORDER.forEach(function (id) {
      var p = pos[id], b = BOTS[id];
      html += '<div class="bs-node" data-bot="' + id + '" style="left:' + p[0] + 'px;top:' + p[1] + 'px"><div class="bs-face">' + face(b.c) + '</div><b>' + b.n + '</b><span class="bs-say"></span></div>';
      b.tools.forEach(function (t) { var q = tpos[id + t]; html += '<div class="bs-chip" data-tool="' + id + t + '" title="' + TOOL[t][0] + '" style="left:' + q[0] + 'px;top:' + q[1] + 'px">' + logo(t, '') + '</div>'; });
    });
    stage.innerHTML = html + '</div>';
    var inner = stage.firstChild, node = {}, chip = {};
    [].forEach.call(stage.querySelectorAll('.bs-node'), function (n) { node[n.dataset.bot] = n; });
    [].forEach.call(stage.querySelectorAll('.bs-chip'), function (n) { chip[n.dataset.tool] = n; });
    function fit() { var s = Math.min(1, stage.clientWidth / W); inner.style.transform = 'scale(' + s + ')'; stage.style.height = Math.round(H * s) + 'px'; }
    fit(); addEventListener('resize', fit);
    var sayT = {};
    function say(id, text) {
      var n = node[id], sp = n.querySelector('.bs-say'); sp.textContent = text; n.classList.add('talk', 'busy');
      clearTimeout(sayT[id]); sayT[id] = setTimeout(function () { n.classList.remove('talk', 'busy'); }, 2600);
    }
    function ping(el) { el.classList.remove('ping'); void el.offsetWidth; el.classList.add('ping'); }
    return { step: function (s) {
      if (s.to) {
        say(s.b, s.s);
        var hub = stage.querySelector('.bs-hub'), d = fly(node[s.b].querySelector('.bs-face'), hub, BOTS[s.b].c);
        setTimeout(function () { ping(hub); var d2 = fly(hub, node[s.to].querySelector('.bs-face'), BOTS[s.b].c); setTimeout(function () { ping(node[s.to].querySelector('.bs-face')); }, d2); }, d * .8);
      } else {
        var c = chip[s.b + s.t]; say(s.b, s.s);
        if (c) { var d3 = fly(c, node[s.b].querySelector('.bs-face'), BOTS[s.b].c); ping(c); setTimeout(function () { ping(node[s.b].querySelector('.bs-face')); }, d3); }
      }
    } };
  }

  view = pick === 'orbit' ? orbit() : relay();
  if (reduced) return;
  new IntersectionObserver(function (e) { seen = e[0].isIntersecting; if (seen && !document.hidden) start(); else stop(); }, { threshold: .25 }).observe(stage);
  document.addEventListener('visibilitychange', function () { if (document.hidden) stop(); else if (seen) start(); });
})();
