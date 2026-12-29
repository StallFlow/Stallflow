/**
 * StallFlow — the market view, labels, settings, health and the failed queue.
 * Everything an operator needs occasionally rather than every thirty seconds.
 */
(function () {
  'use strict';

  var esc = SF.esc, money = SF.money, moneyShort = SF.moneyShort, qty = SF.qty;

  function figure(k, v, n, lead, colour) {
    return '<div class="figure' + (lead ? ' lead' : '') + '"><div class="k">' + esc(k) + '</div>' +
      '<div class="v"' + (colour ? ' style="color:' + colour + '"' : '') + '>' + v + '</div>' +
      '<div class="n">' + esc(n) + '</div></div>';
  }

  /* ==================================================================
     NUMBERS — one market at a time
     ================================================================== */

  SF.screen({
    id: 'numbers', title: 'Numbers', cap: 'reports',
    render: function (ctx) {
      var d = ctx.data, s = d.summary, v = SF.state.vocab;
      var runs = SF.can('settings');       // a viewer reads the numbers; the controls are not theirs
      var on = d.preordersOn !== undefined ? d.preordersOn : d.preordersOpen;
      var opts = d.markets.filter(function (m) { return !m.archived || m.id === d.marketId; }).map(function (m) {
        return '<option value="' + m.id + '"' + (m.id === d.marketId ? ' selected' : '') +
          (m.pending ? ' disabled' : '') + '>' +
          esc(m.name) + (m.date ? ' · ' + esc(m.date) : '') + (m.pending ? ' · saving…' : '') + '</option>';
      }).join('') || '<option>No markets yet</option>';

      var tb = SF.tabs('numbers', [['today', 'This market'], ['costs', 'Costs'],
                                   ['all', 'All markets']].concat(runs ? [['new', 'New market']] : []));
      return '<div class="wrap wide">' +
        SF.snap([
          figure('Taken', moneyShort(s.revenue), s.orders + ' sales', true),
          figure('Costs', moneyShort(s.expenses), 'stall, petrol'),
          figure('Profit', moneyShort(s.profit), 'after everything', false,
                 s.profit >= 0 ? 'var(--ok)' : 'var(--bad)')
        ]) +
        '<div class="card flat" style="padding:12px"><div class="row" style="align-items:flex-end">' +
          '<div class="field" style="margin:0;flex:2"><label for="mk">Market</label>' +
            '<select id="mk" onchange="SFA.pickMarket(this.value)">' + opts + '</select></div>' +
          (runs ? '<div style="flex:none"><button class="ghost" onclick="SFA.makeLive()">Make live</button></div>' : '') +
        '</div></div>' +

        '<div class="toggle"><div><div class="t">Pre-orders are ' +
          (on ? 'on' : 'off') + '</div><div class="s">' +
          (on ? 'Every market takes orders on its own page until its day.'
              : 'Every order page turns people away politely.') + '</div></div>' +
          (runs ? '<button class="' + (on ? 'bad' : 'ok') + ' sm" onclick="SFA.togglePre(' +
          (on ? 'false' : 'true') + ')">' + (on ? 'Switch off' : 'Switch on') + '</button>' : '') + '</div>' +
        (d.marketPassed ? '<div class="notice warn" style="border-radius:10px;margin-bottom:14px">' +
          'The live market has been and gone. Customers on your usual link now choose from your ' +
          'other markets.' + (runs ? ' Make the next one live when you are ready.' : '') + '</div>' : '') +
        (runs && d.summary.outstanding > 0 ? '<button class="ghost block" style="margin-bottom:14px" ' +
          'onclick="SFA.askRelease()">Release unpaid reservations (' +
          moneyShort(d.summary.outstanding) + ')</button>' : '') +

        tb.html +
        (tb.on === 'today'
          ? orderPage(d, on) + '<div class="snap two">' +
              figure('Cost of what sold', moneyShort(s.cogs), 'to make it') +
              figure('Sold', qty(s.units, 'each') + ' ' + v.units, s.orders + ' sales') +
            '</div>' + breakEven(s, v) + best(d)
          : tb.on === 'costs' ? expenses(d)
          : tb.on === 'all' ? history(d, v)
          : newMarket()) +
        SF.slot('numbers.after', ctx) +
        '<div class="foot">StallFlow · market view</div></div>';
    }
  });

  /* ------------------------------------------------------------------
     Every market has its own order page and poster, made the moment the
     market is added. Between markets has one too, open all the time.
     ------------------------------------------------------------------ */
  function orderLink(id) {
    id = String(id || '');
    return SF.site + (id ? '?m=' + encodeURIComponent(id.toUpperCase() === 'HOME' ? 'home' : id) : '');
  }

  /** The words that go with the order link when it is sent out. */
  function adMessage(m, link) {
    var shop = (SF.state.boot && SF.state.boot.profile.name) || 'Our stall';
    var what = !m || m.id === 'HOME' || m.home ? 'Order any time'
      : 'Pre-order for ' + m.name + (m.date ? ' (' + prettyDate(m.date) + ')' : '');
    return shop + '\n' + what + '\nReserve now, pay at the stall. No app, no account:\n' + link;
  }

  /** What the poster picture is made from. */
  function posterInfo(d, pick) {
    var pr = d.profile || {};
    return { shop: pr.name || 'Our stall', tagline: pr.tagline || '', home: !!pick.home,
      title: pick.name, when: pick.date ? prettyDate(pick.date) : '', where: pick.location || '',
      link: orderLink(pick.id), colour: pr.colour, ink: pr.ink, paper: pr.paper };
  }

  /** 2026-11-06 → Fri 6 Nov. */
  function prettyDate(iso) {
    var m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(String(iso || ''));
    if (!m) return String(iso || '');
    var d = new Date(+m[1], +m[2] - 1, +m[3]);
    return ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'][d.getDay()] + ' ' + d.getDate() + ' ' +
      ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'][d.getMonth()];
  }

  function orderPage(d, on) {
    var home = d.marketId === 'HOME', m = null;
    d.markets.forEach(function (x) { if (x.id === d.marketId) m = x; });
    if (!m || m.pending) return '';
    var state = !on ? 'Pre-orders are switched off, so this page turns people away politely.'
      : home ? (d.homeOrders ? 'Open all the time. Customers collect by arrangement.'
                             : 'Switched off. Customers who open it are shown your markets instead.')
      : d.takesOrders ? 'Taking orders until the day of the market.'
      : 'This market has been and gone, so its page shows your other markets instead.';
    var id = esc(d.marketId);
    return '<div class="card"><h2>' + (home ? 'Order page between markets' : 'Order page for this market') +
      '</h2><div class="sub">' + state + '</div>' +
      '<div class="linkbox" id="olink">' + esc(orderLink(d.marketId)) + '</div>' +
      '<button class="ok block" style="margin-top:10px" onclick="SFA.waShare(\'' + id + '\')">' +
        'Send on WhatsApp</button>' +
      '<div class="row" style="margin-top:8px">' +
        '<button class="ghost" onclick="SFA.shareLink(\'' + id + '\')">Share</button>' +
        '<button class="ghost" onclick="SFA.copyLink(\'' + id + '\')">Copy link</button>' +
        (SF.can('labels') ? '<button class="ghost" onclick="SFA.openPoster(\'' + id + '\')">Poster</button>' : '') +
      '</div>' +
      (home && SF.can('settings') ? '<div class="toggle" style="margin:12px 0 0"><div><div class="t">Orders between markets ' +
        (d.homeOrders ? 'on' : 'off') + '</div><div class="s">For friends, family and WhatsApp ' +
        'orders when there is no market.</div></div><button class="' + (d.homeOrders ? 'bad' : 'ok') +
        ' sm" onclick="SFA.toggleHome(' + (d.homeOrders ? 'false' : 'true') + ')">' +
        (d.homeOrders ? 'Switch off' : 'Switch on') + '</button></div>' +
        '<button class="ghost block" style="margin-top:10px" onclick="SFA.courierSetup()">Courier to you: set up</button>' : '') +
      '</div>';
  }

  function breakEven(s, v) {
    var pct = s.expenses > 0 ? Math.min(100, Math.max(0, s.gross / s.expenses * 100)) : 100;
    var done = s.expenses > 0 ? s.gross >= s.expenses : true;
    var head;
    if (s.expenses <= 0) head = 'Add what the day costs you and this works out break-even.';
    else if (done) head = 'You are past break-even. Everything from here is profit.';
    else if (s.unitsToBreakEven != null) {
      head = s.unitsToBreakEven + ' more ' +
        (s.unitsToBreakEven === 1 ? v.unit : v.units) + ' and the day has paid for itself.';
    } else head = 'Sell one or two and this will tell you how far off break-even you are.';

    return '<div class="card"><div class="behead">' + esc(head) + '</div>' +
      '<div class="muted small">Break-even is when what you make on the goods covers what it ' +
      'cost to stand there.</div>' +
      '<div class="track"><div class="fill' + (done ? ' done' : '') + '" style="width:' +
        pct + '%"></div></div>' +
      '<div class="ends"><span>' + money(s.gross) + ' made on the goods</span>' +
        '<span>' + money(s.expenses) + ' to be there</span></div>' +
      '<div class="ledger">' +
        line('Taken at the table', money(s.revenue)) +
        (s.byMethod && (s.byMethod.card || s.byMethod.eft)
          ? '<div class="muted small" style="margin:-4px 0 6px">Cash ' + money(s.byMethod.cash) +
            ' \u00b7 Card ' + money(s.byMethod.card) + ' \u00b7 EFT ' + money(s.byMethod.eft) + '</div>' : '') +
        (s.bottles && s.bottles.n
          ? '<div class="muted small" style="margin:-4px 0 6px">After ' + money(s.bottles.off) + ' off for ' +
            s.bottles.n + ' empty bottle' + (s.bottles.n === 1 ? '' : 's') + '</div>' : '') +
        line('Less what those cost to make', '− ' + money(s.cogs)) +
        line('Made on the goods', money(s.gross), 'sum') +
        line('Less the cost of being there', '− ' + money(s.expenses)) +
        line('Profit for the day', money(s.profit), 'sum',
             s.profit >= 0 ? 'var(--ok)' : 'var(--bad)') +
        (s.contributionPerUnit > 0
          ? '<div class="muted small" style="margin-top:8px">Each ' + esc(v.unit) +
            ' puts about ' + money(s.contributionPerUnit) + ' towards the day' +
            (s.breakEvenUnits ? ' — so ' + s.breakEvenUnits + ' covers it' : '') + '.</div>' : '') +
        (s.uncosted > 0
          ? '<div class="muted small" style="margin-top:6px">' + s.uncosted + ' product' +
            (s.uncosted === 1 ? ' has' : 's have') + ' no cost yet, so profit counts ' +
            (s.uncosted === 1 ? 'it' : 'them') + ' as free. Add a batch under Stock.</div>' : '') +
        (s.outstanding > 0
          ? '<div class="muted small" style="margin-top:6px">' + money(s.outstanding) +
            ' is reserved but not paid for — not counted above.</div>' : '') +
      '</div></div>';
  }

  /** Settings: the client list. A server that has not updated yet sends nothing. */
  function clientsCard(x) {
    if (!x) return '';
    return '<div class="card"><h2>Client list</h2>' +
      '<div class="toggle" style="margin:0"><div><div class="t">Save clients at the till ' + (x.on ? 'on' : 'off') + '</div>' +
      '<div class="s">' + (x.on
        ? 'After a sale you can save who bought, if they agree. See them under More, then Clients. Switching off hides ' +
          'the list but keeps it: remove people first if they asked for that.'
        : 'After a sale, save a name and number when the client agrees, and see what they buy.') +
      '</div></div><button class="' + (x.on ? 'bad' : 'ok') + ' sm" onclick="SFA.setClients(' + !x.on + ')">' +
      (x.on ? 'Switch off' : 'Switch on') + '</button></div></div>';
  }

  /** Settings: money off for every empty bottle brought back. A server that has not updated yet sends nothing. */
  function bottleCard(x) {
    if (!x) return '';
    return '<div class="card"><h2>Empty bottles brought back</h2>' +
      '<div class="sub">Customers who bring back an empty bottle get money off. The order page says so, and the ' +
        'till takes it off when they pay.</div>' +
      '<div class="field"><label for="bte">Off for each bottle, in rand</label>' +
        '<input id="bte" type="number" inputmode="decimal" min="1" max="100" step="any" value="' + esc(x.each || 5) + '"></div>' +
      (x.on
        ? '<div class="row"><button class="ghost" onclick="SFA.saveBottles(false)">Switch off</button>' +
          '<button onclick="SFA.saveBottles(true)">Save</button></div>'
        : '<button class="block" onclick="SFA.saveBottles(true)">Switch on</button>') + '</div>';
  }

  function line(k, v, cls, colour) {
    return '<div class="' + (cls || '') + '"><span>' + esc(k) + '</span>' +
      '<b class="num"' + (colour ? ' style="color:' + colour + '"' : '') + '>' + v + '</b></div>';
  }

  function expenses(d) {
    var types = [];
    d.expenses.forEach(function (x) { if (x.category && types.indexOf(x.category) === -1) types.push(x.category); });
    var rows = d.expenses.length ? SF.filters.bar('costs', { search: 'Search costs', count: d.expenses.length,
        noun: 'costs', facets: [{ key: 'type', label: 'Type', options: [['all', 'All']].concat(
          types.sort().map(function (t) { return [t, t]; })) }],
        sorts: [['', 'As added'], ['-amount', 'Biggest first'], ['name', 'A–Z']] }) +
      d.expenses.map(function (x) {
      return '<div class="rowitem"' + SF.filters.row('costs', { text: x.description + ' ' + x.category,
          type: x.category }, { amount: x.amount, name: String(x.description).toLowerCase() }) +
        '><div class="who"><b>' + esc(x.description) + '</b>' +
        '<span>' + esc(x.category) + '</span></div>' +
        '<span class="amt">' + money(x.amount) + '</span>' +
        (String(x.id).indexOf('new-') === 0 ? '<span class="muted small">Saving\u2026</span>'
          : !SF.can('expenses') ? '' : '<button class="quiet" onclick="SFA.dropExpense(\'' + x.id + '\')">remove</button>') + '</div>';
    }).join('') + '<div class="empty" data-fempty="costs" style="display:none">No cost matches.</div>'
      : '<div class="empty">Nothing yet. Stall fee, petrol, a gazebo — whatever it ' +
      'costs to be there.</div>';

    return '<div class="card"><h2>What it costs to be there</h2>' +
      '<div class="sub">Costs that happen whether you sell one thing or a hundred.</div>' +
      rows + (!SF.can('expenses') ? '</div>' : '<div class="hr"></div>' +
      '<div class="row"><div class="field" style="flex:2;margin:0"><label for="ed">What for</label>' +
        '<input id="ed" placeholder="Stall fee"></div>' +
        '<div class="field" style="margin:0"><label for="ea">Amount</label>' +
        '<input id="ea" type="number" inputmode="decimal" min="0" placeholder="250"></div></div>' +
      '<div class="field" style="margin-top:10px"><label for="ec">Type</label>' +
        '<select id="ec"><option>Stall</option><option>Travel</option><option>Setup</option>' +
        '<option>Packaging</option><option>Marketing</option><option>Other</option></select></div>' +
      '<button class="ghost block" onclick="SFA.addExpense()">Add this cost</button>' +
      petrolHelper() + '</div>');
  }

  /** Petrol from km: works out a trip's petrol at KM_PER_LITRE and fills the cost form above,
   *  so she sees the figure and decides whether to add it. The litre price stays on the phone. */
  var KM_PER_LITRE = 10;
  function petrolHelper() {
    return '<div class="hr"></div><h3 style="margin:0 0 4px">Petrol from the km</h3>' +
      '<div class="sub">Type the km there and back. It works out the petrol at ' + KM_PER_LITRE +
        ' km a litre; you decide whether to add it.</div>' +
      '<div class="row"><div class="field" style="margin:0"><label for="pk">Km there and back</label>' +
        '<input id="pk" type="number" inputmode="decimal" min="0" placeholder="60" oninput="SFA.petrolCalc()"></div>' +
        '<div class="field" style="margin:0"><label for="pl">Petrol, rand a litre</label>' +
        '<input id="pl" type="number" inputmode="decimal" min="0" step="0.01" placeholder="23.00" value="' +
          esc(SF.ls.get('sf.petrolLitre', '')) + '" oninput="SFA.petrolCalc()"></div></div>' +
      '<div id="pout" class="muted small" style="margin-top:8px"></div>' +
      '<button class="ghost block" onclick="SFA.petrolFromKm()">Put this in as the petrol cost</button>';
  }
  /** The petrol for the km typed, or null when either box is empty. */
  function petrolCost() {
    var km = Number(SF.el('pk') && SF.el('pk').value), litre = Number(SF.el('pl') && SF.el('pl').value);
    if (!(km > 0) || !(litre > 0)) return null;
    return { km: km, litres: km / KM_PER_LITRE, amount: Math.round(km / KM_PER_LITRE * litre * 100) / 100 };
  }

  /** How long this phone's requests have been taking: the round trip, and the server's share of it. */
  function speedHtml() {
    var sp = SF.speed(), sec = function (ms) { return ms === null ? '\u2014' : (ms / 1000).toFixed(1) + ' s'; };
    if (!sp.count) return '<div class="muted small">Nothing timed yet. Use the app and look again.</div>';
    return '<div class="muted small" style="margin-bottom:8px">Saving a change: about <b>' + sec(sp.avgWrite) +
      '</b> (the server itself <b>' + sec(sp.avgWriteServer) + '</b>). Everything: about ' + sec(sp.avgAll) +
      '. The screen updates straight away; this is how long the shop takes to confirm.</div>' +
      sp.recent.slice(0, 8).map(function (t) {
        return '<div class="rowitem"><div class="who"><b>' + esc(t.a) + '</b></div><span class="amt num">' +
          sec(t.ms) + (t.s !== null ? ' <span class="muted small">(' + sec(t.s) + ' server)</span>' : '') + '</span></div>';
      }).join('');
  }

  function best(d) {
    var max = d.best.length ? d.best[0].value : 1;
    var rows = d.best.length ? d.best.map(function (b) {
      return '<div style="padding:9px 0;border-bottom:1px solid var(--rule)">' +
        '<div style="display:flex;justify-content:space-between;font-size:15px">' +
        '<b>' + esc(b.name) + '</b><span class="num">' + qty(b.qty, b.unit) + ' · ' +
        money(b.value) + '</span></div>' +
        '<div class="bar" style="width:' + Math.max(3, b.value / max * 100) + '%"></div></div>';
    }).join('') : '<div class="empty">Nothing sold at this market yet.</div>';

    return '<div class="card"><h2>What actually sold</h2>' +
      '<div class="sub">Ranked by what it brought in, not by how many left the table.</div>' +
      rows + '</div>';
  }

  /** One line on a market's card saying whether its own order page takes pre-orders. */
  function preState(d, h, when) {
    if (h.id === 'HOME' || h.archived) return '';
    var on = d.preordersOn !== undefined ? d.preordersOn : d.preordersOpen;
    var txt = h.orders === false ? 'Pre-orders off for this market'
      : !on ? 'Pre-orders off for every market'
      : when === 'past' || h.cashed ? '' : 'Pre-orders on';
    return txt ? '<div class="small mkpre ' + (h.orders !== false && on ? 'on' : 'off') + '">' + txt + '</div>' : '';
  }

  var showArchived = false;

  function history(d, v) {
    var now = new Date();
    var today = now.getFullYear() + '-' + ('0' + (now.getMonth() + 1)).slice(-2) + '-' +
                ('0' + now.getDate()).slice(-2);
    var archived = d.history.filter(function (h) { return h.archived; });
    var list = d.history.filter(function (h) { return !h.archived; });
    var link = 'class="quiet" style="padding:4px 0;min-height:36px;text-decoration:underline;margin-right:14px" ';
    function mrow(h) {
      var when = h.id === 'HOME' ? 'home' : !h.date ? 'undated' : h.date >= today ? 'upcoming' : 'past';
      var arch = h.archived;
      return '<tr' + (h.id === d.marketId ? ' class="here"' : '') +
        (arch ? ' data-arch="1"' : SF.filters.row('markets', { text: [h.name, h.location, h.date].join(' '), when: when },
                       { name: String(h.name).toLowerCase(), date: h.date || '0000', profit: h.profit,
                         taken: h.revenue, units: h.units, costs: h.expenses })) + '>' +
        '<td><b>' + esc(h.name) + '</b>' + (h.live ? ' <span class="tag ok">Live</span>' : '') +
        (arch ? ' <span class="tag">Archived</span>' : '') +
        (h.location ? '<div class="muted small">' + esc(h.location) + '</div>' : '') +
        preState(d, h, when) +
        (h.cashed && !arch ? '<div class="muted small">Cashed up' + (!SF.can('settings') ? '</div>' : ' \u00b7 <button class="quiet" style="padding:4px 0;min-height:36px;text-decoration:underline" ' +
          'data-id="' + esc(h.id) + '" onclick="SFA.reopenMarket(this.getAttribute(\'data-id\'))">Reopen</button></div>') : '') +
        '<div>' +
        (when === 'past' || h.cashed || arch || h.orders === false ? '' : '<button ' + link +
          'data-id="' + esc(h.id) + '" onclick="SFA.shareMarket(this.getAttribute(\'data-id\'))">Share the order form</button>') +
        (h.id === 'HOME' || h.pending || !SF.can('settings') ? '' : '<button ' + link + 'data-id="' + esc(h.id) +
          '" onclick="SFA.editMarket(this.getAttribute(\'data-id\'))">Edit</button>') +
        '</div></td><td class="mkdate">' + esc(h.date || '—') + '</td>' +
        '<td class="r" data-l="' + esc(v.units) + '">' + qty(h.units, 'each') + '</td>' +
        '<td class="r" data-l="Taken">' + money(h.revenue) + '</td>' +
        '<td class="r" data-l="Costs">' + money(h.expenses) + '</td>' +
        '<td class="r" data-l="Profit"><b style="color:' + (h.profit >= 0 ? 'var(--ok)' : 'var(--bad)') + '">' +
        money(h.profit) + '</b></td></tr>';
    }
    var rows = list.length ? list.map(mrow).join('') : '<tr><td colspan="6" class="empty">No markets recorded yet.</td></tr>';

    return '<div class="card"><h2>Every market so far</h2>' +
      '<div class="sub">The record that tells you which ones are worth going back to.</div>' +
      SF.filters.bar('markets', { search: 'Search markets', count: list.length, noun: 'markets',
        facets: [{ key: 'when', label: 'Show', options: [['all', 'All'], ['upcoming', 'Coming up'],
          ['past', 'Been and gone'], ['home', 'Between markets']] }],
        sorts: [['', 'Newest first'], ['date', 'Oldest first'], ['-profit', 'Most profit'],
                ['-taken', 'Most taken'], ['-units', 'Most sold'], ['-costs', 'Most spent'], ['name', 'A–Z']] }) +
      '<div class="scroll"><table class="mktable"><tr class="mkhead">' + SF.filters.th('markets', 'name', 'Market') +
      SF.filters.th('markets', 'date', 'Date') +
      SF.filters.th('markets', 'units', v.units.charAt(0).toUpperCase() + v.units.slice(1), 'r') +
      SF.filters.th('markets', 'taken', 'Taken', 'r') + SF.filters.th('markets', 'costs', 'Costs', 'r') +
      SF.filters.th('markets', 'profit', 'Profit', 'r') + '</tr>' + rows +
      '<tr data-fempty="markets" style="display:none"><td colspan="6" class="empty">No market matches.</td></tr>' +
      '</table></div>' +
      (archived.length ? '<button class="ghost block" style="margin-top:12px" onclick="SFA.toggleArchived()">' +
        (showArchived ? 'Hide archived markets' : 'Show archived markets (' + archived.length + ')') + '</button>' +
        (showArchived ? '<div class="scroll" style="margin-top:10px"><table class="mktable">' +
          archived.map(mrow).join('') + '</table></div>' : '') : '') +
      '<div class="muted small" style="margin-top:10px">' + qty(d.stock.units, 'each') +
      ' in stock, worth ' + money(d.stock.value) + ' in what it cost to make.</div></div>';
  }

  function newMarket() {
    return '<div class="card"><h2>Add a market</h2>' +
      '<div class="sub">Each one keeps its own takings, costs and break-even.</div>' +
      // Name and date share a line on a wide screen and stack on a phone; the
      // place gets a full line so Google's suggestions have room to be read.
      '<div class="row"><div class="field" style="flex:2 1 220px"><label for="mn">Name</label>' +
        '<input id="mn" placeholder="Spring Craft Market"></div>' +
        '<div class="field" style="flex:1 1 150px"><label for="md">Date</label><input id="md" type="date"></div>' +
      '</div>' +
      '<div class="field place"><label for="ml">Where</label>' +
        '<input id="ml" placeholder="Start typing the place" autocomplete="off" maxlength="160" ' +
          'role="combobox" aria-autocomplete="list" aria-controls="ml-sug" aria-expanded="false" ' +
          'oninput="SFP.typed(this, event)" onkeydown="SFP.key(this, event)" onblur="SFP.blur(this)">' +
        '<div class="sug" id="ml-sug" role="listbox" hidden></div></div>' +
      '<button class="ghost" onclick="SFA.addMarket()">Add market</button></div>';
  }

  /* ==================================================================
     LABELS
     ================================================================== */

  var labelMode = 'labels';

  /* ------------------------------------------------------------------
     Labels as files, for a separate label printer: one PNG per product at
     the printer's label size and 300 dpi. Copies are set in the printer's app.
     ------------------------------------------------------------------ */
  function labelSize() { return SF.ls.get('sf.labelSize', 'nb-50x30'); }

  var lookDraft = null;         // changes not saved yet, shown in the preview as they are made

  /** The look every label is drawn with: the stall's, or what is being tried out. */
  var shareReady = null;          // labels made for the share sheet, waiting for a tap
  function sendLabels(files, d, late) {
    navigator.share({ files: files, title: d.profile.name + ' labels' }).then(function () {
      shareReady = null;
      var b = SF.el('sharebtn'); if (b) b.textContent = 'Send to printer app';
    }, function (e) {
      if (e && e.name === 'AbortError') return;            // they closed the share sheet
      if (late && e && e.name === 'NotAllowedError') {
        var b = SF.el('sharebtn'); if (b) b.textContent = 'Labels ready \u2014 tap to send';
        SF.toast('Labels ready. Tap Send again.');
        return;
      }
      shareReady = null;
      SF.toast('Sharing did not work here. Use Download instead.', true);
    });
  }
  function labelLook() {
    var d = SF.state.data.labels || {}, l = lookDraft || d.look || {};
    return { style: l.style || 'classic', contact: l.contact || '', logo: l.logo || '', price: !!l.price,
             base: SF.site };
  }

  /**
   * A logo for a thermal printer: shrink it, make it pure black and white,
   * and trim the empty edges. Resolves to a small PNG data URL.
   */
  function cleanLogo(file) {
    return new Promise(function (ok, fail) {
      var url = URL.createObjectURL(file), img = new Image();
      img.onload = function () {
        var tries = [420, 320, 240, 180];
        for (var t = 0; t < tries.length; t++) {
          var r = Math.min(1, tries[t] / Math.max(img.width, img.height));
          var w = Math.max(1, Math.round(img.width * r)), h = Math.max(1, Math.round(img.height * r));
          var c = document.createElement('canvas'); c.width = w; c.height = h;
          var x = c.getContext('2d');
          x.fillStyle = '#fff'; x.fillRect(0, 0, w, h); x.drawImage(img, 0, 0, w, h);
          var px = x.getImageData(0, 0, w, h), d = px.data, minX = w, minY = h, maxX = -1, maxY = -1;
          for (var i = 0; i < d.length; i += 4) {
            var dark = (0.299 * d[i] + 0.587 * d[i + 1] + 0.114 * d[i + 2]) < 150;
            d[i] = d[i + 1] = d[i + 2] = dark ? 0 : 255; d[i + 3] = 255;
            if (dark) {
              var k = i / 4, xx = k % w, yy = (k - xx) / w;
              if (xx < minX) minX = xx; if (xx > maxX) maxX = xx; if (yy < minY) minY = yy; if (yy > maxY) maxY = yy;
            }
          }
          if (maxX < 0) { URL.revokeObjectURL(url); fail(new Error('blank')); return; }
          x.putImageData(px, 0, 0);
          var tw = maxX - minX + 1, th = maxY - minY + 1, out = document.createElement('canvas');
          out.width = tw; out.height = th;
          out.getContext('2d').drawImage(c, minX, minY, tw, th, 0, 0, tw, th);
          var data = out.toDataURL('image/png');
          if (data.length < 58000 || t === tries.length - 1) {
            URL.revokeObjectURL(url);
            if (data.length >= 58000) { fail(new Error('too big')); return; }
            ok(data); return;
          }
        }
      };
      img.onerror = function () { URL.revokeObjectURL(url); fail(new Error('not a picture')); };
      img.src = url;
    });
  }

  function lookEditor() {
    if (!SF.can('settings')) return '';
    var l = labelLook();
    return '<details class="lookedit"' + (lookDraft ? ' open' : '') + '><summary>Change how the labels look</summary>' +
      '<div class="field"><label for="lkstyle">Style</label><select id="lkstyle" onchange="SFA.lookSet()">' +
        '<option value="classic"' + (l.style === 'classic' ? ' selected' : '') + '>Like printed jar labels: name curved on top, logo, QR bottom right</option>' +
        '<option value="simple"' + (l.style === 'simple' ? ' selected' : '') + '>Simple: QR on the left, name and price</option></select></div>' +
      '<div class="field"><label for="lkcontact">Contact lines on the label</label>' +
        '<textarea id="lkcontact" rows="3" maxlength="130" placeholder="Your name&#10;Mobile 0xx xxx xxxx" ' +
        'oninput="SFA.lookSet()">' + esc(l.contact) + '</textarea></div>' +
      '<div class="field"><label>Logo</label><div class="logorow">' +
        (l.logo ? '<img id="lklogo" src="' + l.logo + '" alt="The logo">' : '<span class="muted small">No logo yet.</span>') +
        '<label class="ghost sm filebtn">Choose a picture<input id="lkfile" type="file" accept="image/*" ' +
          'onchange="SFA.lookLogo(this)"></label>' +
        (l.logo ? '<button class="quiet" onclick="SFA.lookLogo(null)">remove</button>' : '') +
      '</div><div class="muted small">A clear picture of the logo on white works best. It is turned ' +
        'black and white for the printer.</div></div>' +
      '<label class="check"><input type="checkbox" id="lkprice"' + (l.price ? ' checked' : '') +
        ' onchange="SFA.lookSet()"> Print the price on the label</label>' +
      '<div class="row" style="margin-top:10px"><button onclick="SFA.lookSave()">Save the look</button>' +
        (lookDraft ? '<button class="ghost" onclick="SFA.lookCancel()">Undo changes</button>' : '') + '</div>' +
      '</details>';
  }

  /** How to print the downloaded picture from the NIIMBOT app, step by step. */
  function niimbotSteps() {
    var iphone = /iPhone|iPad|iPod/.test(navigator.userAgent || '');
    return '<ol class="steps">' +
      (iphone ? '<li>Tap <b>Send to printer app</b> below, then <b>Save Image</b>, so the label is in Photos.</li>'
              : '<li>Tap <b>PNG</b> next to a product (or Download ticked). It saves to your phone.</li>') +
      '<li>Open the <b>NIIMBOT</b> app and start a new label the same size as your roll.</li>' +
      '<li>Add a <b>Picture</b> (Image) and choose the label you saved.</li>' +
      '<li>Stretch it to fill the whole label, then <b>Print</b>. Set how many copies there.</li>' +
      '</ol>';
  }

  function labelFiles() {
    if (!window.SFL) return '';
    var key = labelSize(), groups = [];
    SFL.sizes.forEach(function (z) { if (groups.indexOf(z[5]) === -1) groups.push(z[5]); });
    return '<div class="card flat labelfiles"><h3>For a label printer</h3>' +
      '<div class="sub">Download each label as a picture at your printer\'s label size, then print ' +
        'it from the printer\'s own app. Set how many copies there.</div>' +
      '<div class="field"><label for="lsize">Printer and label size</label><select id="lsize" ' +
        'onchange="SF.ls.set(\'sf.labelSize\', this.value);SFA.labelPreview()">' +
        groups.map(function (g) {
          return '<optgroup label="' + esc(g) + '">' + SFL.sizes.filter(function (z) { return z[5] === g; })
            .map(function (z) {
              return '<option value="' + z[0] + '"' + (z[0] === key ? ' selected' : '') + '>' + esc(z[1]) + '</option>';
            }).join('') + '</optgroup>';
        }).join('') + '</select></div>' +
      '<div id="lsteps"' + (/^n[bd]-/.test(key) ? '' : ' style="display:none"') + '>' + niimbotSteps() + '</div>' +
      '<div id="lookbox">' + lookEditor() + '</div>' +
      '<div class="lprev"><img id="lprev" alt="How a downloaded label looks"><span id="lprevcap" class="muted small"></span></div>' +
      '<div class="row" style="margin-top:10px">' +
        '<button class="ghost" onclick="SFA.downloadTicked()">Download ticked (.zip)</button>' +
        (SFL.canShare() ? '<button class="ghost" id="sharebtn" onclick="SFA.shareTicked()">Send to printer app</button>' : '') +
      '</div><div class="muted small" style="margin-top:6px">Or tap <b>PNG</b> next to a product for just that one, or ' +
        '<b>Back</b> for its ingredients, allergens and dates.</div></div>';
  }

  function tickedProducts() {
    var d = SF.state.data.labels;
    return d ? d.products.filter(function (p) { var c = SF.el('c-' + p.id); return c && c.checked; }) : [];
  }

  function labelCats(d) {
    var seen = {}, out = [];
    d.products.forEach(function (p) { if (p.category && !seen[p.category]) { seen[p.category] = 1; out.push(p.category); } });
    return out.sort();
  }

  /** The products on screen in the label picker (all of them unless a filter narrows it). */
  function shownProducts() {
    var shown = {};
    SF.filters.visible('labels').forEach(function (r) {
      var c = r.querySelector('input[type=checkbox]');
      if (c) shown[c.id.slice(2)] = true;
    });
    return SF.state.data.labels.products.filter(function (p) {
      return !document.querySelector('[data-frow="labels"]') || shown[p.id];
    });
  }

  /* The picture is drawn as soon as the poster shows, so Share is answered at once.
     (An iPhone only opens the share sheet straight from a tap.) */
  var adPics = { key: '', feed: null, story: null, pdf: null };
  function preparePoster(info) {
    if (!window.SFL) return;
    var key = JSON.stringify(info);
    if (adPics.key === key && adPics.feed) return;
    adPics = { key: key, feed: null, story: null, pdf: null, info: info };
    // The stall's artwork (if it has any) first, so the picture is drawn once, in its final look.
    SFL.loadArt().then(function (art) {
      if (adPics.key !== key) return;
      var withArt = art ? Object.assign({}, info, { art: art }) : info;
      adPics.info = withArt;
      ['feed', 'story'].forEach(function (kind) {
        SFL.posterBlob(withArt, kind).then(function (b) {
          if (adPics.key !== key) return;
          adPics[kind] = b;
          if (kind === 'feed') applyPosterImg();
        }).catch(function () {});
      });
      if (art) SFL.posterPdf(withArt, 'feed').then(function (b) { if (adPics.key === key) adPics.pdf = b; }).catch(function () {});
    });
  }
  /** The designed poster, shown on screen and printed as the picture itself. */
  var posterUrl = '';
  function applyPosterImg() {
    var im = document.getElementById('posterimg');
    if (!im || !adPics.feed) return;
    if (posterUrl) URL.revokeObjectURL(posterUrl);
    posterUrl = URL.createObjectURL(adPics.feed);
    im.src = posterUrl;
  }
  function adFileName(kind) {
    var shop = String((adPics.info && adPics.info.shop) || 'poster').toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '');
    var what = String((adPics.info && (adPics.info.home ? 'order-any-time' : adPics.info.title)) || '')
      .toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '').slice(0, 30);
    return shop + '-' + what + '-' + (kind === 'story' ? 'status-1080x1920' : adPics.info && adPics.info.art ? 'post-1080x1500' : 'post-1080x1350') + '.png';
  }

  /** Which market's poster: remembered on this phone, else the soonest. */
  function posterChoice(d) {
    var list = d.markets || [], want = SF.ls.get('sf.posterFor', ''), pick = null;
    list.forEach(function (m) { if (m.id === want || (m.home && /^home$/i.test(want))) pick = m; });
    return pick || list[0] || null;
  }

  function posterPicker(d) {
    var pick = posterChoice(d);
    return '<div id="posterpick"' + (labelMode === 'poster' ? '' : ' style="display:none"') + '>' +
      ((d.markets || []).length
        ? '<div class="field"><label for="pfor">Poster for</label><select id="pfor" ' +
          'onchange="SF.ls.set(\'sf.posterFor\', this.value);SFA.drawLabels()">' +
          d.markets.map(function (m) {
            return '<option value="' + esc(m.id) + '"' + (pick && pick.id === m.id ? ' selected' : '') + '>' +
              esc(m.home ? 'Between markets (order any time)'
                         : m.name + (m.date ? ' · ' + prettyDate(m.date) : '')) + '</option>';
          }).join('') + '</select></div>'
        : '') + '</div>';
  }

  SF.screen({
    id: 'labels', title: 'QR labels', cap: 'labels',
    render: function (ctx) {
      var d = ctx.data;
      setTimeout(SFA.drawLabels, 0);
      return '<div class="wrap wide"><div id="controls">' +
        '<div class="card"><h2>QR labels</h2>' +
          '<div class="sub">One per item. Stick it on the lid or the tag — at the till you ' +
            'scan it instead of hunting through the screen.</div>' +
          '<div class="row" style="margin-bottom:12px">' +
            '<button id="tabL"' + (labelMode === 'labels' ? '' : ' class="ghost"') +
              ' onclick="SFA.labelMode(\'labels\')">Item labels</button>' +
            '<button id="tabP"' + (labelMode === 'poster' ? '' : ' class="ghost"') +
              ' onclick="SFA.labelMode(\'poster\')">Order posters</button>' +
          '</div>' + posterPicker(d) +
          '<div id="picker"' + (labelMode === 'labels' ? '' : ' style="display:none"') + '>' +
          SF.filters.bar('labels', { search: 'Search products', count: d.products.length, noun: 'products',
            facets: [{ key: 'cat', label: 'Category', options: [['all', 'All']].concat(
              labelCats(d).map(function (c) { return [c, c]; })) },
              { key: 'show', label: 'Show', options: [['all', 'All'], ['onsale', 'On sale'],
                ['hidden', 'Hidden']] }] }) +
          d.products.map(function (p) {
            return '<div class="pick"' + SF.filters.row('labels', {
                text: [p.name, p.variant, p.category, p.id].join(' '), cat: p.category || 'none',
                show: p.active ? 'onsale' : 'hidden' }) +
              '><input type="checkbox" id="c-' + p.id + '"' +
              (p.active ? ' checked' : '') + ' onchange="SFA.drawLabels()">' +
              '<div class="info"><b>' + esc(p.name) + '</b><span>' + esc(p.id) +
              (p.variant ? ' · ' + esc(p.variant) : '') + ' · ' + money(p.price) + '</span></div>' +
              '<button class="ghost sm dl" onclick="SFA.downloadLabel(\'' + p.id + '\')" ' +
                'aria-label="Download the label for ' + esc(p.name + (p.variant ? ' ' + p.variant : '')) + '">PNG</button>' +
              (p.type === 'package' ? '' : '<button class="ghost sm" data-id="' + esc(p.id) + '" ' +
                'onclick="SFA.backLabel(this.getAttribute(\'data-id\'))" aria-label="Back label for ' +
                esc(p.name + (p.variant ? ' ' + p.variant : '')) + '">Back</button>') +
              '<input type="number" min="1" max="60" id="n-' + p.id + '" value="' +
              Math.max(1, Math.min(24, Math.round(p.onHand) || 1)) +
              '" onchange="SFA.drawLabels()"></div>';
          }).join('') +
          '<div class="row" style="margin-top:12px">' +
            '<button class="ghost sm" onclick="SFA.tickAll(true)">Tick all</button>' +
            '<button class="ghost sm" onclick="SFA.tickAll(false)">Tick none</button>' +
            '<button class="ghost sm" onclick="SFA.each(1)">1 each</button>' +
          '</div>' + labelFiles() + '</div><div class="hr"></div>' +
          '<button class="block" onclick="window.print()">Print a sheet / save as PDF</button>' +
          '<p class="muted small" style="margin-top:9px;text-align:center">For an A4 sheet of ' +
            'labels. Choose <b>Save as PDF</b> as the printer to keep it.</p>' +
        '</div></div><div id="out"></div>' +
        '<div class="foot">StallFlow · labels</div></div>';
    }
  });

  /* ==================================================================
     BACK LABELS: ingredients, allergens, batch and best before. The words are
     kept per product name; the batch and date are for the jars being labelled now.
     ================================================================== */
  var backFor = null;
  function isoDay(d) {
    var p = function (x) { return (x < 10 ? '0' : '') + x; };
    return d.getFullYear() + '-' + p(d.getMonth() + 1) + '-' + p(d.getDate());
  }
  /** The date `months` after a yyyy-mm-dd day; the last day of a shorter month. */
  function addMonths(day, months) {
    var a = /^(\d{4})-(\d{2})-(\d{2})$/.exec(day || '');
    if (!a || !(months > 0)) return '';
    var y = Number(a[1]), m = Number(a[2]) - 1 + months, last = new Date(y, m + 1, 0).getDate();
    return isoDay(new Date(y, m, Math.min(Number(a[3]), last)));
  }
  function backText() {
    var v = function (id) { return String((SF.el(id) || {}).value || '').replace(/\s+/g, ' ').trim(); };
    return { name: backFor.name, size: backFor.variant && backFor.variant !== 'each' ? backFor.variant : '',
             ingredients: v('bkin'), allergens: v('bkal'), storage: v('bkst'), batch: v('bkba'),
             best: addMonths(v('bkmd'), Math.round(Number(v('bkmo')) || 0)), months: v('bkmo'),
             origin: v('bkor'), maker: v('bkmk') };
  }
  /** What the law wants on the label and is not filled in yet, in plain words. */
  function backMissing(f) {
    return [['ingredients', 'ingredients'], ['allergens', 'allergens (type None if there are none)'],
            ['batch', 'batch'], ['best', 'best before'], ['size', 'size'], ['origin', 'country'],
            ['maker', 'name and address']]
      .filter(function (x) { return !f[x[0]]; }).map(function (x) { return x[1]; });
  }

  /* ==================================================================
     SPECIALS LIST: customers who asked to hear about specials
     ================================================================== */
  SF.screen({
    id: 'specials', title: 'Specials list', cap: 'settings',
    render: function () {
      if (!SFA.specials || Date.now() - (SFA.specialsAt || 0) > 20000) setTimeout(SFA.loadSpecials, 0);
      return '<div class="wrap"><div id="specialsbox">' +
        (SFA.specials ? specialsHtml(SFA.specials)
                      : '<div class="card"><div class="loading">Fetching the list…</div></div>') +
        '</div><div class="foot">StallFlow · specials</div></div>';
    }
  });
  function specialsHtml(d) {
    var shop = SF.state.boot.profile.name;
    if (SFA.specialsMsg === undefined) {
      SFA.specialsMsg = 'Hi from ' + shop + '. \n\nReply STOP and we will not message you again.';
    }
    return '<div class="card"><h2>Specials list</h2>' +
      '<div class="sub">Customers who asked to hear about specials, when they ordered or at the till. Message only these ' +
        'people, and only about specials. If someone says stop, tap <b>Take off</b>: their name and number are wiped.</div>' +
      '<div class="field"><label for="spmsg">Message</label><textarea id="spmsg" rows="5" ' +
        'oninput="SFA.specialsMsg=this.value">' + esc(SFA.specialsMsg) + '</textarea>' +
        '<div class="muted small">Tap WhatsApp next to a name and it opens with this message ready. You send it.</div></div>' +
      (d.people.length ? d.people.map(function (p) {
        return '<div class="rowitem"><div class="who"><b>' + esc(p.name) + '</b><span>since ' + esc(p.since) + '</span></div>' +
          '<button class="sm" data-id="' + esc(p.id) + '" onclick="SFA.messageSpecials(this.getAttribute(\'data-id\'))">WhatsApp</button> ' +
          '<button class="ghost sm" data-id="' + esc(p.id) + '" onclick="SFA.dropSpecials(this.getAttribute(\'data-id\'))">Take off</button></div>';
      }).join('') : '<div class="empty">Nobody has asked yet.</div>') + '</div>';
  }

  /* ==================================================================
     SETTINGS
     ================================================================== */

  SF.screen({
    id: 'settings', title: 'Settings', cap: 'settings',
    render: function () {
      var b = SF.state.boot, p = b.profile;
      var plugins = (b.plugins || []).map(function (pl) {
        var vals = SF.settingsOf(pl.id);
        return '<div class="card flat" style="border:1px solid var(--rule);margin-bottom:10px">' +
          '<div style="display:flex;gap:10px;align-items:baseline">' +
          '<h3 style="flex:1">' + esc(pl.name) + '</h3>' +
          '<span class="tag">v' + esc(pl.version) + '</span></div>' +
          (pl.settings || []).map(function (s) {
            return '<div class="field" style="margin-top:10px"><label for="ps-' + pl.id + '-' +
              s.key + '">' + esc(s.label) + '</label>' +
              '<input id="ps-' + pl.id + '-' + s.key + '" type="' +
              (s.type === 'number' ? 'number' : 'text') + '" step="any" value="' +
              esc(vals[s.key]) + '">' +
              (s.help ? '<div class="muted small" style="margin-top:4px">' + esc(s.help) +
                '</div>' : '') + '</div>';
          }).join('') +
          ((pl.settings || []).length
            ? '<button class="ghost sm" onclick="SFA.savePlugin(\'' + pl.id + '\')">Save</button>'
            : '<div class="muted small">Nothing to configure.</div>') +
          '</div>';
      }).join('');

      return '<div class="wrap">' +
        '<div class="card"><h2>The stall</h2>' +
          '<div class="sub">What customers see on the order page and the labels.</div>' +
          '<div class="field"><label for="sn">Name</label>' +
            '<input id="sn" value="' + esc(p.name) + '"></div>' +
          '<div class="field"><label for="st">Tagline</label>' +
            '<input id="st" value="' + esc(p.tagline || '') + '"></div>' +
          '<div class="field"><label for="sw">WhatsApp</label>' +
            '<input id="sw" type="tel" inputmode="tel" placeholder="066 123 4567" value="' + esc(p.whatsapp || '') + '"></div>' +
          '<div class="field"><label for="so">Your first name, as customers see it</label>' +
            '<input id="so" maxlength="30" placeholder="Marian" value="' + esc(p.ownerName || '') + '">' +
            '<div class="muted small">Customers get a button to send their order to you on WhatsApp, ' +
            'so you can confirm it and send your banking details.</div></div>' +
          '<div class="field"><label for="sc">Colour</label>' +
            '<input id="sc" type="color" value="' + esc(p.colour) + '" style="height:52px"></div>' +
          '<button class="block" onclick="SFA.saveProfile()">Save</button></div>' +

        '<div class="card"><h2>Handing orders over</h2>' +
          '<div class="toggle" style="margin:0"><div><div class="t">Separate Collect queue ' +
            (b.collect ? 'on' : 'off') + '</div><div class="s">' +
            (b.collect ? 'People pay at the till, then fetch their order from the Collect screen.'
                       : 'Tapping Paid at the till also hands the order over. No Collect screen.') +
            '</div></div><button class="' + (b.collect ? 'bad' : 'ok') + ' sm" ' +
            'onclick="SFA.setCollect(' + (b.collect ? 'false' : 'true') + ')">' +
            (b.collect ? 'Switch off' : 'Switch on') + '</button></div></div>' +
        bottleCard(b.bottles) +
        clientsCard(b.clients) +

        (b.auth && b.auth.google
          ? '<div class="card"><h2>Who can do what</h2>' +
              '<div class="sub">Everyone signs in with their own Google account.</div>' +
              '<button class="ghost block" onclick="SF.go(\'people\')">Manage people</button></div>'
          : '<div class="card"><h2>Who can do what</h2>' +
          '<div class="sub">A PIN each. The server checks the role on every change, so a ' +
            'cashier cannot change prices even with the link.</div>' +
          ['owner', 'manager', 'cashier', 'viewer'].map(function (r) {
            return '<div class="row" style="align-items:flex-end;margin-bottom:8px">' +
              '<div class="field" style="margin:0"><label for="pin-' + r + '">' + r + '</label>' +
              '<input id="pin-' + r + '" type="tel" inputmode="numeric" placeholder="new PIN"></div>' +
              '<div style="flex:none"><button class="ghost" onclick="SFA.setPin(\'' + r +
              '\')">Set</button></div></div>';
          }).join('') +
          '<div class="muted small">owner: everything · manager: everything but PINs · ' +
            'cashier: sell and hand over · viewer: numbers only</div></div>') +

        // Only the StallFlow administrator (the builder), never the stall's own owner or staff.
        (SF.can('people') && SF.state.boot && SF.state.boot.me && SF.state.boot.me.admin
          ? '<div class="card"><h2>Claude as your helper</h2>' +
            '<div class="sub">Connect Claude, so when a message comes in on WhatsApp to add stock, ' +
            'remove something or sort out a problem, Claude can do it for you. It can only add or ' +
            'take off stock, add products, change prices, switch products off and read problem ' +
            'reports. Never money, orders, PINs or who has access, and everything it does is ' +
            'recorded as Claude.</div>' +
            '<button class="ghost block" onclick="SFA.claudeConnector()">Set up or switch off</button></div>' +
            '<div class="card"><h2>ChatGPT for artwork</h2>' +
            '<div class="sub">Let ChatGPT read the shop\'s name, colours, label look, products, prices and ' +
            'order links, so it can make posts, posters, labels and price lists. It cannot see cost prices, ' +
            'money, orders or customers, and the only thing it can save is a short design note, shown here.</div>' +
            '<button class="ghost block" onclick="SFA.designConnector()">Set up or switch off</button></div>'
          : '') +

        '<div class="card"><h2>Plugins</h2>' +
          '<div class="sub">Switched on by the market type. Each one adds behaviour the ' +
            'core does not have.</div>' + (plugins || '<div class="empty">None on.</div>') +
        '</div>' +

        '<div class="card"><h2>This phone</h2>' +
          '<div class="row"><button class="ghost" onclick="SF.toggleTheme()">Light / dark</button>' +
          '<button class="ghost" onclick="SFA.density()">Comfortable / compact</button></div>' +
          '<div class="hr"></div>' +
          '<button class="ghost block" onclick="SFA.forget()">Clear this phone\'s cache</button>' +
          '<div class="muted small" style="margin-top:8px">Only clears what is stored here. ' +
            'Anything still waiting to sync is kept.</div></div>' +
        '<div class="foot">StallFlow ' + esc(b.version) + '</div></div>';
    }
  });

  /* ==================================================================
     PEOPLE — who may sign in, and as what
     ================================================================== */

  var ROLE_HELP = {
    owner: 'Everything, including adding people. This is an admin.',
    manager: 'Selling, stock, prices, costs and the numbers.',
    cashier: 'Selling, handing over orders and counting the tin at the end of the day.',
    viewer: 'Sees the numbers only.'
  };

  SF.screen({
    id: 'people', title: 'People', cap: 'people',
    render: function () {
      if (!(SF.state.boot.auth && SF.state.boot.auth.google)) {
        return '<div class="wrap"><div class="card"><h2>People</h2>' +
          '<div class="sub">This stall still uses PINs. People appears once Google ' +
          'sign-in is switched on.</div></div></div>';
      }
      // Show the last list straight away and refresh it quietly, so the page
      // does not blank to "Fetching…" and lose its place on every redraw.
      if (!SFA.people || Date.now() - (SFA.peopleAt || 0) > 20000) setTimeout(SFA.loadPeople, 0);
      return '<div class="wrap"><div id="peoplebox">' +
        (SFA.people ? peopleHtml(SFA.people)
                    : '<div class="card"><div class="loading">Fetching the list…</div></div>') +
        '</div><div class="foot">StallFlow · people</div></div>';
    }
  });

  function roleSelect(id, current) {
    return '<select id="' + id + '">' + ['owner', 'manager', 'cashier', 'viewer'].map(function (r) {
      return '<option value="' + r + '"' + (r === current ? ' selected' : '') + '>' +
        r.charAt(0).toUpperCase() + r.slice(1) + '</option>';
    }).join('') + '</select>';
  }

  function peopleHtml(d) {
    var me = SF.state.user;
    var rows = d.people.map(function (p, i) {
      var self = p.email === me;
      return '<div class="card flat" style="border:1px solid var(--rule);margin-bottom:10px"' +
        SF.filters.row('people', { text: [p.email, p.name, p.role].join(' '), role: p.role,
                                   show: p.active ? 'on' : 'off' },
                       { name: String(p.email).toLowerCase(), seen: p.lastSeen || '' }) + '>' +
        '<div style="display:flex;gap:10px;align-items:baseline;flex-wrap:wrap">' +
          '<b class="who-email">' + esc(p.email) + '</b>' +
          '<span class="tag' + (p.active ? ' ok' : '') + '">' + (p.active ? 'can sign in' : 'off') +
          '</span></div>' +
        '<div class="muted small" style="margin:2px 0 10px">' + esc(p.name || '') +
          (p.lastSeen ? ' · last in ' + esc(p.lastSeen) : ' · not signed in yet') + '</div>' +
        (self ? '<div class="muted small">This is you.</div>' :
          '<div class="field" style="margin:0 0 10px"><label for="pr-' + i + '">Role</label>' +
            roleSelect('pr-' + i, p.role) + '</div>' +
          '<div class="peoplebtns">' +
            '<button class="ghost" onclick="SFA.savePerson(' + i + ', true)">Save role</button>' +
            '<button class="' + (p.active ? 'bad' : 'ok') + '" onclick="SFA.savePerson(' + i + ', ' +
              (p.active ? 'false' : 'true') + ')">' + (p.active ? 'Switch off' : 'Switch on') + '</button>' +
          '</div>') +
        '</div>';
    }).join('');

    return '<div class="card"><h2>Add someone</h2>' +
        '<div class="sub">They sign in with Google using exactly this address. It does not ' +
          'have to be Gmail: any email they have made a Google account with works.</div>' +
        '<div class="field"><label for="pe">Their Google account email</label>' +
          '<input id="pe" type="email" autocomplete="off" placeholder="name@example.com"></div>' +
        '<div class="field"><label for="prole">Role</label>' + roleSelect('prole', 'cashier') +
        '</div>' +
        '<button class="block" onclick="SFA.addPerson()">Add</button>' +
        '<div class="muted small" style="margin-top:10px">' +
          Object.keys(ROLE_HELP).map(function (r) {
            return '<b>' + r + '</b>: ' + esc(ROLE_HELP[r]);
          }).join('<br>') + '</div></div>' +
      '<div class="card"><h2>Who has access</h2>' +
        '<div class="sub">Changes apply on their next tap. Nobody needs to sign in again.</div>' +
        d.admins.map(function (a) {
          return '<div class="rowitem"><div class="who"><b>' + esc(a) + '</b>' +
            '<span>StallFlow admin · owner on every stall</span></div>' +
            '<span class="tag ok">always</span></div>';
        }).join('') +
        SF.filters.bar('people', { search: 'Search people', count: d.people.length, noun: 'people',
          facets: [{ key: 'role', label: 'Role', options: [['all', 'All'], ['owner', 'Owner'],
                     ['manager', 'Manager'], ['cashier', 'Cashier'], ['viewer', 'Viewer']] },
                   { key: 'show', label: 'Show', options: [['all', 'All'], ['on', 'Can sign in'], ['off', 'Switched off']] }],
          sorts: [['', 'As added'], ['name', 'A–Z']] }) +
        (rows || '<div class="empty" style="margin-top:10px">Nobody else yet.</div>') +
        '<div class="empty" data-fempty="people" style="display:none">Nobody matches.</div>' +
      '</div>';
  }

  function drawPeople(d, force) {
    SFA.people = d;
    SFA.peopleAt = Date.now();
    var box = SF.el('peoplebox'), typing = SF.el('pe');
    // A quiet refresh must not wipe an address that is half typed.
    if (box && (force || !(typing && typing.value))) box.innerHTML = peopleHtml(d);
  }

  /* ==================================================================
     HEALTH
     ================================================================== */

  SF.screen({
    id: 'health', title: 'Health check', cap: 'reports',
    render: function () {
      setTimeout(SFA.loadHealth, 0);
      return '<div class="wrap"><div id="healthbox">' +
        '<div class="card"><div class="loading">Checking…</div></div></div>' +
        '<div class="foot">StallFlow · health</div></div>';
    }
  });

  /* ==================================================================
     FAILED QUEUE
     ================================================================== */

  var WHAT = {
    sell: 'A sale', markPaid: 'Marking an order paid', markCollected: 'Handing an order over',
    addBatch: 'A costing run', setPrice: 'A price change', adjustStock: 'A stock adjustment',
    saveProduct: 'A product', addExpense: 'A cost', deleteExpense: 'Removing a cost',
    setActive: 'Hiding or showing a product', addMarket: 'A new market', reportIssue: 'A problem report',
    savePerson: 'A change to who has access',
    setActiveMarket: 'Changing the live market', setPreordersOpen: 'Opening or closing pre-orders',
    setHomeOrders: 'Orders between markets', setCollectStep: 'The Collect screen',
    saveLabelLook: 'The label look',
    undoSale: 'Undoing a sale', cancelOrder: 'Cancelling an order',
    reopenMarket: 'Reopening a market', 'cashup.record': 'A cash-up',
    saveClient: 'Saving a client', editClient: 'A change to a client', removeClient: 'Removing a client',
    setClients: 'Switching the client list on or off',
    saveBottles: 'Money off for empty bottles', saveCourier: 'Courier to you', markSent: 'Sending an order by courier',
    editMarket: 'Changing a market', setMarketOrders: 'Pre-orders for one market',
    archiveMarket: 'Archiving a market', deleteMarket: 'Deleting a market'
  };

  SF.screen({
    id: 'failed', title: 'Did not go through', cap: 'sell',
    render: function () {
      var failed = SF.outbox.failed();
      if (!failed.length) {
        return '<div class="wrap"><div class="card"><div class="empty">' +
          'Nothing outstanding. Everything you did has gone up.</div>' +
          '<button class="ghost block" onclick="SF.go(\'till\')">Back to the till</button>' +
          '</div></div>';
      }
      return '<div class="wrap"><div class="card"><h2>These did not go through</h2>' +
        '<div class="sub">The server refused them — usually because something changed while ' +
          'you had no signal. Nothing was lost and nothing was applied.</div>' +
        failed.map(function (o) {
          return '<div class="rowitem"><div class="who"><b>' +
            esc(WHAT[o.action] || o.action) + '</b><span>' + esc(o.message || 'Refused') +
            ' · ' + SF.clock(o.at) + '</span></div>' +
            '<button class="ghost sm" onclick="SFA.forget1(\'' + o.opId + '\')">Clear</button>' +
            '</div>';
        }).join('') +
        '<div class="hr"></div>' +
        '<button class="ghost block" onclick="SF.go(\'till\')">Back to the till</button>' +
        '</div></div>';
    }
  });

  /* ==================================================================
     REPORT A PROBLEM — goes to the Issues tab and, once connected, for a fix
     ================================================================== */

  SF.screen({
    id: 'report', title: 'Report a problem', cap: 'report',
    render: function () {
      var failed = SF.outbox.failed().length;
      return '<div class="wrap"><div class="card"><h2>Report a problem</h2>' +
        '<div class="sub">Something wrong, confusing or missing? Say what you were doing and ' +
          'what happened. It is saved and looked into, and a fix is suggested. ' +
          'Nothing changes in the live till until Jacques approves it.</div>' +
        '<div class="field"><label for="rmsg">What went wrong?</label>' +
          '<textarea id="rmsg" rows="6" maxlength="1000" ' +
            'placeholder="I tapped Take payment and it stayed on the same screen…"></textarea></div>' +
        '<div class="notice warn" style="border-radius:10px;margin:0 0 12px">Reports can be seen ' +
          'publicly. Please do not type customer names or phone numbers.</div>' +
        (failed ? '<div class="muted small" style="margin-bottom:10px">' + failed +
          ' change' + (failed === 1 ? '' : 's') + ' that did not go through will be included.</div>' : '') +
        '<button class="block" onclick="SFA.sendReport()">Send report</button>' +
        SF.supportButton() +
        '<div class="foot">StallFlow · report</div></div></div>';
    }
  });

  /* ==================================================================
     Behaviour
     ================================================================== */

  function findMarket(id) {
    var d = SF.state.data.numbers, m = null;
    ((d && d.history) || []).forEach(function (x) { if (String(x.id) === String(id)) m = x; });
    return m;
  }
  /** Change a market everywhere this phone shows it (the optimistic half of a write). */
  function eachMarket(id, fn) {
    ['numbers', 'till'].forEach(function (v) {
      var d = SF.state.data[v];
      if (d) ['markets', 'history', 'allMarkets'].forEach(function (k) {
        (d[k] || []).forEach(function (m) { if (String(m.id) === String(id)) fn(m); });
      });
    });
  }

  window.SFA = {
    askRelease: function () {
      SF.openSheet('<h2>Release unpaid reservations?</h2>' +
        '<div class="sub" style="margin-bottom:14px">Every order for this market that has not ' +
        'been paid is cancelled and its stock goes back on the shelf. Use it for no-shows or ' +
        'fake orders.</div>' +
        '<div class="row"><button class="ghost" onclick="SF.closeSheet()">Keep them</button>' +
        '<button class="bad" style="flex:2" onclick="SFA.release()">Release them</button></div>');
    },
    release: function () {
      SF.closeSheet();
      var d = SF.state.data.numbers;
      return SF.post({ action: 'releaseUnpaid', opId: SF.uid('op'), marketId: (d && d.marketId) || '' }).then(function (res) {
        if (!res || res.ok === false) { SF.toast((res && res.message) || 'That did not work.', true); return; }
        SF.toast(res.released + ' released');
        SF.load('numbers');
      }).catch(function () { SF.toast('No signal. Try again when you have some.', true); });
    },
    backLabel: function (id) {
      var d = SF.state.data.labels, p = d && SF.find(d.products, id);
      if (!p) return;
      backFor = p;
      var all = d.facts || { by: {} }, f = all.by[String(p.name).trim().toLowerCase()] || {}, today = isoDay(new Date());
      var may = SF.can('settings'), ro = may ? '' : ' readonly';
      var box = function (bid, label, value, hint) {
        return '<div class="field"><label for="' + bid + '">' + label + '</label><textarea id="' + bid + '" rows="2"' + ro +
          ' placeholder="' + esc(hint) + '" oninput="SFA.backDraw()">' + esc(value || '') + '</textarea></div>';
      };
      SF.openSheet('<h2>Back label</h2><div class="sub">' + esc(p.name + (p.variant ? ' ' + p.variant : '')) +
          '. The words are kept for every size of it.</div>' +
        box('bkin', 'Ingredients, most first', f.ingredients, 'Fruit, sugar, lemon juice') +
        box('bkal', 'Allergens', f.allergens, 'Such as wheat, milk, egg, nuts, sulphites. Or: None') +
        box('bkst', 'How to keep it', f.storage, 'Keep in the fridge once opened') +
        '<div class="row"><div class="field"><label for="bkmd">Made on</label>' +
          '<input id="bkmd" type="date" value="' + today + '" oninput="SFA.backDraw()"></div>' +
        '<div class="field"><label for="bkmo">Good for, months</label><input id="bkmo" type="number" min="0" max="60"' + ro +
          ' value="' + esc(f.months || '') + '" oninput="SFA.backDraw()"></div>' +
        '<div class="field"><label for="bkba">Batch</label><input id="bkba" maxlength="20" value="' +
          today.slice(2).replace(/-/g, '') + '" oninput="SFA.backDraw()"></div></div>' +
        box('bkmk', 'Who made it, with the street address', all.maker, 'Name, street, town') +
        '<div class="field"><label for="bkor">Country</label><input id="bkor" maxlength="60"' + ro + ' value="' +
          esc(all.origin || '') + '" placeholder="Product of South Africa" oninput="SFA.backDraw()"></div>' +
        '<div class="lprev"><img id="bkprev" alt="How the back label looks"></div>' +
        '<div class="muted small" id="bknote" style="margin:8px 0"></div>' +
        '<div class="row">' + (may ? '<button class="ghost" onclick="SFA.backSave()">Save the words</button>' : '') +
          '<button id="bkdl" onclick="SFA.backDownload()">Download</button></div>');
      SFA.backDraw();
    },
    backDraw: function () {
      if (!backFor || !SF.el('bkprev')) return;
      var f = backText(), key = labelSize(), cv = SFL.backCanvas(f, key), miss = backMissing(f), z = SFL.size(key);
      SF.el('bkprev').style.display = cv ? '' : 'none';
      if (cv) SF.el('bkprev').src = cv.toDataURL('image/png');
      SF.el('bkdl').disabled = !cv;
      SF.el('bknote').textContent = z[2] + ' × ' + z[3] + ' mm. ' +
        (cv ? '' : 'Too many words for this size: choose a bigger label on the page behind this. ') +
        (miss.length ? 'Still to fill in: ' + miss.join(', ') + '.' : 'Everything is filled in.');
    },
    backSave: function () {
      var f = backText(), d = SF.state.data.labels, months = Math.round(Number(f.months) || 0);
      SF.write('saveLabelFacts', { name: f.name, ingredients: f.ingredients, allergens: f.allergens, storage: f.storage,
                                   months: months, maker: f.maker, origin: f.origin }, function () {
        d.facts = d.facts || { by: {} };
        d.facts.by[String(f.name).trim().toLowerCase()] = { ingredients: f.ingredients, allergens: f.allergens,
                                                             storage: f.storage, months: months };
        d.facts.maker = f.maker; d.facts.origin = f.origin;
      });
      SF.toast('Saved for every size of ' + f.name);
    },
    backDownload: function () {
      var key = labelSize(), p = backFor;
      SFL.backPng(backText(), key).then(function (b) {
        SFL.save(b, SFL.fileName(p, key).replace(/\.png$/, '-back.png'));
        SF.toast('Saved ' + p.name + ' back label');
      }, function () { SF.toast('Could not make that label.', true); });
    },
    specials: null,
    loadSpecials: function () {
      SF.get('specials').then(function (res) {
        var box = SF.el('specialsbox');
        if (!box) return;
        if (!res || res.ok === false) throw new Error('refused');
        SFA.specials = res.data; SFA.specialsAt = Date.now();
        if (document.activeElement !== SF.el('spmsg') || !SF.el('spmsg')) box.innerHTML = specialsHtml(res.data);
      }).catch(function () {
        var box = SF.el('specialsbox');
        if (box && !SFA.specials) box.innerHTML = '<div class="card"><div class="empty">Could not fetch the list. This needs signal.</div></div>';
      });
    },
    messageSpecials: function (id) {
      var p = SFA.specials && SF.find(SFA.specials.people, id);
      if (!p) return;
      var n = String(p.phone).replace(/\D/g, '');
      if (/^0\d{9}$/.test(n)) n = '27' + n.slice(1);
      window.open('https://wa.me/' + n + '?text=' + encodeURIComponent(SFA.specialsMsg || ''), '_blank', 'noopener');
    },
    dropSpecials: function (id) {
      SF.write('removeFromSpecials', { id: id }, function () {
        if (SFA.specials) SFA.specials.people = SFA.specials.people.filter(function (p) { return p.id !== id; });
        SFA.specialsAt = Date.now();
      });
      SF.toast('Taken off the list');
    },
    people: null,
    loadPeople: function (force) {
      SF.get('people').then(function (res) {
        if (!SF.el('peoplebox')) return;
        if (!res || res.ok === false) {
          SF.el('peoplebox').innerHTML = '<div class="card"><div class="empty">' +
            esc((res && res.message) || 'Could not fetch the list. This needs signal.') +
            '</div></div>';
          return;
        }
        drawPeople(res.data, force === true);
      }).catch(function () {
        if (SF.el('peoplebox')) SF.el('peoplebox').innerHTML = '<div class="card"><div class="empty">' +
          'Could not fetch the list. This needs signal.</div></div>';
      });
    },
    addPerson: function () {
      var email = String(SF.el('pe').value || '').trim().toLowerCase();
      if (!/^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(email)) {
        SF.toast('Type their full email address.', true); return;
      }
      SFA.sendPerson({ email: email, role: SF.el('prole').value, active: true }, 'Added ' + email);
    },
    savePerson: function (i, active) {
      var p = SFA.people && SFA.people.people[i];
      if (!p) return;
      var role = SF.el('pr-' + i) ? SF.el('pr-' + i).value : p.role;
      SFA.sendPerson({ email: p.email, role: role, active: active },
        active ? 'Saved' : p.email + ' is switched off');
    },
    sendPerson: function (payload, done) {
      // Sent directly, not through the outbox: access changes need an answer now,
      // and a refusal (e.g. changing your own access) must be shown, not queued.
      SF.post({ action: 'savePerson', opId: SF.uid('op'), email: payload.email,
                role: payload.role, active: payload.active }).then(function (res) {
        if (!res || res.ok === false) {
          SF.toast((res && res.message) || 'That did not save.', true); return;
        }
        SF.toast(done);
        SFA.loadPeople(true);
      }).catch(function () { SF.toast('No signal. Try again when you have some.', true); });
    },
    pickMarket: function (id) { SF.state.marketId = id; SF.load('numbers'); },
    makeLive: function () {
      SF.write('setActiveMarket', { marketId: SF.state.marketId });
      SF.toast('This is the live market now.');
    },
    toggleArchived: function () { showArchived = !showArchived; SF.render(); },
    /** The Edit menu of one market: its details, pre-orders for it, archive, delete. */
    editMarket: function (id) {
      var h = findMarket(id);
      if (!h) { SF.toast('That market is not on this phone yet. Try again in a moment.', true); return; }
      var did = esc(h.id), on = h.orders !== false;
      SF.openSheet('<h2>Edit ' + esc(h.name) + '</h2>' +
        '<div class="field"><label for="emn">Name</label><input id="emn" maxlength="60" value="' + esc(h.name) + '"></div>' +
        '<div class="field"><label for="emd">Date</label><input id="emd" type="date" value="' + esc(h.date || '') + '"></div>' +
        '<div class="field"><label for="eml">Where</label><input id="eml" maxlength="160" value="' + esc(h.location || '') + '"></div>' +
        '<button class="block" data-id="' + did + '" onclick="SFA.saveMarket(this.getAttribute(\'data-id\'))">Save</button>' +
        (h.archived ? '' : '<div class="toggle" style="margin:14px 0 0"><div><div class="t">Pre-orders for this market are ' +
          (on ? 'on' : 'off') + '</div><div class="s">' + (on ? 'Customers can order on its own page until its day.'
            : 'Its order page turns people away and offers your other markets.') + '</div></div>' +
          '<button class="' + (on ? 'bad' : 'ok') + ' sm" data-id="' + did + '" data-on="' + (on ? '' : '1') +
          '" onclick="SFA.marketOrders(this.getAttribute(\'data-id\'), !!this.getAttribute(\'data-on\'))">' +
          (on ? 'Switch off' : 'Switch on') + '</button></div>') +
        '<div class="hr"></div>' +
        (h.archived
          ? '<button class="ghost block" data-id="' + did + '" onclick="SFA.archiveMarket(this.getAttribute(\'data-id\'), false)">Bring back from the archive</button>'
          : '<button class="ghost block" data-id="' + did + '" onclick="SFA.askArchive(this.getAttribute(\'data-id\'))">Archive</button>' +
            '<div class="muted small" style="margin:4px 0 10px">Hidden from the till and the lists. Its sales and costs stay in the numbers.</div>') +
        (h.canDelete
          ? '<button class="bad block" data-id="' + did + '" onclick="SFA.askDelete(this.getAttribute(\'data-id\'))">Delete</button>'
          : '<div class="muted small">' + (h.unpaid ? 'It has unpaid reservations' : 'It has sales, costs or stock moves') +
            ', so it cannot be deleted. Archive it instead.</div>') +
        '<button class="quiet block" style="margin-top:8px" onclick="SF.closeSheet()">Close</button>');
    },
    saveMarket: function (id) {
      var name = String(SF.el('emn').value || '').trim(), date = SF.el('emd').value, where = SF.el('eml').value;
      if (name.length < 2) { SF.toast('Give the market a name.', true); return; }
      SF.closeSheet();
      SF.write('editMarket', { id: id, name: name, date: date, location: where }, function () {
        eachMarket(id, function (m) { m.name = name; m.date = date; m.location = where; });
      });
      SF.toast('Saved');
    },
    /** Courier to you: switch on, the fees, the starting number of jars, and the bank details shown after ordering. */
    courierSetup: function () {
      SF.get('courierSettings').then(function (r) {
        var res = r && r.data;
        if (!res || !res.ok) { SF.toast('Could not reach the shop. This needs signal.', true); return; }
        var e = res.eft || {};
        function f(id, label, val, extra) {
          return '<div class="field"><label for="' + id + '">' + label + '</label><input id="' + id + '" ' + (extra || '') +
            ' maxlength="60" value="' + esc(val) + '"></div>';
        }
        SF.openSheet('<h2>Courier to you</h2>' +
          '<div class="sub">For orders between markets. Customers pick a locker or an address and pay the courier fee on top, by EFT.</div>' +
          '<div class="toggle" style="margin:0 0 12px"><div><div class="t">Courier</div></div>' +
            '<select id="cron"><option value="no"' + (res.on ? '' : ' selected') + '>Off</option>' +
            '<option value="yes"' + (res.on ? ' selected' : '') + '>On</option></select></div>' +
          f('crnm', 'Courier name (shown to customers)', res.name) +
          f('crlf', 'Fee to a locker, in rand (blank: not offered)', res.lockerFee, 'inputmode="decimal"') +
          f('craf', 'Fee to an address, in rand (blank: not offered)', res.addressFee, 'inputmode="decimal"') +
          f('crmj', 'Courier starts from this many jars', res.minJars, 'inputmode="numeric"') +
          '<h3 style="margin:14px 0 6px">Where customers pay (EFT)</h3>' +
          f('crbk', 'Bank', e.bank) + f('crho', 'Account holder', e.holder) +
          f('crac', 'Account number', e.account, 'inputmode="numeric"') + f('crbr', 'Branch code', e.branch) +
          f('crty', 'Account type', e.type) +
          '<button class="block" onclick="SFA.courierSave()">Save</button>' +
          '<button class="quiet block" style="margin-top:8px" onclick="SF.closeSheet()">Close</button>');
      }).catch(function () { SF.toast('Could not reach the shop. This needs signal.', true); });
    },
    courierSave: function () {
      var v = function (id) { return String(SF.el(id).value || '').trim(); };
      var body = { on: v('cron') === 'yes', name: v('crnm'), lockerFee: v('crlf'), addressFee: v('craf'), minJars: v('crmj'),
        eft: { bank: v('crbk'), holder: v('crho'), account: v('crac'), branch: v('crbr'), type: v('crty') } };
      SF.closeSheet();
      SF.write('saveCourier', body);
      SF.toast(body.on ? 'Courier to you is on' : 'Courier to you is off');
    },
    marketOrders: function (id, open) {
      SF.closeSheet();
      SF.write('setMarketOrders', { id: id, open: open }, function () {
        eachMarket(id, function (m) { m.orders = open; });
      });
      SF.toast(open ? 'Pre-orders for this market are on' : 'Pre-orders for this market are off');
    },
    askArchive: function (id) {
      var h = findMarket(id);
      if (!h) return;
      if (h.live) { SF.closeSheet(); SF.toast('This is the live market. Make another market live first.', true); return; }
      if (h.unpaid) { SFA.askReleaseFor(id, 'archive'); return; }
      SF.openSheet('<h2>Archive ' + esc(h.name) + '?</h2>' +
        '<div class="sub" style="margin-bottom:14px">It goes off the till, the order pages and the market lists. ' +
        'Its sales and costs stay in the numbers, under Show archived markets. You can bring it back.</div>' +
        '<div class="row"><button class="ghost" onclick="SF.closeSheet()">Keep it</button>' +
        '<button style="flex:2" data-id="' + esc(id) + '" onclick="SFA.archiveMarket(this.getAttribute(\'data-id\'), true)">Archive it</button></div>');
    },
    archiveMarket: function (id, on) {
      SF.closeSheet();
      SF.write('archiveMarket', { id: id, archived: on }, function () {
        eachMarket(id, function (m) { m.archived = on; });
        var t = SF.state.data.till;
        if (t && on) ['markets', 'allMarkets', 'running'].forEach(function (k) {
          if (t[k]) t[k] = t[k].filter(function (m) { return String(m.id) !== String(id); });
        });
      });
      SF.toast(on ? 'Archived. It is under Show archived markets.' : 'Back from the archive.');
    },
    askDelete: function (id) {
      var h = findMarket(id);
      if (!h) return;
      if (h.live) { SF.closeSheet(); SF.toast('This is the live market. Make another market live first.', true); return; }
      if (h.unpaid) { SFA.askReleaseFor(id, 'delete'); return; }
      SF.openSheet('<h2>Delete ' + esc(h.name) + '?</h2>' +
        '<div class="sub" style="margin-bottom:14px">It has no sales, costs or reservations, so nothing is lost. ' +
        'This cannot be undone.</div>' +
        '<div class="row"><button class="ghost" onclick="SF.closeSheet()">Keep it</button>' +
        '<button class="bad" style="flex:2" data-id="' + esc(id) + '" onclick="SFA.deleteMarket(this.getAttribute(\'data-id\'))">Delete it</button></div>');
    },
    deleteMarket: function (id) {
      SF.closeSheet();
      SF.write('deleteMarket', { id: id }, function () {
        ['numbers', 'till'].forEach(function (v) {
          var d = SF.state.data[v];
          if (d) ['markets', 'history', 'allMarkets', 'running'].forEach(function (k) {
            if (d[k]) d[k] = d[k].filter(function (m) { return String(m.id) !== String(id); });
          });
        });
      });
      SF.toast('Market deleted.');
    },
    /** A market with unpaid reservations: release them (stock back on the shelf) before archiving. */
    askReleaseFor: function (id, then) {
      var h = findMarket(id);
      SF.openSheet('<h2>Unpaid reservations first</h2>' +
        '<div class="sub" style="margin-bottom:14px">' + esc(h.name) + ' has ' + h.unpaid + ' unpaid reservation' +
        (h.unpaid === 1 ? '' : 's') + ' (' + money(h.unpaidTotal) + '). Releasing cancels ' +
        (h.unpaid === 1 ? 'it' : 'them') + ' and puts the stock back on the shelf.' +
        (then === 'delete' ? ' The market can then be archived (it has had orders, so it cannot be deleted).' : '') +
        '</div><div class="row"><button class="ghost" onclick="SF.closeSheet()">Not now</button>' +
        '<button class="bad" style="flex:2" data-id="' + esc(id) + '" onclick="SFA.releaseFor(this.getAttribute(\'data-id\'))">Release them</button></div>');
    },
    releaseFor: function (id) {
      SF.closeSheet();
      // Needs an answer now (it moves stock), so it is not queued: no signal, nothing happens.
      SF.post({ action: 'releaseUnpaid', opId: SF.uid('op'), marketId: id }).then(function (res) {
        if (!res || res.ok === false) { SF.toast((res && res.message) || 'That did not work.', true); return; }
        SF.toast(res.released + ' released. You can archive it now.');
        SF.load('numbers');
      }).catch(function () { SF.toast('No signal. Try again when you have some.', true); });
    },
    reopenMarket: function (id) {
      SF.write('reopenMarket', { id: id });
      SF.toast('Market reopened. It is back on the till.');
    },
    setCollect: function (on) {
      SF.write('setCollectStep', { on: on }, function () { SF.state.boot.collect = on; });
      SF.ls.set('sf.boot', SF.state.boot);
      SF.toast(on ? 'Collect screen is on' : 'Collect screen is off: Paid hands the order over');
    },
    setClients: function (on) {
      SF.write('setClients', { on: on }, function () { SF.state.boot.clients.on = on; });
      SF.ls.set('sf.boot', SF.state.boot);
      SF.toast(on ? 'You can save clients after a sale' : 'The client list is off');
    },
    saveBottles: function (on) {
      var each = Number(SF.el('bte').value);
      if (!(each > 0 && each <= 100)) { SF.toast('Type the amount off for one bottle, from R1 to R100.', true); return; }
      SF.write('saveBottles', { on: on, each: each }, function () {
        SF.state.boot.bottles = { on: on, each: each };
        if (SF.state.data.till) SF.state.data.till.bottleOff = on ? each : 0;
      });
      SF.ls.set('sf.boot', SF.state.boot);
      SF.toast(on ? 'Empty bottles: ' + money(each) + ' off each' : 'Money off for empty bottles is off');
    },
    togglePre: function (open) {
      SF.write('setPreordersOpen', { open: open }, function () {
        var d = SF.state.data.numbers;
        if (d) { d.preordersOpen = open; d.preordersOn = open; }
      });
      SF.toast(open ? 'Pre-orders are on' : 'Pre-orders are off');
    },
    toggleHome: function (open) {
      SF.write('setHomeOrders', { open: open }, function () {
        var d = SF.state.data.numbers;
        if (d) d.homeOrders = open;
      });
      SF.toast(open ? 'Orders between markets are on' : 'Orders between markets are off');
    },
    /** Everything for sending one market's order form out: WhatsApp, the picture, the poster. */
    shareMarket: function (id) {
      var d = SF.state.data.numbers, m = null;
      ((d && d.history) || []).concat((d && d.markets) || []).forEach(function (x) { if (String(x.id) === String(id)) m = x; });
      if (!m) { SF.toast('That market is not on this phone yet. Try again in a moment.', true); return; }
      var pr = (SF.state.boot && SF.state.boot.profile) || {}, home = String(id).toUpperCase() === 'HOME';
      var info = { shop: pr.name || 'Our stall', tagline: pr.tagline || '', home: home, title: m.name,
        when: m.date ? prettyDate(m.date) : '', where: m.location || '', link: orderLink(id),
        colour: pr.colour, ink: pr.ink, paper: pr.paper };
      preparePoster(info);
      var did = esc(id);
      SF.openSheet('<h2>' + (home ? 'Between markets' : esc(m.name)) + '</h2>' +
        '<div class="sub">The order form for this market: ' + esc(orderLink(id)) + '</div>' +
        '<button class="ok block" data-id="' + did + '" onclick="SFA.waShare(this.getAttribute(\'data-id\'))">Send on WhatsApp</button>' +
        '<div class="adbtns">' +
          (window.SFL && SFL.canShare() ? '<button class="ghost" onclick="SFA.sharePoster()">Share the picture</button>' : '') +
          '<button class="ghost" onclick="SFA.downloadPoster(\'feed\')">Download for Facebook and Instagram</button>' +
          '<button class="ghost" onclick="SFA.downloadPoster(\'story\')">Download for WhatsApp Status</button>' +
          (window.STALLFLOW && STALLFLOW.posterArt ? '<button class="ghost" onclick="SFA.downloadPdf()">Download the PDF (the link taps through)</button>' : '') +
          '<button class="ghost" data-id="' + did + '" onclick="SF.closeSheet();SFA.openPoster(this.getAttribute(\'data-id\'))">Open the printable poster</button>' +
        '</div>' +
        '<button class="quiet block" style="margin-top:8px" onclick="SF.closeSheet()">Done</button>');
    },

    /** The order link, ready typed in WhatsApp: pick who gets it there. */
    waShare: function (id) {
      var d = SF.state.data.numbers || SF.state.data.labels, link = orderLink(id), m = null;
      ((d && d.markets) || []).forEach(function (x) { if (String(x.id) === String(id) || (x.home && /^home$/i.test(id))) m = x; });
      if (!m && /^home$/i.test(id)) m = { id: 'HOME', home: true };
      window.open('https://wa.me/?text=' + encodeURIComponent(adMessage(m, link)), '_blank', 'noopener');
    },
    downloadPoster: function (kind) {
      var b = adPics[kind];
      if (!b) { SF.toast('One moment, the picture is being made. Tap again.'); return; }
      SFL.save(b, adFileName(kind));
      SF.toast('Saved. Post it from your gallery.');
    },
    /** The poster as a PDF: its QR and the link at the foot open the order page when tapped. */
    downloadPdf: function () {
      var b = adPics.pdf;
      if (!b) { SF.toast('One moment, the PDF is being made. Tap again.'); return; }
      SFL.save(b, adFileName('feed').replace(/\.png$/, '.pdf'));
      SF.toast('Saved. The link opens when someone taps it.');
    },
    /** The picture itself into WhatsApp, Facebook and the rest, from the phone's share sheet. */
    sharePoster: function () {
      var b = adPics.feed;
      if (!b) { SF.toast('One moment, the picture is being made. Tap again.'); return; }
      var file = new File([b], adFileName('feed'), { type: 'image/png' });
      var link = adPics.info && adPics.info.link;
      navigator.share({ files: [file], text: adMessage(adPics.info && { home: adPics.info.home, name: adPics.info.title,
        date: '' }, link), title: (adPics.info && adPics.info.shop) || '' })
        .catch(function (e) {
          if (e && e.name === 'AbortError') return;
          SF.toast('Sharing did not work here. Use Download instead.', true);
        });
    },
    shareLink: function (id) {
      var url = orderLink(id), name = (SF.state.boot && SF.state.boot.profile.name) || 'our stall';
      if (navigator.share) {
        navigator.share({ title: name, text: 'Order ahead from ' + name + ':', url: url })
          .catch(function () { /* they closed the share sheet */ });
      } else SFA.copyLink(id);
    },
    copyLink: function (id) {
      var url = orderLink(id);
      var done = function () { SF.toast('Link copied'); };
      var byHand = function () {
        var box = SF.el('olink');
        if (box && window.getSelection) {
          var r = document.createRange(); r.selectNodeContents(box);
          var sel = window.getSelection(); sel.removeAllRanges(); sel.addRange(r);
        }
        SF.toast('Press and hold the link to copy it.');
      };
      if (navigator.clipboard && navigator.clipboard.writeText) {
        navigator.clipboard.writeText(url).then(done, byHand);
      } else byHand();
    },
    openPoster: function (id) {
      SF.ls.set('sf.posterFor', String(id).toUpperCase() === 'HOME' ? 'home' : String(id));
      labelMode = 'poster';
      SF.go('labels');
    },
    addExpense: function () {
      var desc = SF.el('ed').value, amt = SF.el('ea').value;
      if (String(desc).trim().length < 2) { SF.toast('What was the money for?', true); return; }
      if (!(Number(amt) > 0)) { SF.toast('Enter the amount.', true); return; }
      var cat = SF.el('ec').value, n = Number(amt);
      SF.write('addExpense', { marketId: SF.state.marketId, description: desc, amount: amt, category: cat }, function () {
        var d = SF.state.data.numbers;
        if (!d) return;
        (d.expenses = d.expenses || []).push({ id: 'new-' + Date.now(), description: String(desc).trim(), amount: n, category: cat });
        if (d.summary) { d.summary.expenses += n; d.summary.profit -= n; }
        (d.history || []).forEach(function (h) { if (h.id === d.marketId) { h.expenses += n; h.profit -= n; } });
      });
      SF.toast('Added');
    },
    petrolCalc: function () {
      var c = petrolCost(), out = SF.el('pout');
      if (!out) return;
      out.textContent = c ? c.km + ' km is ' + (Math.round(c.litres * 10) / 10) + ' litres, about ' + money(c.amount) + '.' : '';
    },
    petrolFromKm: function () {
      var c = petrolCost();
      if (!c) { SF.toast('Type the km and the price of a litre.', true); return; }
      SF.ls.set('sf.petrolLitre', SF.el('pl').value);
      SF.el('ed').value = 'Petrol (' + c.km + ' km)';
      SF.el('ea').value = c.amount.toFixed(2);
      SF.el('ec').value = 'Travel';
      SF.toast('Check it, then tap Add this cost');
    },
    dropExpense: function (id) {
      var d = SF.state.data.numbers, x = d && d.expenses ? SF.find(d.expenses, id) : null;
      // What it is goes with the id, so the shop never removes a different cost than the one tapped.
      SF.write('deleteExpense', x ? { expenseId: id, description: x.description, amount: x.amount } : { expenseId: id }, function () {
        if (!x) return;
        d.expenses = d.expenses.filter(function (e) { return e !== x; });
        if (d.summary) { d.summary.expenses -= x.amount; d.summary.profit += x.amount; }
        (d.history || []).forEach(function (h) { if (h.id === d.marketId) { h.expenses -= x.amount; h.profit += x.amount; } });
      });
    },
    sendReport: function () {
      var box = SF.el('rmsg'), msg = String(box.value || '').trim();
      if (msg.length < 5) { SF.toast('Say what went wrong, in a sentence or two.', true); return; }
      var failed = SF.outbox.failed().slice(0, 5).map(function (o) {
        return { action: o.action, message: o.message || '' };
      });
      // Queued like any other change, so a report made with no signal is kept
      // on the phone and goes up by itself later.
      SF.write('reportIssue', {
        message: msg, screen: SF.state.from || '', failed: failed,
        ua: (navigator.userAgent || '').slice(0, 120), online: SF.state.online !== false
      });
      box.value = '';
      SF.toast(SF.state.online === false
        ? 'Saved on this phone. It goes by itself when there is signal.'
        : 'Report sent. Thank you.');
      SF.go(SF.state.from && SF.state.from !== 'report' ? SF.state.from : 'till');
    },
    addMarket: function () {
      var n = SF.el('mn').value;
      if (String(n).trim().length < 2) { SF.toast('Give the market a name.', true); return; }
      var date = SF.el('md').value, where = SF.el('ml').value;
      // Show it in every market list straight away, as "saving", so it is
      // there to choose even before the server (or the signal) has answered.
      // The real id replaces this once the write goes through and the screens reload.
      var temp = { id: 'pending-' + Date.now(), name: String(n).trim(), date: date,
                   location: where, pending: true };
      SF.write('addMarket', { name: n, date: date, location: where }, function () {
        ['numbers', 'till'].forEach(function (v) {
          var d = SF.state.data[v];
          if (d && d.markets) d.markets.splice(Math.max(d.markets.length - 1, 0), 0, temp);
        });
      });
      SF.el('mn').value = ''; SF.el('md').value = ''; SF.el('ml').value = '';
      SF.toast('Market added. Its order page and poster are ready.');
      // Once it has reached the sheet (so it has its real id), offer to send the order form out.
      var wantName = String(n).trim(), tries = 0;
      (function offer() {
        if (++tries > 14 || !SF.state.online) return;
        if (SF.outbox.pending().length) { setTimeout(offer, 800); return; }
        SF.load('numbers').then(function () {
          var list = (SF.state.data.numbers && SF.state.data.numbers.history) || [], found = null;
          list.forEach(function (h) { if (h.name === wantName && (h.date || '') === (date || '')) found = h; });
          if (found && SF.state.view === 'numbers') SFA.shareMarket(found.id);
          else if (!found) setTimeout(offer, 800);
        });
      })();
    },

    lookSet: function () {
      var l = labelLook();
      lookDraft = { style: SF.el('lkstyle').value, contact: SF.el('lkcontact').value,
                    logo: l.logo, price: SF.el('lkprice').checked };
      SFA.labelPreview();
    },
    lookLogo: function (input) {
      var l = labelLook();
      var keep = function (logo) {
        lookDraft = { style: l.style, contact: SF.el('lkcontact').value, logo: logo, price: SF.el('lkprice').checked };
        var box = SF.el('lookbox'); if (box) box.innerHTML = lookEditor();
        SFA.labelPreview();
      };
      if (!input) { keep(''); return; }
      var f = input.files && input.files[0];
      if (!f) return;
      cleanLogo(f).then(keep, function (e) {
        SF.toast(e && e.message === 'too big' ? 'That picture is too detailed. Try a simpler one.'
                 : e && e.message === 'blank' ? 'Nothing dark found in that picture.'
                 : 'That file is not a picture.', true);
      });
    },
    lookSave: function () {
      var l = lookDraft || labelLook(), d = SF.state.data.labels;
      SF.write('saveLabelLook', { style: l.style, contact: l.contact, logo: l.logo, price: !!l.price }, function () {
        if (d) d.look = { style: l.style, contact: l.contact, logo: l.logo, price: !!l.price };
      });
      lookDraft = null;
      var box = SF.el('lookbox'); if (box) box.innerHTML = lookEditor();
      SFA.labelPreview();
      SF.toast('Label look saved');
    },
    lookCancel: function () {
      lookDraft = null;
      var box = SF.el('lookbox'); if (box) box.innerHTML = lookEditor();
      SFA.labelPreview();
    },
    labelPreview: function () {
      var img = SF.el('lprev'), d = SF.state.data.labels;
      if (!img || !d || !window.SFL) return;
      var p = tickedProducts()[0] || d.products[0];
      if (!p) return;
      var key = labelSize(), z = SFL.size(key), look = labelLook();
      SFL.useLogo(look.logo).then(function () {
        img.src = SFL.canvas(p, key, d.profile.name, look).toDataURL('image/png');
      });
      img.style.aspectRatio = z[2] + ' / ' + z[3];
      SF.el('lprevcap').textContent = 'How each label downloads · ' + z[2] + ' × ' + z[3] + ' mm · ' + z[4] + ' dpi';
      var steps = SF.el('lsteps');
      if (steps) steps.style.display = /^n[bd]-/.test(key) ? '' : 'none';
    },
    downloadLabel: function (id) {
      var d = SF.state.data.labels, p = d && SF.find(d.products, id), key = labelSize();
      if (!p) return;
      var look = labelLook();
      SFL.useLogo(look.logo).then(function () { return SFL.png(p, key, d.profile.name, look); }).then(function (b) {
        SFL.save(b, SFL.fileName(p, key));
        SF.toast('Saved ' + p.name + ' label');
      }, function () { SF.toast('Could not make that label.', true); });
    },
    downloadTicked: function () {
      var d = SF.state.data.labels, list = tickedProducts(), key = labelSize();
      if (!list.length) { SF.toast('Tick at least one product.', true); return; }
      SF.toast('Making ' + list.length + ' label' + (list.length === 1 ? '' : 's') + '…');
      var look = labelLook();
      SFL.useLogo(look.logo).then(function () { return Promise.all(list.map(function (p) {
        return SFL.pngBytes(p, key, d.profile.name, look).then(function (bytes) {
          return { name: SFL.fileName(p, key), bytes: bytes };
        });
      })); }).then(function (files) {
        var shop = String(d.profile.name || 'labels').toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '');
        SFL.save(SFL.zip(files), shop + '-labels-' + key + '.zip');
        SF.toast('Saved ' + files.length + ' label' + (files.length === 1 ? '' : 's') + ' in one .zip');
      }, function () { SF.toast('Could not make the labels.', true); });
    },
    /* An iPhone opens the share sheet only straight from a tap, and making many
       labels can take longer than that allows. Then the labels are kept, the
       button says they are ready, and the next tap sends them at once. */
    shareTicked: function () {
      var d = SF.state.data.labels, list = tickedProducts(), key = labelSize();
      if (!list.length) { SF.toast('Tick at least one product.', true); return; }
      var look = labelLook(), btn = SF.el('sharebtn');
      var sig = key + '|' + list.map(function (p) { return p.id; }).join(',') + '|' +
        look.style + look.price + look.contact + String(look.logo || '').length;
      if (shareReady && shareReady.sig === sig) { sendLabels(shareReady.files, d, false); return; }
      shareReady = null;
      if (btn) btn.textContent = 'Send to printer app';
      SF.toast('Making ' + list.length + ' label' + (list.length === 1 ? '' : 's') + '…');
      SFL.useLogo(look.logo).then(function () { return Promise.all(list.map(function (p) {
        return SFL.png(p, key, d.profile.name, look).then(function (b) {
          return new File([b], SFL.fileName(p, key), { type: 'image/png' });
        });
      })); }).then(function (files) {
        shareReady = { sig: sig, files: files };
        sendLabels(files, d, true);
      }, function () { SF.toast('Could not make the labels.', true); });
    },
    labelMode: function (m) {
      labelMode = m;
      SF.el('tabL').className = m === 'labels' ? '' : 'ghost';
      SF.el('tabP').className = m === 'poster' ? '' : 'ghost';
      SF.el('picker').style.display = m === 'labels' ? '' : 'none';
      if (SF.el('posterpick')) SF.el('posterpick').style.display = m === 'poster' ? '' : 'none';
      SFA.drawLabels();
    },
    tickAll: function (on) {
      shownProducts().forEach(function (p) {
        var c = SF.el('c-' + p.id); if (c) c.checked = on;
      });
      SFA.drawLabels();
    },
    each: function (n) {
      shownProducts().forEach(function (p) {
        var i = SF.el('n-' + p.id); if (i) i.value = n;
      });
      SFA.drawLabels();
    },
    drawLabels: function () {
      var d = SF.state.data.labels, out = SF.el('out');
      if (!d || !out) return;
      SFA.labelPreview();
      if (labelMode === 'poster') {
        var pick = posterChoice(d);
        if (!pick) {
          out.innerHTML = '<div class="card"><div class="empty">No market is taking orders right ' +
            'now. Add one under Numbers › New market and its poster appears here.</div></div>';
          return;
        }
        var link = orderLink(pick.id);
        preparePoster(posterInfo(d, pick));
        out.innerHTML = '<div class="card noprint"><b>' +
          (pick.home ? 'The between-markets poster' : 'The poster for ' + esc(pick.name)) + '</b> ' +
          '<span class="muted small">— the QR opens this market\'s own order page. Print it for the ' +
          'entrance, or send it out the week before.</span>' +
          '<button class="ok block" style="margin-top:12px" data-id="' + esc(pick.id) + '" ' +
            'onclick="SFA.waShare(this.getAttribute(\'data-id\'))">Send the link on WhatsApp</button>' +
          '<div class="adbtns">' +
            (window.SFL && SFL.canShare() ? '<button class="ghost" id="adshare" onclick="SFA.sharePoster()">Share the picture</button>' : '') +
            '<button class="ghost" onclick="SFA.downloadPoster(\'feed\')">Download for Facebook and Instagram</button>' +
            '<button class="ghost" onclick="SFA.downloadPoster(\'story\')">Download for WhatsApp Status</button>' +
          (window.STALLFLOW && STALLFLOW.posterArt ? '<button class="ghost" onclick="SFA.downloadPdf()">Download the PDF (the link taps through)</button>' : '') +
          '</div></div>' +
          (window.STALLFLOW && STALLFLOW.posterArt
            ? '<div class="poster designed"><img id="posterimg" alt="Poster for ' + esc(pick.name) + '"></div>'
            : '<div class="poster"><h1>' + esc(d.profile.name) + '</h1>' +
          '<div class="tag2">' + esc(d.profile.tagline || '') + '</div>' +
          '<div class="mkt">' + (pick.home
            ? 'Order any time<br><span>We arrange the collection with you</span>'
            : esc(pick.name) + (pick.date ? '<br><span>' + esc(prettyDate(pick.date)) +
              (pick.location ? ' · ' + esc(pick.location) : '') + '</span>'
              : pick.location ? '<br><span>' + esc(pick.location) + '</span>' : '')) + '</div>' +
          '<div class="qr">' + QR.svg(link, { ec: 'H', border: 2 }) + '</div>' +
          '<div class="cta">' + (pick.home ? 'SCAN TO ORDER' : 'SCAN TO ORDER AHEAD') + '</div>' +
          '<div class="sub2">' + (pick.home ? 'Reserve now — pay when you collect.'
                                            : 'Reserve now — pay at the stall.') +
            '<br>No app, no account.</div>' +
          '<div class="url">' + esc(link) + '</div></div>');
        applyPosterImg();
        return;
      }
      var cards = [], n = 0;
      d.products.forEach(function (p) {
        var c = SF.el('c-' + p.id);
        if (!c || !c.checked) return;
        var many = Math.max(1, Math.min(60, Math.floor(Number(SF.el('n-' + p.id).value) || 1)));
        var svg = QR.svg(SF.site + '?p=' + encodeURIComponent(p.id), { ec: 'L', border: 2 });
        for (var i = 0; i < many; i++) {
          cards.push('<div class="label"><div class="shopname">' + esc(d.profile.name) +
            '</div><div class="nm">' + esc(p.name) + '</div>' +
            '<div class="vr">' + esc(p.variant || ' ') + '</div>' +
            '<div class="qr">' + svg + '</div>' +
            '<div class="code">' + esc(p.name.toUpperCase()) + ' · ' + esc(p.id) + '</div>' +
            '<div class="pr">' + money(p.price) +
            (p.unit !== 'each' ? ' / ' + esc(p.unit) : '') + '</div></div>');
          n++;
        }
      });
      out.innerHTML = n
        ? '<div class="card noprint" style="padding:12px"><b>' + n + ' labels</b> ' +
          '<span class="muted small">— ' + Math.ceil(n / 24) + ' A4 page' +
          (Math.ceil(n / 24) === 1 ? '' : 's') + '. Each names the product under its code, ' +
          'so a sheet of a hundred cannot get mixed up.</span></div>' +
          '<div id="sheet"><div class="labels">' + cards.join('') + '</div></div>'
        : '<div class="card"><div class="empty">Tick at least one product.</div></div>';
    },

    saveProfile: function () {
      SF.write('saveProfile', { name: SF.el('sn').value, tagline: SF.el('st').value,
                                whatsapp: SF.el('sw').value, ownerName: SF.el('so').value,
                                colour: SF.el('sc').value });
      SF.state.boot.profile.name = SF.el('sn').value;
      SF.state.boot.profile.colour = SF.el('sc').value;
      document.documentElement.style.setProperty('--brand', SF.el('sc').value);
      SF.toast('Saved');
    },
    setPin: function (role) {
      var pin = SF.el('pin-' + role).value;
      if (String(pin).replace(/\D/g, '').length < 4) {
        SF.toast('A PIN needs at least 4 digits.', true); return;
      }
      SF.write('setPin', { role: role, pin: pin });
      SF.el('pin-' + role).value = '';
      SF.toast('PIN set for ' + role);
    },
    savePlugin: function (id) {
      var values = {};
      (SF.state.boot.plugins || []).forEach(function (p) {
        if (p.id !== id) return;
        (p.settings || []).forEach(function (s) {
          var input = SF.el('ps-' + id + '-' + s.key);
          values[s.key] = s.type === 'number' ? Number(input.value) : input.value;
        });
      });
      SF.state.boot.settings = SF.state.boot.settings || {};
      SF.state.boot.settings[id] = values;
      SF.write('savePluginSettings', { plugin: id, values: values });
      SF.toast('Saved');
    },
    density: function () {
      var now = document.documentElement.getAttribute('data-density');
      var next = now === 'compact' ? 'comfortable' : 'compact';
      document.documentElement.setAttribute('data-density', next);
      SF.ls.set('sf.density', next);
    },
    forget: function () {
      SF.cache.clear();
      SF.toast('Cache cleared — pulling fresh numbers');
      SF.load(SF.state.view);
    },
    forget1: function (opId) { SF.outbox.remove(opId); SF.render(); },

    /** Claude as a connector: the owner makes (or ends) the key. It is shown once. */
    claudeConnector: function () {
      SF.get('assistantStatus').then(function (res) {
        var st = res && res.data;
        if (!st) { SF.toast('Could not reach the shop. This needs signal.', true); return; }
        SF.openSheet('<h2>Claude as your helper</h2>' +
          '<div class="sub">' + (st.on
            ? 'On since ' + esc(st.since || '?') + (st.lastUsed ? ' \u00b7 last used ' + esc(String(st.lastUsed).slice(0, 16).replace('T', ' ')) + ' (UTC)' : ' \u00b7 not used yet')
            : 'Off. Claude cannot see or change anything here.') + '</div>' +
          '<div id="claudekey"></div><div id="claudebtns">' + SFA.claudeButtons(st.on) + '</div>' +
          '<button class="quiet block" style="margin-top:8px" onclick="SF.closeSheet()">Close</button>');
      }).catch(function () { SF.toast('Could not reach the shop. This needs signal.', true); });
    },
    claudeButtons: function (on) {
      return '<button class="ok block" onclick="SFA.claudeKey(' + (on ? 'true' : 'false') + ')">' +
          (on ? 'Make a new address (the old one stops working)' : 'Switch on and make the address') + '</button>' +
        (on ? '<button class="bad block" style="margin-top:8px" onclick="SFA.claudeOff()">Switch off</button>' : '');
    },
    claudeKey: function (again) {
      if (again && !window.confirm('The old address will stop working straight away. Make a new one?')) return;
      SF.get('assistantKey').then(function (res) {
        var d = res;                       // a change answers {ok, key} directly
        if (!d || !d.ok || !d.key) throw new Error('refused');
        var api = (window.STALLFLOW && STALLFLOW.api) || '';
        var url = api + (api.indexOf('?') === -1 ? '?' : '&') + 'mcp=' + d.key;
        var box = SF.el('claudekey');
        if (box) box.innerHTML =
          '<div class="card flat" style="border:2px solid var(--warn);margin:12px 0">' +
          '<b>Your connector address. It is shown only now.</b>' +
          '<div class="linkbox" id="claudeurl" style="margin-top:8px;overflow-wrap:anywhere">' + esc(url) + '</div>' +
          '<button class="ok block" style="margin-top:8px" data-url="' + esc(url) + '" onclick="SFA.copyText(this.getAttribute(\'data-url\'))">Copy the address</button>' +
          '<ol class="small" style="margin:10px 0 0 18px;line-height:1.5">' +
            '<li>Open the Claude app, then Settings \u203a Connectors \u203a Add custom connector.</li>' +
            '<li>Name it StallFlow and paste the address.</li>' +
            '<li>Anyone with this address can change your stock, so do not post or forward it. ' +
              'If it leaks, switch it off here.</li>' +
            '<li>To stay signed in with Google instead (nothing to paste into Claude, nothing to lapse): put the part after ' +
              'mcp= in the Claude sign-in relay as the secret STALL_KEY, and add the relay\u2019s /mcp address in Claude (see the setup guide).</li></ol></div>';
        var bt = SF.el('claudebtns'); if (bt) bt.innerHTML = SFA.claudeButtons(true);
      }).catch(function () { SF.toast('That did not go through. Try again with signal.', true); });
    },
    claudeOff: function () {
      SF.get('assistantOff').then(function (res) {
        if (!res || !res.ok) throw new Error('refused');
        SF.closeSheet(); SF.toast('Claude is switched off.');
      }).catch(function () { SF.toast('That did not go through. Try again with signal.', true); });
    },
    /** ChatGPT as a design connector: the administrator makes (or ends) its own key. Shown once. */
    designConnector: function () {
      SF.get('designStatus').then(function (res) {
        var st = res && res.data;
        if (!st || st.ok === false) { SF.toast((st && st.message) || 'Could not reach the shop. This needs signal.', true); return; }
        SF.openSheet('<h2>ChatGPT for artwork</h2>' +
          '<div class="sub">' + (st.on
            ? 'On since ' + esc(st.since || '?') + (st.lastUsed ? ' \u00b7 last used ' + esc(String(st.lastUsed).slice(0, 16).replace('T', ' ')) + ' (UTC)' : ' \u00b7 not used yet')
            : 'Off. ChatGPT cannot see anything here.') + '</div>' +
          (st.note ? '<div class="card flat" style="margin:10px 0"><b>Latest design note</b>' +
            '<div class="small" style="margin-top:4px;white-space:pre-wrap">' + esc(st.note) + '</div>' +
            '<div class="small muted">' + esc(String(st.noteAt || '').slice(0, 16).replace('T', ' ')) + ' (UTC)</div></div>' : '') +
          '<div id="designkey"></div><div id="designbtns">' + SFA.designButtons(st.on) + '</div>' +
          '<button class="quiet block" style="margin-top:8px" onclick="SF.closeSheet()">Close</button>');
      }).catch(function () { SF.toast('Could not reach the shop. This needs signal.', true); });
    },
    designButtons: function (on) {
      return '<button class="ok block" onclick="SFA.designKey(' + (on ? 'true' : 'false') + ')">' +
          (on ? 'Make a new key (the old one stops working)' : 'Switch on and make the key') + '</button>' +
        (on ? '<button class="bad block" style="margin-top:8px" onclick="SFA.designOff()">Switch off</button>' : '');
    },
    designKey: function (again) {
      if (again && !window.confirm('The old key will stop working straight away. Make a new one?')) return;
      var site = location.origin + location.pathname;
      SF.get('designKey', { site: site }).then(function (res) {
        var d = res;
        if (!d || !d.ok || !d.key) throw new Error('refused');
        var box = SF.el('designkey');
        if (box) box.innerHTML =
          '<div class="card flat" style="border:2px solid var(--warn);margin:12px 0">' +
          '<b>The ChatGPT key. It is shown only now.</b>' +
          '<div class="linkbox" style="margin-top:8px;overflow-wrap:anywhere">' + esc(d.key) + '</div>' +
          '<button class="ok block" style="margin-top:8px" data-k="' + esc(d.key) + '" onclick="SFA.copyText(this.getAttribute(\'data-k\'))">Copy the key</button>' +
          '<ol class="small" style="margin:10px 0 0 18px;line-height:1.5">' +
            '<li>Put it in the ChatGPT sign-in relay as the secret STALL_KEY (see the setup guide).</li>' +
            '<li>ChatGPT never sees this key: it signs in with Google, and the relay adds the key.</li>' +
            '<li>Do not post or forward it. If it leaks, switch it off here.</li></ol></div>';
        var bt = SF.el('designbtns'); if (bt) bt.innerHTML = SFA.designButtons(true);
      }).catch(function () { SF.toast('That did not go through. Try again with signal.', true); });
    },
    designOff: function () {
      SF.get('designOff').then(function (res) {
        if (!res || !res.ok) throw new Error('refused');
        SF.closeSheet(); SF.toast('ChatGPT is switched off.');
      }).catch(function () { SF.toast('That did not go through. Try again with signal.', true); });
    },
    copyText: function (text) {
      if (navigator.clipboard && navigator.clipboard.writeText) {
        navigator.clipboard.writeText(text).then(function () { SF.toast('Copied'); },
          function () { SF.toast('Press and hold the address to copy it.'); });
      } else SF.toast('Press and hold the address to copy it.');
    },

    backupNow: function () {
      var b = SF.el('backupnow');
      if (b) { b.disabled = true; b.textContent = 'Backing up\u2026'; }
      SF.get('backupNow').then(function (res) {
        if (b) { b.disabled = false; b.textContent = 'Back up now'; }
        var d = res && res.data;
        // The server answered. If it refused, show its reason; only a lost connection is "signal".
        if (!d || d.ok === false) { SF.toast((d && d.message) || (res && res.message) || 'The backup was refused.', true); return; }
        SF.toast('Backed up: ' + d.tabs + ' tabs' + (d.skipped && d.skipped.length ? '. Skipped: ' + d.skipped.join(', ') : ''));
        SFA.loadHealth();
      }).catch(function () {
        if (b) { b.disabled = false; b.textContent = 'Back up now'; }
        SF.toast('No answer from the server. Check your signal and try again.', true);
      });
    },
    loadHealth: function () {
      SF.get('health').then(function (res) {
        var box = SF.el('healthbox');
        if (!box) return;
        if (!res || res.ok === false) {
          box.innerHTML = '<div class="card"><div class="empty">Could not reach the shop. ' +
            'This check needs signal.</div></div>';
          return;
        }
        var h = res.data;
        box.innerHTML =
          '<div class="card"><h2>Health check</h2>' +
            '<div class="sub">What to look at before you trust the numbers.</div>' +
            '<div class="grid g2" style="margin-bottom:12px">' +
              figure('Version', esc(h.version), 'schema ' + h.schema.at + ' of ' + h.schema.expected) +
              figure('Market type', esc(h.preset), (h.plugins.filter(function (p) {
                return p.on; }).length) + ' plugins on') +
              figure('Place search', window.SFP && SFP.on() ? 'Google' : 'Off',
                     window.SFP && SFP.on() ? 'suggests as you type' : 'not set up') +
              figure('Problem reports', h.reports ? 'Sent for a fix' : 'Saved only',
                     h.reports ? 'and kept in the sheet' : 'StallFlow › Connect problem reports') +
            '</div>' +
            (h.schema.at !== h.schema.expected
              ? '<div class="notice warn" style="border-radius:10px;margin-bottom:12px">' +
                'The sheet is on an older schema. Run <b>StallFlow &rsaquo; Set up / upgrade</b> ' +
                'in the spreadsheet.</div>' : '') +
            (!h.locked
              ? '<div class="notice bad" style="border-radius:10px;margin-bottom:12px">' +
                'No PINs are set. Anyone with the link has owner access. Set them under ' +
                'Settings.</div>' : '') +
            (h.problems.length
              ? '<div class="notice warn" style="border-radius:10px;margin-bottom:12px;' +
                'text-align:left;display:block">' + h.problems.map(function (x) {
                  return '• ' + esc(x); }).join('<br>') + '</div>'
              : '<div class="notice" style="background:var(--ok-bg);color:var(--ok);' +
                'border-radius:10px;margin-bottom:12px">No problems found.</div>') +
            (h.signInProblems && h.signInProblems.length
              ? '<h3 style="margin-bottom:8px">Sign-in problems</h3>' +
                '<div class="muted small" style="margin-bottom:6px">What phones reported when Google sign-in did not work ' +
                '(no names, emails or tokens).</div>' +
                h.signInProblems.map(function (x) {
                  return '<div class="rowitem"><div class="who"><b>' + esc(x.stage) + '</b>' +
                    '<span>' + esc(x.detail) + '</span></div><span class="muted small">' + esc(x.when) + '</span></div>';
                }).join('') + '<div style="height:14px"></div>' : '') +
            '<h3 style="margin-bottom:8px">Backup</h3>' +
            '<div class="muted small" style="margin-bottom:8px">' + (h.backup
              ? 'Last copy of the sheet: ' + esc(String(h.backup.at).slice(0, 16).replace('T', ' ')) +
                ' (UTC), in the StallFlow Google Drive. One is made each week.'
              : 'No backup yet. One is made each week by itself, or make one now.') +
              ' Customers\' names and numbers are never copied.</div>' +
            (SF.can('settings') ? '<button class="ghost" id="backupnow" onclick="SFA.backupNow()">Back up now</button>' : '') +
            '<h3 style="margin:16px 0 8px">Speed</h3>' + speedHtml() +
            '<h3 style="margin:16px 0 8px">Plugins</h3>' +
            h.plugins.map(function (p) {
              return '<div class="rowitem"><div class="who"><b>' + esc(p.name) + '</b>' +
                '<span>' + esc(p.id) + ' · v' + esc(p.version) + '</span></div>' +
                '<span class="tag ' + (p.on ? 'ok' : '') + '">' + (p.on ? 'on' : 'off') +
                '</span></div>';
            }).join('') +
            '<h3 style="margin:16px 0 8px">Rows stored</h3><div class="scroll"><table>' +
            Object.keys(h.counts).map(function (k) {
              return '<tr><td>' + esc(k) + '</td><td class="r">' + h.counts[k] + '</td></tr>';
            }).join('') + '</table></div>' +
          '</div>';
      });
    }
  };
})();
