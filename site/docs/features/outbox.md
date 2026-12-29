---
sidebar_position: 9
title: Outbox
description: Catch the email and notifications your app sends in development, read them in agnt's panel, mark what is wrong, and let your AI fix the template.
---

import LiveDemo from '@site/src/components/LiveDemo';

# Outbox

Your app sends email you rarely look at: the order confirmation, the password
reset, the invitation. The outbox catches them while you develop, so nobody
receives a test email, and shows them where you are already working: in agnt's
panel, over your app.

<LiveDemo demo="email-catcher" title="Try it on a sample shop">

Place an order, open the email it sent, and mark the three mistakes in it.

</LiveDemo>

## Turn it on

Add a block to `.agnt.kdl`, then approve the change with `agnt allow`:

```kdl
outbox {
}
```

Restart the script that sends the email. agnt starts it with `SMTP_HOST`,
`SMTP_PORT`, `SMTP_URL`, `MAIL_HOST`, `MAIL_PORT`, `EMAIL_HOST`, `EMAIL_PORT` and
`MAILER_DSN` pointing at a mail server on your own machine that never forwards
anything.

If your app reads its mail server from a file instead, pin the port and use it
there:

```kdl
outbox {
    smtp-port 1025
}
```

:::caution Check that your mail is caught
A script that sets `SMTP_HOST` in its own `env` block keeps it, and agnt says so
in the startup log. An app that loads a `.env` file over its environment, or
that sends through a provider's web API, is not caught at all.
:::

## Read what was sent

The panel gets an **Outbox** tab with the number of messages you have not
opened. Open one to see it as a mail app would show it, as plain text, or as raw
headers, at full width or phone width.

Images from your app load, fetched by agnt without your browser's cookies, so
an image address in a message cannot act as you on the app. Images on other
servers stay blocked until you press *Load remote images*.
Nothing in a message can run, and its links go nowhere; hover one to read its
address.

## Check a message

Press **Checks** on an email to see three things about it, the way it will be
received. Your AI gets the same report with `outbox {action: "check", id: "m3"}`.
The checks are free.

**Links.** Every link, image and linked stylesheet is listed and requested the way a mail scanner
requests it: `HEAD` only, with no cookies, so checking a link does not open it
as the person would. An app that spends a one-time token on `HEAD` (some
frameworks answer `HEAD` with the `GET` handler) has the mail-scanner bug, and
the check spends it too; the `link-scanner` playbook catches that bug. Links to your app go through agnt's dev proxy and show in its
traffic; a click-tracking link from an agnt mock is followed to where it leads.
The check flags:

- broken links and images (404, 410, a server error, a redirect loop, an image
  that is not an image);
- linked stylesheets, which Gmail and other clients drop;
- relative links and images, which a mail app has nowhere to resolve;
- empty and `javascript:` links, and malformed `mailto:` and `tel:` links;
- `http` links, and `http` on an `https` site;
- link text that names one site while the link goes to another, which spam
  filters and readers treat as phishing;
- with `production-url` set, any link to a development address
  (`localhost`, a private address, `.test`, `.local`).

Links to other sites are listed as not checked unless you turn them on with
`check-external-links true`; even then a link that resolves to a private
address is refused. A link that answers 405 to `HEAD` is reported as such rather
than opened. The check stops after 200 links and 15 seconds and lists the rest
as not checked.

**Email clients.** The HTML and CSS the message uses (flexbox, `<svg>`,
`@media`, `rgba()`, background images and 300 more features), and which of
Gmail (web, iOS, Android), Outlook (Windows, Mac, Outlook.com), Apple Mail (Mac,
iOS), Yahoo! Mail and Samsung Email do not support them or support them only in
part. The data is [caniemail.com](https://www.caniemail.com)'s (MIT licence,
Rémi Parmentier and contributors), bundled with agnt as of its last update and
never fetched while you work. It is static: it reads the markup, not how a
client lays it out, and it does not cover dark mode, images-off views, AMP or
BIMI.

**Spam score.** When SpamAssassin is installed (`spamc` on your PATH, with
`spamd` running), the message is scored and the rules that matched are listed.
Without it, the check says so; it never guesses a score and never sends the
message to a remote service. The outbox keeps the decoded message, not the
bytes your app sent, so the score is of the same headers and content rebuilt.

```kdl
outbox {
    production-url "https://app.example.com"   // check links as production mail
    check-external-links true                  // also request links to other sites
    spamc "/usr/bin/spamc"                     // default: spamc on PATH; "off" turns it off
    spamd "127.0.0.1:783"                      // loopback only
}
```

## Mark what is wrong

Click a part of the message, or drag over some words, and write the correction.
Marks are numbered. Press **Send to your AI** and it gets one message with every
correction, the text it is about, and where that text sits in the template.

When your app sends the same email again, the outbox offers **Compare**: before
and after, side by side.

Your AI can look too. The `outbox` tool lists and shows the same messages, so it
can send the email again and check its own fix.

## Notifications, SMS and push

Notifications your page or its service worker shows are listed in the outbox and
still appear as usual. Turn that off with `notifications false`.

For messages your server sends through a provider, post them to
`AGNT_OUTBOX_URL` in development:

```js
if (process.env.AGNT_OUTBOX_URL) {
  await fetch(process.env.AGNT_OUTBOX_URL, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ kind: 'sms', to: phone, text }),
  });
}
```

`kind` is `sms`, `push`, `chat`, `notification` or `email`.

## Privacy

Messages stay in memory: the newest 200, until you clear them or your last
session on the project ends. They hold reset links and personal data, so
someone visiting your app through a public tunnel cannot open the outbox. You
can from this machine, from your own tailnet, or through Cloudflare Access.

All keys are in the [`.agnt.kdl` reference](/agnt-kdl#outbox).

How the Outbox compares with Mailpit, Mailosaur and MailSlurp:
[agnt vs email testing tools](/compare/email-testing).
