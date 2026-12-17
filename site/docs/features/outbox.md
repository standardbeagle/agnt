---
sidebar_position: 9
title: Outbox
description: Catch the email and notifications your app sends in development, read them in agnt's panel, mark what is wrong, and let your AI fix the template.
---

# Outbox

Your app sends email you rarely look at: the order confirmation, the password
reset, the invitation. The outbox catches them while you develop, so nobody
receives a test email, and shows them where you are already working: in agnt's
panel, over your app.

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
