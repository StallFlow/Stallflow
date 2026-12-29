/**
 * StallFlow — clients (Save client after a sale, and More › Clients).
 *
 * Saving is optional and happens after the sale is done, so it never slows one down. It goes
 * through the outbox like any other change, so it works with no signal. Only somebody who has
 * agreed is saved, and hearing about specials is a tick of its own.
 *
 * Anyone who sells may save a client. Only an owner or manager can see the list, so only they are
 * offered matches while typing; for everyone else the server joins the same number up by itself.
 * The list is held in memory only, never in this phone's storage, and dropped when someone else
 * signs in.
 */
var SFClients = (function () {
  'use strict';
  var esc = SF.esc, money = SF.money, qty = SF.qty;
  var list = null, listAt = 0, listFor = '';    // what the server last said, when, and for whose sign-in
  var sale = null;                              // the sale the open sheet is about
  var MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];

  function setup() { return (SF.state.boot && SF.state.boot.clients) || { on: false, specials: false }; }
  function people() { return list && listFor === SF.state.token && SF.can('settings') ? list.people : null; }
  function find(id) { return SF.find(people() || [], id); }
  function digits(v) {
    var d = String(v || '').replace(/\D/g, '');
    return /^27\d{9}$/.test(d) ? '0' + d.slice(2) : d;
  }
  function val(id) { return String((SF.el(id) || {}).value || '').replace(/\s+/g, ' ').trim(); }
  function niceDay(d) {
    var m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(String(d || ''));
    return m ? Number(m[3]) + ' ' + MONTHS[Number(m[2]) - 1] + ' ' + m[1] : '';
  }
  function times(n) { return n + (n === 1 ? ' visit' : ' visits'); }
  function amount(x) { return x.unit === 'each' ? String(x.qty) : qty(x.qty, x.unit); }
  function line(x) { return esc(x.unit === 'each' ? x.qty + ' × ' + x.name : qty(x.qty, x.unit) + ' ' + x.name); }

  /** A change to a client is still on its way: what the server says now would undo it on screen. */
  function waiting() {
    return SF.outbox.pending().some(function (o) { return /^(saveClient|editClient|removeClient)$/.test(o.action); });
  }

  function load() {
    if (!SF.can('settings') || waiting()) return Promise.resolve();
    var asked = SF.state.token;
    return SF.get('clients').then(function (res) {
      if (!res || res.ok === false) throw new Error('refused');
      if (asked !== SF.state.token || waiting()) return;
      list = res.data; listAt = Date.now(); listFor = asked;
      draw();
      matches();
    }).catch(function () {
      var box = SF.el('clientsbox');
      if (box && !people()) box.innerHTML = '<div class="card"><div class="empty">Could not fetch the list. This needs signal.</div></div>';
    });
  }

  /** Send a change, then fetch the list again once it has landed. */
  function send(action, body, optimistic) {
    SF.write(action, body, optimistic).then(function () {
      listAt = 0;
      if (window.SFA) SFA.specialsAt = 0;
      if (SF.state.view === 'clients') load();
    });
  }

  function checkRow(id, words, on) {
    return '<label class="check agree" for="' + id + '"><input type="checkbox" id="' + id + '"' + (on ? ' checked' : '') + '>' +
      '<span>' + words + '</span></label>';
  }
  function detailFields(p) {
    return '<div class="field"><label for="clph">Their number</label>' +
        '<input id="clph" type="tel" inputmode="tel" autocomplete="off" maxlength="25" placeholder="082 123 4567" value="' +
        esc(p.phone) + '"' + (sale ? ' oninput="SFClients.matches()"' : '') + '></div>' +
      '<div class="field"><label for="clnm">Their name</label>' +
        '<input id="clnm" autocomplete="off" autocapitalize="words" maxlength="60" value="' + esc(p.name) + '"' +
        (sale ? ' oninput="SFClients.matches()"' : '') + '></div>';
  }
  /** What was typed, or null after saying what is missing. Read before the sheet closes. */
  function typedDetails() {
    var name = val('clnm'), phone = val('clph'), n = digits(phone).length;
    if (n < 9 || n > 15) { SF.toast('Type a phone number, like 082 123 4567.', true); return null; }
    if (name.length < 2) { SF.toast('Type their name.', true); return null; }
    return { name: name, phone: phone };
  }

  /* ---- after a sale ---- */

  function open(forSale) {
    if (!forSale || !setup().on) return;
    sale = forSale;
    SF.openSheet('<h2>Save this client</h2>' +
      '<div class="muted" style="margin:4px 0 16px">So you can see what they buy. Only if they agree.</div>' +
      detailFields({ name: '', phone: '' }) +
      '<div id="clhits"></div>' +
      checkRow('clok', 'They agree that we keep their name, number and what they buy, until they ask us to remove it.') +
      (setup().specials ? checkRow('clsp', 'They also want to hear about specials on WhatsApp. <span class="muted">Optional.</span>') : '') +
      '<button class="block" id="clsave" style="margin-top:16px" onclick="SFClients.save()">Save client</button>' +
      '<button class="quiet block" style="margin-top:6px" onclick="SF.closeSheet()">Not now</button>');
    if (Date.now() - listAt > 20000 || !people()) load();
  }

  /** Somebody saved before: offered by name after three letters or digits. This screen can face the
      customer, so only the end of the number shows. */
  function matches() {
    var box = SF.el('clhits');
    if (!box || !sale) return;
    var n = digits(val('clph')), words = val('clnm').toLowerCase();
    var hits = (people() || []).filter(function (p) {
      return (n.length >= 3 && digits(p.phone).indexOf(n) !== -1) ||
             (words.length >= 3 && p.name.toLowerCase().indexOf(words) !== -1);
    }).slice(0, 4);
    box.innerHTML = hits.length
      ? '<div class="muted small">Saved before? Tap their name.</div>' + hits.map(function (p) {
          return '<button class="ghost block clhit" data-id="' + esc(p.id) + '" onclick="SFClients.pick(this.getAttribute(\'data-id\'))">' +
            '<b>' + esc(p.name) + '</b> <span class="muted small">number ends ' + esc(digits(p.phone).slice(-3)) + '</span></button>';
        }).join('') : '';
  }

  function done(body, name) {
    var it = sale;
    body.saleOp = it.opId;
    send('saveClient', body, function () { it.client = true; });
    SF.closeSheet();
    SF.toast(name + (SF.state.online ? ' is saved' : ' is saved on this phone, and goes up when signal returns'));
  }
  function pick(id) {
    var p = find(id);
    if (p && sale) done({ clientId: id }, p.name);
  }
  function save() {
    var d = typedDetails();
    if (!d || !sale) return;
    if (!SF.el('clok').checked) { SF.toast('Ask them first, then tick that they agree.', true); return; }
    done({ name: d.name, phone: d.phone, agreed: true, at: Date.now(),
           specials: !!(SF.el('clsp') && SF.el('clsp').checked) }, d.name);
  }

  /* ---- the Clients page ---- */

  function draw() {
    var box = SF.el('clientsbox');
    if (!box || !people()) return;
    var a = document.activeElement, typing = a && a.id === 'fq-clients' ? a.selectionStart : null;
    box.innerHTML = html();
    if (typing !== null && SF.el('fq-clients')) {          // a refresh must not take the keyboard away
      SF.el('fq-clients').focus({ preventScroll: true });
      SF.el('fq-clients').setSelectionRange(typing, typing);
    }
  }

  function html() {
    var all = people().slice().sort(function (a, b) {
      return String(b.last || b.since).localeCompare(String(a.last || a.since)) || a.name.localeCompare(b.name);
    });
    return '<div class="card"><h2>Clients</h2>' +
      '<div class="sub">People who agreed to be saved at the till. Tap a name to see what they bought.</div>' +
      SF.filters.bar('clients', { search: 'Search name or number', count: all.length, noun: 'clients',
        facets: setup().specials ? [{ key: 'sp', label: 'Show', options: [['all', 'All'], ['yes', 'Wants specials'], ['no', 'No specials']] }] : [],
        sorts: [['', 'Here last'], ['name', 'A–Z'], ['-visits', 'Most visits'], ['-spent', 'Spent most']] }) +
      (all.length ? all.map(function (p) {
        return '<button class="clientrow" data-id="' + esc(p.id) + '" onclick="SFClients.show(this.getAttribute(\'data-id\'))"' +
          SF.filters.row('clients', { text: p.name + ' ' + p.phone + ' ' + digits(p.phone), sp: p.specials ? 'yes' : 'no' },
                         { name: p.name.toLowerCase(), visits: p.visits, spent: p.spent }) + '>' +
          '<span class="who"><b>' + esc(p.name) + '</b><span>' +
            (p.visits ? times(p.visits) + ' · last ' + esc(niceDay(p.last)) : 'No sales yet') +
            (p.specials ? ' · wants specials' : '') + '</span></span>' +
          (p.visits ? '<span class="amt">' + money(p.spent) + '</span>' : '') + '</button>';
      }).join('') + '<div class="empty" data-fempty="clients" style="display:none">Nobody by that name or number.</div>'
        : '<div class="empty">Nobody yet. After a sale, tap <b>Save client</b> on the till.</div>') + '</div>';
  }

  function show(id) {
    var p = find(id);
    if (!p) return;
    SF.openSheet('<h2>' + esc(p.name) + '</h2>' +
      '<div class="muted" style="margin-top:4px">' + esc(p.phone) + '<br>Agreed to be saved on ' + esc(niceDay(p.since)) +
        (p.specials ? '<br>Wants to hear about specials' : '') + '</div>' +
      (p.visits
        ? '<h3 style="margin-top:18px">What they buy</h3>' + p.items.map(function (x) {
            return '<div class="rowitem"><div class="who"><b>' + esc(x.name) + '</b></div><span class="amt">' + esc(amount(x)) + '</span></div>';
          }).join('') +
          '<h3 style="margin-top:20px">' + times(p.visits) + ', ' + money(p.spent) + '</h3>' + p.sales.map(function (s) {
            return '<div class="rowitem"><div class="who"><b>' + esc(niceDay(s.day)) + '</b><span>' + esc(s.at) + (s.at ? '<br>' : '') +
              s.lines.map(line).join(', ') +
              '</span></div><span class="amt">' + money(s.total) + '</span></div>';
          }).join('') +
          (p.visits > p.sales.length ? '<div class="muted small">The newest ' + p.sales.length + ' are listed.</div>' : '')
        : '<div class="empty">No sales yet.</div>') +
      '<div class="row" style="margin-top:18px">' +
        '<button class="ghost" data-id="' + esc(p.id) + '" onclick="SFClients.remove(this.getAttribute(\'data-id\'))">Remove</button>' +
        '<button data-id="' + esc(p.id) + '" onclick="SFClients.edit(this.getAttribute(\'data-id\'))">Change</button></div>' +
      '<button class="quiet block" style="margin-top:6px" onclick="SF.closeSheet()">Close</button>');
  }

  function edit(id) {
    var p = find(id);
    if (!p) return;
    sale = null;
    SF.openSheet('<h2 style="margin-bottom:14px">Change details</h2>' + detailFields(p) +
      (setup().specials ? checkRow('clsp', 'They asked to hear about specials on WhatsApp.', p.specials) : '') +
      '<button class="block" style="margin-top:16px" data-id="' + esc(p.id) + '" onclick="SFClients.saveEdit(this.getAttribute(\'data-id\'))">Save</button>' +
      '<button class="quiet block" style="margin-top:6px" onclick="SF.closeSheet()">Back</button>');
  }
  function saveEdit(id) {
    var p = find(id), d = typedDetails();
    if (!p || !d) return;
    var twin = people().some(function (x) { return x.id !== id && digits(x.phone) === digits(d.phone); });
    if (twin) { SF.toast('That number is already saved for another client.', true); return; }
    var body = { id: id, name: d.name, phone: d.phone };
    if (SF.el('clsp')) body.specials = SF.el('clsp').checked;
    send('editClient', body, function () {
      p.name = d.name; p.phone = d.phone;
      if (body.specials !== undefined) p.specials = body.specials;
    });
    SF.closeSheet();
    SF.toast('Saved');
  }

  function remove(id) {
    var p = find(id);
    if (!p) return;
    SF.openSheet('<h2>Remove ' + esc(p.name) + '?</h2>' +
      '<div class="notice warn" style="border-radius:10px;margin:10px 0 14px;display:block;text-align:left">' +
        'Their name and number are wiped here' + (p.specials ? ' and on the Specials list' : '') + ', for good. ' +
        'The sales stay in your numbers, without saying who bought.</div>' +
      '<div class="row"><button class="ghost" onclick="SF.closeSheet()">Keep them</button>' +
        '<button class="bad" id="clgone" style="flex:2" data-id="' + esc(p.id) + '" onclick="SFClients.confirmRemove(this.getAttribute(\'data-id\'))">Remove for good</button></div>');
  }
  function confirmRemove(id) {
    send('removeClient', { id: id }, function () {
      list.people = list.people.filter(function (x) { return x.id !== id; });
    });
    SF.closeSheet();
    SF.toast('Removed');
  }

  SF.screen({
    id: 'clients', title: 'Clients', cap: 'settings',
    render: function () {
      if (!people() || Date.now() - listAt > 20000) setTimeout(load, 0);
      return '<div class="wrap"><div id="clientsbox">' +
        (people() ? html() : '<div class="card"><div class="loading">Fetching the list…</div></div>') +
        '</div><div class="foot">StallFlow · clients</div></div>';
    }
  });

  return { on: function () { return setup().on; }, open: open, matches: matches, pick: pick, save: save,
           show: show, edit: edit, saveEdit: saveEdit, remove: remove, confirmRemove: confirmRemove };
})();
