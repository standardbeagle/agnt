---
title: Live demos
description: Try agnt in your browser without installing it. Ten guided demos with the real proxy, panel and checks running in your tab.
---

import LiveDemo from '@site/src/components/LiveDemo';

# Live demos

You can try agnt right here, before you install anything. Each demo opens a
sample app with agnt already attached, and walks you through one thing it does.
Click around, break things, change the code: reloading the page puts it all
back.

<LiveDemo demo="design-library" title="Turn a running site into its design library">

Browse a music school's site that looks perfectly tidy, then watch agnt read
every page and lay out the 14 small spacing slips hiding in it. Fix one
yourself and see it line up.

</LiveDemo>

<LiveDemo demo="chaos-testing" title="Break the network and see if the page admits it">

Make a control room's telemetry fail. The charts freeze, the page still says
LIVE, and agnt tells your AI about the lie.

</LiveDemo>

<LiveDemo demo="error-alerts" title="Your AI hears about errors on its own">

Time out a finance app's server and a year of savings turns into $0.00. See the
exact message that lands in your AI's session.

</LiveDemo>

<LiveDemo demo="page-audit" title="Score a page, then hand over the list">

Run the design audit on a launch page that looks like every other launch page,
read what your AI reads, and compare the scores after the edits.

</LiveDemo>

<LiveDemo demo="point-and-tell" title="Point at it and tell your AI">

Click an element, change it on the page, and see how precisely the change is
described to your AI.

</LiveDemo>

<LiveDemo demo="mocks" title="Take a payment, then send the webhook twice">

Buy a box of bread with a test card in a shop that never calls Stripe. Then let
agnt repeat a webhook, as Stripe sometimes does, and see how much bread the
kitchen packs.

</LiveDemo>

<LiveDemo demo="email-catcher" title="Read the email before your customers do">

Place an order and open the email it sent. Mark the mistakes right on the
message, see what your AI gets, and compare the corrected one.

</LiveDemo>

<LiveDemo demo="replay-tests" title="Click through it once and you have a test">

Book a ferry seat, switch the server off, and watch your booking play back. It
also catches a rename that looked harmless.

</LiveDemo>

<LiveDemo demo="walkthroughs" title="Let your AI show you what it built">

Follow a walkthrough that points at the running page and waits for you to try
things. Then edit its script and run your own.

</LiveDemo>

<LiveDemo demo="sketch" title="Draw it where it should go">

Draw three boxes on the page, see what your AI reads from them, and measure the
finished build against your drawing.

</LiveDemo>

## What's running

It's the same code you install. We compiled agnt's proxy and its checks to run
in the browser, so the demo needs no server and nothing you do leaves your tab.
The download is about 10 MB, once.

There are a few differences from the installed version:

- **No AI is connected.** A panel shows what your AI would receive, word for
  word.
- **The library reads pages in hidden frames** instead of a separate Chrome, so
  it leaves out the hover, focus and pressed pictures.
- **A replay test runs in a frame**, with the recording answering inside the
  page. The installed version drives a separate Chrome.
- **Everything is switched on.** On your own project the design library,
  playbooks and replay tests are part of agnt Pro.
- **Some private windows can't run it**, because they switch off service
  workers.

Would you rather see it on your own project? [Getting started](/getting-started)
takes a couple of minutes.
