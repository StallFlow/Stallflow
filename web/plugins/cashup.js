/**
 * Plugin — Cash-up
 * ---------------------------------------------------------------------------
 * The count at the end of the day: what the till says you took, what is
 * actually in the tin, and the difference written down before anyone goes
 * home. A short count with no explanation is refused by the server, which is
 * the whole point of doing it in an app rather than in your head.
 */
SF.plugin({
  id: 'cashup',
  name: 'Cash-up',
  version: '1.0.0',

  screens: [{
    id: 'cashup', title: 'Cash-up', cap: 'sell',
    render: function () {
      SFC.closed = ''; setTimeout(SFC.load, 0);
      return '<div class="wrap"><div id="cubox">' +
        '<div class="card"><div class="loading">Adding up the day…</div></div>' +
        '</div><div class="foot">StallFlow · cash-up</div></div>';
    }
  }],

  slots: {
    // A helper has no Numbers screen, so the till is where they find it.
    'till.after': function () {
      if (SF.can('reports')) return '';
      return '<div class="card"><h2>End of the day</h2>' +
        '<div class="sub">Count the tin against what the till says before you pack up. The owner sees the result.</div>' +
        '<button class="ghost block" onclick="SF.go(\'cashup\')">Count the tin</button></div>';
    },
    'numbers.after': function (ctx) {
      var c = ctx && ctx.data && ctx.data.cashup;
      var counted = !c ? '' : '<div class="card"><h2>The tin was counted</h2>' +
        '<div class="sub">' + (c.day ? SF.esc(c.day) + ' \u00b7 ' : '') + 'by ' + SF.esc(SFC.who(c.by)) + '</div>' +
        '<div class="ledger"><div><span>Should have been in it</span><b class="num">' + SF.money(c.expected) + '</b></div>' +
        '<div><span>Counted</span><b class="num">' + SF.money(c.counted) + '</b></div>' +
        '<div class="sum"><span>' + SFC.gapWord(c.difference) + '</span><b class="num">' +
          SF.money(Math.abs(c.difference)) + '</b></div></div>' +
        (c.note ? '<div class="muted small" style="margin-top:8px">\u201c' + SF.esc(c.note) + '\u201d</div>' : '') + '</div>';
      if (!SF.can('sell')) return counted;
      return counted + '<div class="card"><h2>End of the day</h2>' +
        '<div class="sub">Count the tin against what the till says before you pack up.</div>' +
        '<button class="ghost block" onclick="SF.go(\'cashup\')">Do the cash-up</button></div>';
    }
  }
});

window.SFC = {
  data: null, closed: '',

  /** "cashier@d-abc" is a role on a phone; the role is what the owner needs to see. */
  who: function (by) {
    var r = String(by || '').split('@')[0];
    return r === 'cashier' ? 'the helper' : r === 'owner' || r === 'manager' ? 'the ' + r : 'somebody at the stall';
  },
  gapWord: function (n) { return Math.abs(n) < 0.005 ? 'Spot on' : n > 0 ? 'Over by' : 'Short by'; },

  load: function () {
    SF.get('cashup.expected', { marketId: SF.ls.get('sf.sellAt', '') }).then(function (res) {
      SFC.data = res && res.ok !== false ? res : null;
      SFC.draw();
    }).catch(function () { SFC.draw(); });
  },

  draw: function () {
    var box = SF.el('cubox');
    if (!box) return;
    var d = SFC.data;
    if (!d) {
      box.innerHTML = '<div class="card"><div class="empty">The cash-up needs signal — it ' +
        'has to agree with the shop, not just with this phone.</div></div>';
      return;
    }
    box.innerHTML = (SFC.closed ? '<div class="notice ok" style="border-radius:10px;margin-bottom:14px"><b>' +
        SF.esc(SFC.closed) + '</b> is cashed up and closed. It has left the till. ' +
        (SF.can('settings') ? 'Numbers keeps it, with a Reopen button if you need it back.'
          : 'The owner can see the count, and can reopen the market if a sale comes in late.') + '</div>' : '') +
      '<div class="card"><h2>What should be in the tin</h2>' +
        '<div class="sub">Everything taken at <b>' + SF.esc(d.marketName || 'this market') + '</b>, plus the float you started with.' +
          (d.done ? ' <b>This market is already cashed up.</b>' : '') + '</div>' +
        '<div class="ledger">' +
          '<div><span>Cash taken</span><b class="num">' + SF.money(d.cash) + '</b></div>' +
          '<div><span>Float you started with</span><b class="num">' + SF.money(d.float) + '</b></div>' +
          '<div class="sum"><span>Should be in the tin</span><b class="num">' +
            SF.money(d.expectedInTin) + '</b></div>' +
        '</div>' +
        (d.bottles && d.bottles.n
          ? '<div class="muted small" style="margin-top:8px">' + SF.money(d.bottles.off) + ' was given off for ' +
            d.bottles.n + ' empty bottle' + (d.bottles.n === 1 ? '' : 's') + '. It is already out of these amounts.</div>' : '') +
        '<div class="ledger" style="margin-top:14px">' +
          (d.card === undefined      // a server that has not updated yet sends the two together
            ? '<div><span>Card and EFT, not in the tin</span><b class="num">' + SF.money(d.other) + '</b></div>'
            : '<div><span>Card, not in the tin</span><b class="num">' + SF.money(d.card) + '</b></div>' +
              '<div><span>EFT, not in the tin</span><b class="num">' + SF.money(d.eft) + '</b></div>') +
          '<div class="sum"><span>Taken altogether</span><b class="num">' + SF.money(d.cash + d.other) + '</b></div>' +
        '</div>' +
        '<div class="field" style="margin-top:16px"><label for="cuc">What you actually counted</label>' +
          '<input id="cuc" type="number" inputmode="decimal" step="0.01" min="0" ' +
          'style="font-size:28px;text-align:center" oninput="SFC.diff()"></div>' +
        '<div id="cudiff"></div>' +
        '<div class="field"><label for="cun">Note</label>' +
          '<input id="cun" placeholder="Gave R20 change short to the last customer"></div>' +
        '<button class="block" onclick="SFC.save()">Record the cash-up</button>' +
        '<p class="muted small" style="margin-top:9px">A difference bigger than ' +
          SF.money(d.tolerance) + ' needs a note before it will save.</p>' +
      '</div>' +
      (d.history.length
        ? '<div class="card"><h2>Last few cash-ups</h2>' + d.history.map(function (h) {
            return '<div class="rowitem"><div class="who"><b>' + SF.esc(h.marketName || h.marketId) + '</b>' +
              '<span>' + (h.day ? SF.esc(h.day) + ' \u00b7 ' : '') + SF.esc(SFC.who(h.by)) + '<br>expected ' + SF.money(h.expected) + ' · counted ' + SF.money(h.counted) +
              (h.note ? '<br>\u201c' + SF.esc(h.note) + '\u201d' : '') + '</span></div><span class="amt" style="color:' +
              (Math.abs(h.difference) < 0.005 ? 'var(--ok)' : 'var(--warn)') + '">' +
              (h.difference > 0 ? '+' : '') + SF.money(h.difference) + '</span></div>';
          }).join('') + '</div>'
        : '');
  },

  diff: function () {
    var d = SFC.data, box = SF.el('cudiff');
    if (!d || !box) return;
    var counted = Number(SF.el('cuc').value) || 0;
    var diff = Math.round((counted - d.expectedInTin) * 100) / 100;
    if (!counted) { box.innerHTML = ''; return; }
    var over = diff > 0, fine = Math.abs(diff) <= d.tolerance;
    box.innerHTML = '<div class="figure" style="margin-bottom:12px;border-color:' +
      (fine ? 'var(--ok)' : 'var(--warn)') + '">' +
      '<div class="k">' + (Math.abs(diff) < 0.005 ? 'Spot on'
        : over ? 'Over by' : 'Short by') + '</div>' +
      '<div class="v" style="color:' + (fine ? 'var(--ok)' : 'var(--warn)') + '">' +
      SF.money(Math.abs(diff)) + '</div>' +
      '<div class="n">' + (fine ? 'Within what you said is normal.'
        : 'Write a note saying why before you save.') + '</div></div>';
  },

  save: function () {
    var counted = Number(SF.el('cuc').value) || 0;
    if (counted <= 0) { SF.toast('Count the tin first.', true); return; }
    SF.post({ action: 'cashup.record', opId: SF.uid('cu'), marketId: SFC.data && SFC.data.marketId,
              counted: counted, note: SF.el('cun').value })
      .then(function (res) {
        if (!res || res.ok === false) {
          SF.toast((res && res.message) || 'Could not save.', true);
          return;
        }
        // The market is closed now: this phone goes back to the live market and the till refreshes.
        var done = SFC.data && SFC.data.marketId;
        SFC.closed = SFC.data && SFC.data.marketName;
        if (SF.ls.get('sf.sellAt', '') === done) SF.ls.set('sf.sellAt', '');
        SF.toast('Cash-up recorded. That market is closed.');
        SFC.load();
      })
      .catch(function () {
        SF.toast('No signal. A cash-up has to agree with the shop, so try again ' +
                 'when you are back on.', true);
      });
  }
};
