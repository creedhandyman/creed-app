# Creed 2.0 roadmap

Written 2026-12-05 at the end of the 2.0 bug sweep. What changed day by day
is in `docs/2.0-LOG.md`; this file is the summary: what's done, what's
left, and what to build next, ranked by value to a one-person handyman
business.

## Done in the 2.0 push

**Quote accuracy (first priority)**
- Compared the AI's drafts with the quotes actually sent on 58 real jobs.
  Total hours were close (944.8 AI vs 942.9 sent); the misses were in
  specific kinds of work. The quote prompt now carries benchmarks taken from
  those sent quotes: travel/prep 0.5 h on small jobs, 0.5 h per day on long
  ones, dump run 1.5 h a load, longer small patch/paint jobs, shorter big
  installs, tile surrounds 16-20 h, a consumables line on labor-only jobs.
- Clarifying questions lead with whatever moves the price most (scope
  boundary, counts as ranges, matching, haul-away size). Still 3-5,
  still skippable.
- A customer's usual rate: Keyrenter / GRID at $55 is pre-filled from their
  recent quotes, in the editor, website / AppFolio AI drafts and the agent's
  draft_quote. The 2-hour minimum follows the rate ($110 at $55, $152 at
  $76).
- Material prices: matching needs 2 shared words, tool purchases are never
  learned as material prices, gas-station / lunch receipts teach nothing.
- Saved quotes keep their own trip fee, markup and tax, so changing a
  setting later doesn't reprice a quote already sent.

**Bugs fixed (about 45, each with a test)**, by area:
- Quotes and tiers: switching an accepted quote to one price; change-order
  tasks losing their link; a save from a stale screen undoing a signature;
  identical lines vanishing; a line moved into the accepted option with no
  crew task; the signed PDF showing options the customer never saw.
- Leads: duplicate customers from phone formatting; work-order form refused
  once Turnstile was on; spent "not a robot" tokens on retry; the
  spam-field autofill; text consent time on restored leads; Quick Quote
  carrying old answers forward.
- Scheduling and Google Calendar: afternoon long jobs becoming two days;
  moved multi-day visits shrinking; a Google change lost on a save error;
  visit times, reminders after a move, crew kept on agent scheduling.
- Money: refunds, approvals, deposits with change orders, Stripe retrying
  instead of losing a payment, saved-card charges blocked for a day,
  ACH reminders while a transfer clears, QuickBooks dates, promo codes on a
  Stripe trial, no double subscriptions, Stripe Connect owner-only.
- Agent API / MCP (Claude, ChatGPT connections): money and contact fields
  follow key scopes, draft_quote can't race itself, OAuth codes not burned
  by bad requests, keys die with their creator's access, work orders reuse
  the property's address and use the business's time zone.
- Phone layout: camera and photo viewer close buttons under the notch.

## Left open (known, not fixed)

Ranked by how likely they are to bite.

1. **Revenue ignores refunds** (Financials / dashboard). Revenue is the
   job total; a goodwill refund doesn't reduce it. The obvious fix
   (use paid-to-date when it's below the total) would under-count jobs
   where a Stripe deposit was followed by cash marked paid by hand without
   recording the payment. Needs Bernard's call: record cash payments every
   time (then the fix is safe), or keep revenue = job total.
2. **Approval and a concurrent edit.** The approve route rewrites the job
   blob; an office edit saved in the same second can be overwritten. The
   editor now re-reads before saving, which covers the common case.
3. **Receipts:** a return receipt the AI reads with positive prices can be
   learned as purchases; two identical items bought on two receipts the
   same day keep one history row (the price is the same, so quotes aren't
   affected).
4. **Dejavoo (iPOSpays):** built, off. Needs migration
   `20261205_dejavoo_payments.sql` and `PROCESSOR_CREDS_KEY` in Vercel
   before it can be turned on.

## Ideas, ranked by value to a solo handyman

Value = money in or hours saved per week for one person running the
business from a phone, against how much it costs to build.

1. **"Quote from a voice memo" on the job site.** Talk through the job
   while walking it; the draft and clarifying questions are ready in the
   truck. The quoting pipeline already takes free text and photos; this
   is the mic and a transcript. Saves the evening quoting session.
2. **Learn from every sent quote automatically.** The accuracy work above
   was a one-off comparison. Run it nightly: when Bernard edits an AI
   draft before sending, record the change by type of work, and feed the
   last few months back into the prompt as benchmarks. Accuracy improves
   on its own.
3. **Same-day follow-up on unsigned quotes, with one tap.** Quote
   follow-ups exist; add a one-line "any questions on the quote?" text
   Bernard approves from the notification. Unsigned quotes are the
   biggest leak in a small shop.
4. **Material run list per day.** From tomorrow's scheduled jobs, one
   list grouped by store aisle, with learned prices. Saves a second trip.
5. **Property-manager portal for Keyrenter / GRID.** One link per
   manager showing their open work orders, quotes waiting on approval and
   invoices, so they stop emailing for status. Uses the existing portal.
6. **Drive-time aware scheduling.** Suggest the day that clusters jobs by
   area (the nearby-job hint exists; extend it to real drive times and
   the week view).
7. **Photo before/after pairs on the invoice.** Proof of work for
   property managers; reduces disputes and speeds payment.
8. **Automatic mileage log** from scheduled visits for taxes.
9. **Review request after a paid job** (text with the Google review link),
   timed for the day after payment.
10. **Offline mode for the job screen.** Basements and rural jobs lose
    signal; checking off tasks and taking photos should queue and sync.

Lower value for a solo operator right now: crew payroll features, multi-
location, inventory, advanced reporting.
