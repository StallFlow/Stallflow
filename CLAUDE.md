# StallFlow

**Start with `docs/status.md`**: what is live, which accounts own what, and what is next.

Pre-orders, an offline-first till, stock and market numbers for market stalls.
One codebase serves every stall. Each stall's data lives in its own Google
Sheet, owned by the StallFlow Google account and shared with the stall owner.

## How it fits together

```
web/                 the front end, one copy for every stall
  index.html         customer order page            → /<slug>/
  app/               staff app (PWA, works offline)  → /<slug>/app/
  core/ plugins/     shared scripts and styles (core/places.js: Google place
                     suggestions for Where boxes; off without a mapsKey.
                     core/filters.js: search/filter/sort bars for long lists,
                     SF.filters.bar + .row + .th (sortable headings); filters
                     rows in place. core/labelimg.js: labels as 300 dpi PNGs
                     and a .zip, for separate label printers. core/scan.js:
                     the till scanner; BarcodeDetector where the phone has
                     it, else core/vendor/jsQR.js — jsqr 1.4.0 from npm,
                     unchanged, Apache-2.0 — which is how iPhones scan)
  landing.html       stallflow.github.io/Stallflow/
  guide/             How-to videos (More › How-to videos, core/guide.js): one
                     captioned MP4 + poster per chapter, made by tools/guide/.
                     Never cached by the service worker (played from the network)
tools/guide/         remakes the videos: guide.js drives the real app on an
                     iPhone screen with demo data, make_video.py adds captions.
                     Run both after changing a screen the videos show
server/              Apps Script, identical in every stall's sheet
  Core.gs            sheets, settings, identity, audit, plugin host, router, migrations
  Domain.gs          catalogue, stock, orders, costing, markets, dashboard
  People.gs          Google sign-in, the Users tab, the People screen's actions
  Platform.gs        Google client ID and StallFlow admins, same for every stall
  Plugins.gs         presets, scale/kitchen/cash-up plugins, the sheet menu
  appsscript.json    manifest (web app: execute as owner, anyone can call)
stalls/platform.json  settings shared by every stall: mapsKey (Google Maps
                     browser key, public by design, referrer-restricted)
stalls/<slug>/       one folder per stall
  stall.json         name, api (web app /exec URL), scriptId, deploymentId
  Tenant.gs          seed data for that stall (StallFlow › Load this stall)
scripts/build-site.sh  builds _site/<slug>/ for every stall
.github/workflows/
  pages.yml          builds and publishes the site on every push to main
  server.yml         pushes server/ + stalls/<slug>/*.gs into each stall's
                     Apps Script and moves its live deployment (needs the
                     CLASPRC_JSON secret)
```

Request flow: the staff app sends every request, reads included, as a
`text/plain` JSON POST to the stall's Apps Script `/exec` URL, so tokens never
appear in a URL (`application/json` would trigger a CORS preflight Apps Script
cannot answer). Only the public order page uses GET (`?action=catalogue`). `SF.dispatch` in
Core.gs checks the signed token against the action's capability, and writes
go through `SF.once` so a retried request never runs twice.

## Sign-in

- Until `SF.PLATFORM` has both a `googleClientId` and at least one admin
  (`SF.googleOn()`), a stall uses role PINs.
- Once both are set, Google is the only way in: PIN sign-in is refused and old
  PIN tokens stop working. The phone sends Google's ID token to
  `signInGoogle`; the server checks it with Google and issues its own token
  carrying the email.
- On every request `SF.dispatch` looks the email up again (`SF.roleOf`), so
  role changes and switch-offs apply on the person's next tap.
- `SF.PLATFORM.admins` are owner on every stall and cannot be changed from a
  stall. Everyone else is a row in the stall's `Users` tab.
- Any email that has a Google account works; it does not have to be Gmail.
- **When Google's button script will not load** (some Android Chrome phones: data saver, a
  blocking DNS, weak signal), `loadGoogle` tries twice, then the screen offers **Sign in with
  Google** on Google's own page (`SF.googleRedirect`: same tab, `response_type=id_token`, a
  `state` kept in `sf.gredirect`). Coming back, `googleReturn` (first thing in `init`) checks the
  state, removes the token from the address at once and sends it to `signInGoogle` like the
  button's. The app's `/app/` address must be in the OAuth client's Authorized redirect URIs.

## Rules that are easy to break

- **Every stall shares the origin `stallflow.github.io`**, and so does the
  older `StallFlow/duxies` site. localStorage keys go through `SF.ls`, which
  prefixes them with the stall slug. Never call `localStorage` directly.
  Service-worker caches are named after their scope and only delete their own.
- **Do not touch `StallFlow/duxies`.** It is the original single-stall site and
  still live. This repo replaces it stall by stall.
- **Sheets carry real trading data.** Any change to `SF.SHEETS` needs a
  migration in `SF.MIGRATIONS` and a bump of `SF.SCHEMA`.
- **Money and stock are ledgers.** Stock on hand is the sum of `Movements`;
  never write a stock count directly.
- **Never write a customer's phone number into the audit trail.**
- **Write to the sheet only through `SF.append` / `SF.setCell`.** They pass
  values through `SF.safe`, which stops text starting with `= + - @` being run
  as a formula. Writing with `getRange().setValue()` directly skips that.
- **Every market has its own order page**: `/<slug>/?m=<MarketId>`, and
  `?m=home` for orders between markets (`SF.HOME`). The plain `/<slug>/`
  is the live market, so QR codes printed before this still work; when that
  market is closed the page lists the markets that are open instead.
  `SF.takesOrders(m)` decides: pre-orders switched on, and the market not
  past (between markets: the `homeOrders` setting). Orders, made-to-order
  capacity, stock moves and the Collect queue all follow the market the order
  is for, never just the live one.
- **Public order protections:** at most `SF.MAX_OPEN_PER_PHONE` unpaid orders
  per phone per market; customer details of finished markets are wiped by
  `SF.purgeCustomers` (daily on first `boot`, and when a new market is made
  live). Between-markets orders have no market day, so their details are kept
  until the order is handed over or cancelled, and wiped then.
- **Collect is off unless a stall switches it on** (`collectStep`, Settings).
  Off, `markPaid` also hands the order over (status `collected`) and the
  Collect tab is hidden; the till's Still to pay shows the items and takes the
  money through the same notes-and-change sheet as a walk-up sale.
- **Stocktake** (`stockcounts`, `countlines`; Stock › Stocktake and More ›
  Stocktake): an owner or manager starts it and the stock on hand is kept as
  the snapshot; anyone with the `count` capability counts a location (scan
  or − / +; the draft stays on the phone until Done); each Done is a new
  submission and the latest per location counts. Only the owner approves: the
  difference goes into Movements as `stocktake` lines and the loss is kept at
  cost in the stocktake's Result. Counts are never edited, only appended.
  **The difference is counted against the stock at the moment the location was
  submitted** (`SF.countReview`: movements up to that time), never the snapshot
  taken at the start: a stocktake stays open for hours while the stall sells, and
  the start snapshot would take every later sale off twice. Sales after a count
  stay; uncounted products set to "none left" go to 0 from what is on hand now
  and never below. The Result carries `check` (counted vs app, and what moved since).
  Any past stocktake can be reopened (owner and manager, `countDetail`): counts per location, what
  the app had at the count, the difference, and what approval actually moved.
- **Who may change things:** anything that changes how the stall runs
  (markets, pre-orders on/off, Collect, plugins, label look, profile, PINs,
  release unpaid, reset) needs the `settings` capability: owner and manager
  only. `reports` is read access (the viewer role has it). Never give a write
  action `reports` alone.
- **Text from people is never markup or code:** escape with `esc()` in HTML;
  pass values to onclick handlers through `data-*` attributes and
  `this.getAttribute(...)`, never inside a quoted JS string (HTML-escaping does
  not protect a JS string: the browser decodes `&#39;` back to `'` first).
  Market dates must be `yyyy-mm-dd`; shop words go through `SF.cleanWord`;
  colours through `SF.cleanColour`; any raw `setValues` passes cells through
  `SF.safe`.
- **Global names are taken**: SFC is the cash-up plugin, SFK the kitchen
  plugin, SFCount the stocktake. A test checks none overwrites another.
- **Sales between markets** go under the market id `SF.HOME` ('HOME'), a
  virtual market `SF.markets()` adds; it is not a row in Markets.
- **How each order was paid** is the `Paid` column of Orders (schema 10):
  `cash`, `card` or `eft`, through `SF.payMethod`; blank (older orders) is
  cash. The cash-up expects only cash (plus the float) in the tin; Numbers
  splits takings by method.
- **Receipts** go out through WhatsApp from the phone (`wa.me` link). The
  customer's number is typed for that one message and never sent to the
  server or kept on the phone.
- **Get help on WhatsApp** (More, and Report a problem; `SF.getHelp` in sf.js): opens `wa.me`
  to `supportWhatsApp` (stalls/platform.json, or a stall's own stall.json) with a message already
  typed. `build-site.sh` puts it in config.js as digits (082… becomes 2782…); blank hides the
  button. The message names only the stall, screen, role and app version: never a customer, a
  sale or an email.
- **Backups** (`SF.backup`, weekly via `autoBackup` from an owner's or
  manager's phone, or Health › Back up now, or the sheet menu) copy every tab
  as plain values into a new spreadsheet in the StallFlow Drive, with
  customers' names and phone numbers left out. Only the spreadsheets
  permission is used: adding another Google service (Drive, triggers)
  would need the owner to re-authorise before the live app works again.
- **Speed.** Server: a sheet is read once per request (`SF.rows` caches; `SF.append` / `SF.setCell`
  drop that sheet's copy; any other write to a sheet must call `SF.touch(key)` or `SF.flush()`;
  every dispatch and every lock starts clean). Replies carry `ms`. App: a write shows on screen
  first (give `SF.write` an optimistic function; anything not yet on the server is marked
  `pending` and gets no buttons that would send its made-up id), queued writes go up as one
  `batch` request, and afterwards only the open screen is re-read (plus any screen still showing
  something `pending`), not every screen. Timings are kept on the phone (More › Health › Speed).
- **Updates must never cost a sale.** A sale lives in the phone's outbox
  (`sf.outbox`) until the server answers `ok`. Only an explicit `ok: true`
  removes it; an unreadable reply (error page, lost connection), a busy server
  (`retry: true`, from `SF.lock`) and an `Unknown action` from a server that
  has not updated yet all keep it queued and retried. Every write carries an
  `opId`, so sending one twice (the first reply was lost) sells once. Only a
  real refusal (`ok: false` without `retry`) moves it to "Did not go through".
  Never turn a "nothing ran" answer into a failure, and never `retry: true` an
  answer after something already ran.
- **Google sign-in problems** (`authError`, public) log only a fixed stage and
  code from allowlists (`SF.AUTH_STAGES`, `SF.AUTH_CODES`), at most 40 an hour;
  never a token, an email or free text. Health shows the recent ones.
- **The staff app is not locked to portrait** (manifest `orientation: any`);
  short landscape screens have their own rules at the end of components.css.
- **Several markets can trade on the same day.** Each phone sells at the market
  it chose (`sf.sellAt`); the top bar and the "You are selling at" banner
  (`SF.sellingAt()`) name it, amber when it is not today's. The till's
  `running` list feeds the "Markets today" card (Start / Switch). Keep every
  sale, pre-order and number filed under its own market.
- **One-off fixes to a stall's own data** live in `stalls/<slug>/Fixes.gs`
  (`sfDataFixes()`), run once by `SF.runDataFixes` on the first `boot` after an
  update. A fix changes only what is still exactly as it was (a hand edit
  wins) and a failing one never stops the app.
- **Posters in a stall's own artwork**: a stall with `poster-header.jpg` and
  `poster-meadow.jpg` in its folder gets the designed poster (`SFL.poster` →
  `designed`, 1080 × 1500 feed, 1080 × 1920 story) and a PDF whose QR and link
  bar are tappable (`SFL.posterPdf`); `build-site.sh` copies the pictures and
  sets `posterArt` in config.js. Without them the plain poster is drawn.
- **Sheets (pop-ups) remove their boxes when closed**: read every field into a
  variable *before* `SF.closeSheet()`. New product takes its category from a
  list of those in use (or a new one) and an opening stock count, which goes in
  as the first `adjust` line of the ledger.
- **Claude as a connector** (`server/Support.gs`): only the StallFlow platform
  administrator (`SF.PLATFORM.admins`, `SF.assistantAdmin`) sees or uses it: the stall's
  own owner, managers and staff never do, and the server refuses them too (`boot` tells the
  app via `me.admin`; PIN mode has no admin, so it cannot be set up there). The admin makes a key in
  Settings; Claude calls `<api>?mcp=KEY` (MCP over HTTP) and can only run the
  fixed tools in `SF.ASSISTANT_TOOLS` (read stock, add a product, set a price,
  adjust stock, switch a product on or off, read problems, read the latest stocktake) and, since
  Nov 2026 at Jacques's request, correct the books when the owner asks: `stallflow_sales` (read a
  market's sales, no customer details), `stallflow_cancel_sale` (through `cancelOrder`: stock back,
  sale kept as cancelled), `stallflow_record_sale` (through `sell`), `stallflow_set_payment`. Each
  correction is written on the sale's Note and in the audit. Never markets, PINs or people; never
  customers' names or numbers; products are switched off, never deleted.
  Only the key's hash is stored; every call is audited as `Claude (connector)`.
  A new tool must be added to that list and justified; do not widen it casually.
  **Claude with Google sign-in** (since Dec 2026): the same Worker as the ChatGPT one
  (`tools/chatgpt/`) with `CONNECTOR=claude` holds the key as a secret and adds it as `?mcp=`; Claude
  adds the Worker's `/mcp` once and signs in with Google (OAuth, refresh lasts while used, 90 days
  idle). The old key-in-the-address relay (`tools/relay/`) still works but is no longer the way.
- **ChatGPT as a design connector** (`server/Support.gs`, `SF.DESIGN_TOOLS`; relay in `tools/chatgpt/`):
  a second connector with its own key (`designKey`/`designOff`/`designStatus`, same administrator-only
  rule), reached as `<api>?design=KEY` and only through the relay, which signs people in with Google
  (OAuth for ChatGPT) and adds the key itself. Tools: brand kit, products (never cost or margin),
  order links, search/fetch, and `save_design_note` (the only write; shown in Settings). Never money,
  orders, customers, stock or price changes. Both connectors share `SF.connServe`; audited as
  `ChatGPT (design connector)`. Do not widen it casually.
- **Cashing up closes a market.** `cashup.record` counts the market the phone sells at
  (`SF.cashupMarket`, never HOME) and sets its Status to `SF.CASHED` ('cashed up'). Cashed-up
  markets leave `SF.sellableMarkets` and the till's `running` list; Numbers › All markets keeps
  them, with a Reopen button (`reopenMarket`, `settings`).
- **Changing markets** (Numbers › All markets › Edit, `settings`): `editMarket` (name, date, where),
  `setMarketOrders` (pre-orders for one market: Markets `Orders` = `off`; the stall-wide switch still
  wins), `archiveMarket` (Markets `Archived` = date: off the till, order pages and lists, kept in the
  numbers under Show archived) and `deleteMarket`. Delete only marks Status `deleted` (`SF.DELETED`;
  `SF.markets()` leaves it out) so the id is never reused, and only when `SF.marketUse` finds no sale,
  unpaid reservation, cost or stock move. Neither the live market nor one with unpaid reservations
  can be archived or deleted (release them first: `releaseUnpaid` takes a `marketId`).
- **Courier to you** (`SF.courier`, Domain.gs section 3b; settings `courierOn`, `courierName`,
  `courierLockerFee`, `courierAddressFee`, `courierMinJars`, `eft`; Numbers › between markets ›
  Courier to you: set up). Between-markets orders only, for `courierMinJars` (3) or more counted
  items, or any `package`. The customer pays goods plus the fee by EFT. **The fee is never part of
  an order's Total** (takings stay goods only): it lives in the order's `Delivery` JSON
  (`{mode, where, fee}`, schema 12) beside where it goes. Courier orders stay out of the till and
  stall queue and are handled on Collect › Courier: Paid (always EFT, never auto-handed over) then
  Sent. **`markSent`, `cancelOrder`, `releaseUnpaid` and `purgeCustomers` wipe the name, number,
  note and `Delivery.where` straight away**; `eft` details are returned only in the `placeOrder`
  reply and never in `catalogue`, the audit trail or a log.
- **Empty bottles brought back** (`SF.bottles`, `SF.bottlesOff`, Domain.gs section 3c; settings `bottleOn`,
  `bottleOff`; More › Settings, `saveBottles`; off unless a stall switches it on). A fixed amount off per empty,
  given on the till's payment sheet for a sale or a pre-order. Unlike the courier fee it **is** taken off the
  order's Total, so takings, cash-up and Numbers are what was paid; `{n, each, off}` is kept in Orders `Returned`
  (schema 16). The phone sends only how many (`returned`); the server works out the money, whole bottles only and
  never below R0. Empties are never stock. The order page only shows the offer. Lines stay at full price, so
  anything adding up lines must also take off `returned.off`.
- **Packages (bundles)** (`SF.PACKAGE`, Domain.gs section 1b; Products `Contents`, schema 13).
  A product of type `package` holds no stock of its own. `Contents` is a JSON list of slots:
  `{id, qty}` (a fixed jar) or `{pick, size, cats?, from?, label?, numbered?}` (jars the buyer
  chooses, repeats allowed). Boxes available = the lowest stock among the contents (`SF.fillPackages`;
  a switched-off content jar makes it 0). Selling one writes each content jar as an ordinary `sale`
  Movement and stores the jars on the order line (`contents`, whole line; `chosen`, in order, for a
  numbered box); cancelling puts back exactly those jars (`SF.commitLines`). A box with a pick slot is one
  box per line (the till and order page add it on its own, with `picks`: one list of jar ids per pick slot).
  `buildLines` counts jars across all lines of an order, boxes included. Made-to-order contents
  (biscuits) use capacity and appear on the kitchen board, never as stock. Packages stay out of
  stocktakes, stock value, `adjustStock` and `addBatch`, and `saveProduct` cannot make or retype one.
  A package's price includes its box; its cost is the jars only (the box cost is not tracked). They are
  added by the stall's Fixes (`gift-boxes`, `sfAddPackages`), which finds jars by name and size, never by id.
- **Specials list** (`specials` tab, Domain.gs section 3a, schema 14; More › Specials list, `settings`).
  The order page's second tick box is a consent of its own: optional, never pre-ticked, off when the
  `specialsText` setting is `no`. The list survives `purgeCustomers`; **Take off** blanks the name and
  number. Never in a backup, the audit trail, a phone's cache or a connector. The stall sends each
  message itself through WhatsApp.
- **Clients** (`clients` tab, Orders `Client`, Domain.gs section 3d, schema 17; `web/core/clients.js`, global
  `SFClients`; setting `clientsOn`, off unless a stall switches it on). After a till sale, **Save client** keeps
  a name and number with the day they agreed. An order holds only the client's id, never the name, and
  `SF.orders()` leaves the id out, so tills, exports and connectors never carry it. `saveClient` needs `sell` and
  names the sale by its `opId` (like `undoSale`); reading, changing and removing need `settings` (owner and
  manager). One phone number is one client. **Agreeing to be saved is not agreeing to specials**: that is a
  tick of its own and lives only on the specials list, matched by number (`SF.specialsRow`). `purgeCustomers` leaves
  clients alone; **Remove** wipes the name and number here and on the specials list and unlinks the sales. Never
  in a backup, the audit trail, a refusal message, `localStorage` (except a save still waiting in the outbox)
  or a connector. Never fill the list from old orders: those people agreed only to one order.
- **Back labels** (QR labels › Back; `SFL.backCanvas`, `labelinfo` tab, schema 14): ingredients,
  allergens, storage and months are kept per product *name* (all sizes); `labelMaker` and `labelOrigin`
  are the same for every product. Batch and made-on date are typed when printing and not kept. Never fill
  in ingredients or allergens for a stall: the maker supplies them. Type under 1.6 mm is refused.
- **Orders waiting everywhere**: the till's reply carries `elsewhere` (`SF.ordersElsewhere`: other markets'
  open pre-orders, never a phone number) and `courier` (so courier orders can be finished with Collect
  off). The baking list (`bakingFor` in screens.js) is worked out on the phone from those same lists, by
  product id; it stays out of the way where the kitchen board is on.
- **Undo a sale** (`undoSale`): the phone names the sale by the `opId` it was sent with, never an order
  number. Today's till sales only, and not once the market is cashed up. It goes through `cancelOrder`.
- **Cost ids** come from `SF.nextExpenseId` and are never reused (schema 15 repaired shared ones). Costs are the
  one kind of row really deleted, so never number them from the row count. `deleteExpense` also checks what the cost was.
- **Cash-up is for anyone who sells** (`sell`); a cashup plugin filter on `dashboard` puts the result on Numbers.
  `boot` needs only `report`, which every role has: put nothing in its reply a viewer may not see.
- **Same sale twice?** The till's `recent` (`SF.recentDirect`, 45 days, no-date markets only) lets the
  app ask before ringing up the same goods again under another direct buyer, or twice in a day in one
  place (`SF.saleKey` and `cartKey` in screens.js must match). It only asks: it never refuses a sale, and
  never asks at a market with a date.
- **Link preview and product photos**: `build-site.sh` writes the stall's name, words and
  `poster-header.jpg` into its order page (WhatsApp does not run scripts), and lists
  `stalls/<slug>/photos/*.jpg` in config.js. Name a photo after the product, small letters and dashes:
  `fig-352-ml.jpg` for one size or `fig.jpg` for all. Real photos of the stall's own products only.
- **Uncooked stock** (the `Pantry` tab) is a plain count list, not a ledger:
  nothing is sold from it, so `savePantry` overwrites the amount.
- Server code is plain Apps Script (V8, no modules). Every `.gs` shares one
  global scope; plugins register themselves with `SF.definePlugin`.

## Checking a stall from a session

The public `catalogue` action needs no sign-in and shows what customers see:

```
<api>?action=catalogue
```

Look at `open` (pre-orders), `market.date` (is the live market in the past?),
and `products[].available` (is anything actually in stock?). The `health`
action needs an owner or manager token.

## Before pushing

```
for f in web/core/*.js web/plugins/*.js web/app/sw.js; do node --check "$f"; done
for f in server/*.gs stalls/*/*.gs; do cp "$f" /tmp/c.js && node --check /tmp/c.js; done
node tests/server.test.js      # runs the real server code against a fake sheet
node tests/browser.test.js     # the real app in a browser against that server (needs Playwright)
SF_DEVICE='iPhone SE' node tests/browser.test.js   # the same, on a phone's screen and touch
scripts/build-site.sh
```

Then serve `_site/` and open `/<slug>/app/` in a browser.

## Agent team

`.claude/agents/` holds four Claude Code agents for this repo: `builder`
(features and fixes on a branch), `security-reviewer` and `qa-tester` (check a
change before merge; they read and run, never edit) and `docs-ops` (keeps
`docs/` true). None of them merges: a person reads and merges every change.
Every agent reads `docs/business-brief.md` first: the current goal, priorities and rules.
