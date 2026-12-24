---
id: outbox-email
draft: true # until the video is rendered and published
title: "Read your app's email"
description: An order confirmation email has three mistakes. agnt catches it in development, you mark the mistakes in the Outbox, and your AI fixes the template and checks the next email.
---

import DemoVideo from '@site/src/components/DemoVideo';
import MadeWithAgnt from '@site/src/components/MadeWithAgnt';

# Read your app's email

Your app sends email that you rarely open. With an `outbox` block in
`.agnt.kdl`, agnt catches it on your machine, so nobody receives a test, and
shows it in the panel over your app. Click what is wrong, write the correction,
and send it to your AI.

<DemoVideo
  src="/video/outbox-email.webm"
  poster="/img/outbox-email-poster.webp"
  label="Demo: a made-up bike shop sends an order confirmation. agnt catches the email and shows it in its Outbox: the greeting is a template placeholder, Total is misspelled and the button is pink. Three corrections are written on the email and sent to the AI as one message. It edits the template, the shop sends the email again, and the Outbox shows both versions side by side." />

*Narrated. The bike shop and its email mistakes were made for the film.*

**At a glance**

- **Situation:** A shop whose order email has never been proofread.
- **agnt features:** the [`outbox`](../features/outbox.md) block, the Outbox tab, corrections on an email, and before and after.
- **Result:** Three mistakes fixed in the template, and the next email read to check.

## What happens

**An order.** The shop sends its confirmation with nodemailer, to the
`SMTP_HOST` and `SMTP_PORT` agnt gave it. The message stays on your machine.

**The email.** The panel has an Outbox tab with one unread message. Open it and
the email is drawn as a mail app would draw it. The greeting says
*Thanks, {'{{first_name}}'}!*, the last row says *Totl*, and the button is pink.

**The corrections.** Click each one and type what it should be. **Send to your
AI** delivers one message with your words, the exact text and where it sits in
the template.

**The fix.** The AI edits `emails/order.html`, has the shop send the email
again, and reads the new one from the outbox. **Compare** shows both.

## Limits

- An app that sends through a provider's web API, or that loads a `.env` file
  over its environment, is not caught. See [Outbox](../features/outbox.md).
- *Compare* pairs messages by sender, recipients and subject, ignoring numbers in the subject.
  Two different emails with the same subject line can be paired.

<MadeWithAgnt demo="outbox-email">

The local mail catcher on `127.0.0.1`, the Outbox preview, the marked corrections and the side-by-side comparison are all real, run in an isolated test environment. The AI is a scripted stand-in that logs agnt's message and applies three prepared edits to the template.

</MadeWithAgnt>
