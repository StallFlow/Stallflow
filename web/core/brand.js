/**
 * A stall picks its own colour. White lettering suits a dark one and vanishes on
 * a light one, so the two colours that depend on it are worked out here, once,
 * for the order page and the staff app:
 *
 *   --brand-ink    lettering on top of the brand colour: white or near-black
 *   --brand-text   the brand colour used as lettering on a white card,
 *                  darkened only as far as it takes to read it
 *
 * White stays wherever it reaches a contrast of 4 to 1 (these letters are bold),
 * and lettering on a card aims for 4.5 to 1. A dark brand colour comes back unchanged.
 */
function brandVars(colour) {
  var m = /^#([0-9a-f]{3}|[0-9a-f]{6})$/i.exec(String(colour || '').trim());
  if (!m) return [['--brand', colour]];                       // not a plain hex colour: as before
  var h = m[1].length === 3 ? m[1].replace(/./g, '$&$&') : m[1];
  var rgb = [0, 2, 4].map(function (i) { return parseInt(h.substr(i, 2), 16); });
  function lum(c) {
    var v = c.map(function (x) { x /= 255; return x <= 0.03928 ? x / 12.92 : Math.pow((x + 0.055) / 1.055, 2.4); });
    return 0.2126 * v[0] + 0.7152 * v[1] + 0.0722 * v[2];
  }
  function onWhite(c) { return 1.05 / (lum(c) + 0.05); }
  function hex(c) { return '#' + c.map(function (x) { return ('0' + Math.round(x).toString(16)).slice(-2); }).join(''); }
  var text = rgb, keep = 1;
  while (onWhite(text) < 4.5 && keep > 0.05) {
    keep -= 0.04;
    text = rgb.map(function (x) { return Math.floor(x * keep); });
  }
  return [['--brand', '#' + h],
          ['--brand-ink', onWhite(rgb) >= 4 ? '#ffffff' : '#14181a'],
          ['--brand-text', hex(text)]];
}
if (typeof module !== 'undefined') module.exports = brandVars;
