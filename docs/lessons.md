# Build team lessons

The Build agents (builder, security-reviewer, qa-tester, docs-ops) learn from this file so each change goes a little faster and cleaner than the last.

## How it works
1. **Before a job:** read "Rules we learned" and the last 10 lessons below. Use any that fit.
2. **After a job:** add one line at the top of "Lessons" in the same pull request, in the form shown there.
3. **Every Friday:** the owner's weekly review reads this file, works out the speed numbers and may suggest a change to an agent's instructions. Agent files only change through a pull request a person merges.

This repo is public. Write only about code, tests and process. Never a customer, client, price, person's contact detail, token, key or password.

## Speed numbers (worked out each Friday)
- Hours from an app problem report to a fix pull request ready.
- Pull requests merged without a second round of fixes.
- Checks under "Before pushing" that failed the first time.

## Rules we learned
Lessons that became changes to an agent file. None yet.

## Lessons
Newest at the top. One line per job:

`date · agent · job in a few words · minutes · result (merged first time, needed fixes, or open) · Went wrong: … · Worked: … · Tip: …`

2026-12-29 · builder · client list: save a client after a sale, and a Clients page · about 40 · open · Went wrong: tick-box words came out in capitals, because every label on a form does; only a picture showed it · Worked: a real browser from the npm package @sparticuz/chromium, started through a small Playwright shim, where the usual browser download is blocked · Tip: keep personal details in one tab and let everything else hold only an id
2026-12-29 · builder · bottle offer line says it needs a jam · about 10 · open · Went wrong: nothing; the order page file is shared by every stall, so one stall's words cannot go straight in · Worked: showing the words only where the stall's own list has jams · Tip: check who else a shared page serves before changing its wording
2026-12-28 · builder · money off for empty bottles brought back · about 30 · open · Went wrong: no browser on this machine, so the browser tests only ran in a simulated page without layout · Worked: comparing the same simulated run on main and on the branch · Tip: take a discount off the order's Total once on the server, and every total follows
2026-12-25 · builder · order page: the Choose jars button was squeezed to the width of a plus button · about 10 · open · Went wrong: a worded button sat inside the plus and minus box and took its fixed width; tests that do not draw the page cannot see that · Worked: looking at the live page after a merge
2026-12-25 · builder · readable lettering on light stall colours, checks on pull requests, status page tidy-up · about 30 · open · Went wrong: the order page's tagline shared a class name with the small grey badges, so it was drawn as one · Worked: opening the live page and looking before reading code · Tip: a stall can change its own colour, so never assume white lettering fits
2026-12-24 · builder · six fixes from the role review (cost ids, viewer opens, orders waiting everywhere, undo a sale, baking list, helper counts the tin) · about 60 · merged first time · Went wrong: the same biscuit was counted twice, because an order line carries the name without the size and a box's contents carry both · Worked: a test with the item both loose and in a box, and looking at 320 px pictures of each new screen · Tip: add things up by product id, never by name
2026-12-24 · builder · order page, specials list, back labels, double-sale question, market tidy-up · about 60 · merged first time · Went wrong: one more button in a list row pushed the labels screen off a small phone with large text · Worked: the every-screen width test caught it · Tip: let a row wrap before adding a button to it
