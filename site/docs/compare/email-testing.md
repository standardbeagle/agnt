---
title: "Mailpit alternative for transactional email testing"
sidebar_label: "vs email testing tools"
description: "Test transactional email in development: Mailpit, Mailtrap, Mailosaur and MailSlurp compared with agnt, a Mailpit alternative for email APIs like Postmark."
keywords: [Mailpit alternative, Mailosaur alternative, MailSlurp alternative, test transactional email in development, email API mock, test Postmark locally, test email bounces]
slug: /compare/email-testing
---

# Mailpit alternative for transactional email testing: agnt vs Mailpit, Mailosaur and MailSlurp

**Short answer:** to test transactional email in development, start from how
your app sends it. If your app sends mail over SMTP and you want to see it,
Mailpit is excellent and free. If you need real addresses or phone numbers that
receive mail and texts from anywhere, use Mailosaur or MailSlurp. Choose agnt,
an open-source local tool your AI coding assistant drives, as a Mailpit
alternative when your app sends
through an email *API* (Postmark, SendGrid, Resend, Mailgun, Amazon SES) and you
need that provider's answers on your machine. The email API mocks are free;
bounces, rate limits and outages on demand are agnt Pro.

## Mailpit, Mailtrap, Mailosaur, MailSlurp and agnt at a glance {#at-a-glance}

| | Mailpit | Mailtrap sandbox | Mailosaur | MailSlurp | agnt |
|---|---|---|---|---|---|
| Catches SMTP mail locally | Yes | Hosted fake SMTP | Receives at its own addresses | Receives at its own addresses | Yes, the [Outbox](/features/outbox) |
| Mocks an email provider's HTTP API | Not found in docs | Not found in docs | Not found in docs | Not found in docs | Postmark, SendGrid, Resend, Mailgun, Amazon SES |
| Real addresses that receive from anywhere | No | Not found in docs | Yes | Yes | No; everything stays on your machine |
| SMS | Not found in docs | Not found in docs | Yes, real numbers | Yes, real numbers | Twilio SMS mock; texts appear in the Outbox |
| Opens emailed links like a mail scanner, another device or a reused link | Not found in docs | Not found in docs | Not found in docs | Not found in docs | `link-*` playbooks *(Pro)* |
| HTML compatibility, spam and link checks | Yes | HTML and spam checkers | Message analysis | Email quality checks | Yes, per message: links (HEAD, as a mail scanner), compatibility in 10 clients from caniemail.com data, and a SpamAssassin score when it is installed |
| Failure injection | SMTP errors (Chaos) | Not found in docs | Not found in docs | Not found in docs | Provider errors, bounces, outages *(Pro)* |
| Provider bounce and delivery webhooks to your app | Not found in docs | Not found in docs | Not found in docs | Not found in docs | Yes, for Postmark, SendGrid, Resend and Mailgun |
| Open source | Yes | No, hosted | No, hosted | No, hosted | Yes; Pro features are paid |

*Checked against each vendor's documentation in December 2026:
[Mailpit features](https://mailpit.axllent.org/),
[Mailpit Chaos](https://mailpit.axllent.org/docs/integration/chaos/),
[Mailtrap Email Sandbox](https://mailtrap.io/email-sandbox/),
[Mailosaur](https://mailosaur.com/),
[MailSlurp](https://www.mailslurp.com/). "Not found in docs" means we looked
and did not find it, not that it cannot be done. For pricing, see each
vendor's site.*

## When Mailpit, Mailosaur or MailSlurp is the better choice {#what-the-others-do-better}

- **Mailpit** is a small, fast SMTP catcher with a web UI, an API, an HTML
  compatibility checker, a link checker and spam scoring. Its Chaos feature
  returns configurable SMTP errors at the sender, recipient or authentication
  stage. For SMTP apps it is hard to beat, and it is free.
- **Mailosaur and MailSlurp** give you real inboxes and real phone numbers, so
  you can test mail and texts that cross the internet: from staging, from a
  device farm, or from a third-party service that sends on your behalf. agnt
  leaves real inboxes and phone numbers out on purpose: it runs on your
  machine and only sees what your app sends to it there.
- **The providers' own test addresses.** Postmark's
  [bounce-testing domain](https://postmarkapp.com/developer/user-guide/sandbox-mode/generate-fake-bounces),
  Resend's [test recipients](https://resend.com/docs/dashboard/emails/send-test-emails)
  (`delivered@`, `bounced@` and `complained@resend.dev`) and Amazon SES's
  [mailbox simulator](https://docs.aws.amazon.com/ses/latest/dg/send-an-email-from-console.html)
  produce real bounces and complaints from the real service, in your own
  account. Use them before launch; agnt's bounce test addresses give you the
  same paths offline.
- **Mailtrap** adds device previews and HTML and spam checkers to its hosted
  sandbox.
- **Sign-in and reset links across the internet.** MailSlurp's
  [magic-link guide](https://www.mailslurp.com/blog/what-is-an-email-magic-link/)
  covers testing expiry, resend and corporate mail scanners with real inboxes
  in CI. agnt's link playbooks run only against your app on this machine. For
  the webhooks that report bounces and deliveries, see
  [webhook testing tools](/compare/webhook-tools).
- **Deliverability.** Whether your mail lands in the inbox depends on DNS,
  reputation and content. A local mock cannot tell you that.

## Testing bounces, outages and emailed links {#what-agnt-adds}

If your app calls an email provider's HTTP API, an SMTP catcher never sees
those calls, so it cannot show how your code handles the provider's answers.
agnt's email mocks answer them the way the provider does, and let you exercise
these paths locally:

- **Bounces and inactive recipients** *(Pro)*. A Postmark recipient at
  `inactive.agnt.test` hard-bounces, Postmark's bounce webhook goes to your
  app, and the next send to that address is refused with ErrorCode 406 until
  your app reactivates the bounce.
- **Rate limits and outages mid-batch** *(Pro)*. The `email-batch-trouble`
  playbook has the provider answer `429` partway through a batch while one
  address bounces, then checks that everyone in the batch was sent to and
  nobody twice. `payment-ok-email-down` checks that an order still completes
  while email is down, and that the receipt goes out once it is back.
- **A send that worked but whose answer was lost** *(Pro)*. A `lost_response`
  fault lets the mock capture the message and drop the connection. Your app can
  then ask the mock's Postmark Messages API whether the message already went,
  the same call it would make to Postmark.
- **Links opened the way they really get opened** *(Pro)*. The `link-*`
  playbooks start your sign-up, reset or sign-in flow, take the link from the
  email any of the email mocks captured, open it, then check your app's state:

  | Playbook | How the link is opened |
  |---|---|
  | `link-scanner` | By a mail scanner first: HEAD, then GET, no cookies. The visit must not finish the flow or use up the link |
  | `link-superseded` | After the person asks for another email; the older link must stop working |
  | `link-bad-token` | Cut short, used twice, or expired |
  | `link-other-device` | On a phone with no session, and on a computer where someone else is signed in |
  | `link-undeliverable` | Never: the address bounces, and the app must say so |
  | `link-resend-abuse` | Eight resends in a row, and probing which addresses have accounts |

  [Set up the link flows](/features/mocks#link-flows) in `.agnt/mocks/app.json`.
- **What was sent, read by your AI** (free). Every call, request and response is
  in the log the `mocks` tool reads, and the Outbox shows each message as a
  mail app would, at full or phone width. Mark a mistake in the message and
  your AI gets the correction with where the text sits in the template.
- **Checks on each message, for you and your AI** (free). The Outbox's
  [Checks](/features/outbox#check-a-message) request every link and image the
  way a mail scanner does (`HEAD`, no cookies), so a check does not use up a
  one-time link unless the app spends tokens on `HEAD`, which is the scanner
  bug itself. They flag broken, relative and `http` links, malformed
  `mailto:` and `tel:` links, link text that names a different site, and, with
  `production-url` set, links to `localhost` that would ship in production
  mail. They list the HTML and CSS features the message uses that Gmail,
  Outlook, Apple Mail, Yahoo! Mail or Samsung Email do not support
  ([caniemail.com](https://www.caniemail.com) data, bundled), and score it with
  SpamAssassin if you have it installed. Links to other sites are checked only
  when you turn that on. Mailpit's checks cover the same ground for mail it
  catches over SMTP (its HTML check also uses caniemail.com data, its link
  check also sends HEAD), and add what agnt's do not: an overall compatibility
  score, remote stylesheets inlined before the check, and Rspamd as well as
  SpamAssassin.

## Using an email catcher and agnt together {#using-them-together}

agnt's Outbox and Mailpit do the same job for SMTP, so you need one of them.
agnt's email API mocks and Mailosaur or MailSlurp do different jobs: mocks for
the provider's answers and failures while you build, real inboxes for
end-to-end runs in staging.

## Test transactional email locally with agnt {#try-it}

[Install agnt](/getting-started) and connect your AI assistant, then add this
to `.agnt.kdl`:

```kdl
outbox {
}
mocks {
    app "http://localhost:3000"
    services {
        postmark {
            webhook "http://localhost:3000/hooks/postmark"
        }
    }
}
```

Approve it with `agnt allow` and restart your app's script. SMTP mail now lands
in the Outbox. For Postmark, point your client at `AGNT_MOCK_POSTMARK_URL` (for
postmark.js, the `requestHost` option; [Postmark mock setup](/features/mock-coverage#postmark))
with the token `POSTMARK_API_TEST`, send a receipt, and ask your AI to read it
with `mocks {action: "log"}`.

The Outbox and the email mocks are free; bounce test addresses, faults and
playbooks are agnt Pro at $19 per seat per month. See
[Outbox](/features/outbox) and [Mock services](/features/mocks).

Other comparisons: [WireMock and Mockoon](/compare/wiremock-mockoon), [Stripe CLI and sandboxes](/compare/stripe-cli-sandboxes), [webhook tools](/compare/webhook-tools); or back to the [overview](/compare).
