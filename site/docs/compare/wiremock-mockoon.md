---
title: "WireMock alternative for payment API mocks"
sidebar_label: "vs WireMock and Mockoon"
description: "A WireMock and Mockoon alternative for payment APIs: agnt ships stateful Stripe, PayPal and email mocks with failures on demand. When to choose each."
keywords: [WireMock alternative, Mockoon alternative, mock payment API, API mocking tool, Prism mock server, mock Stripe API]
slug: /compare/wiremock-mockoon
---

# WireMock alternative for payment API mocks: agnt vs WireMock and Mockoon

**Short answer:** agnt is a WireMock alternative only for the payment, email
and SMS providers it ships. Choose WireMock or Mockoon to mock *any* HTTP API, especially
your own or one agnt does not ship. Choose agnt, an open-source local tool
your AI coding assistant drives, when the API is a payment, email or SMS
provider it ships and you want that provider's behaviour without writing the
stubs yourself. The basic Stripe mock and the email and SMS mocks are free; the
other gateways, faults and playbooks are agnt Pro. They also work together:
agnt can run your own JSON-described mocks, and nothing stops you running
WireMock beside it for everything else.

## WireMock, Mockoon, Prism and agnt at a glance {#at-a-glance}

| | WireMock | Mockoon | Prism | stripe-mock | agnt |
|---|---|---|---|---|---|
| Mocks any HTTP API | Yes | Yes | Yes, from OpenAPI | Stripe only | Your own, from a JSON file (exact, regex and presence matching, templates), or written from a recording; plus 13 built-in providers |
| Built-in provider behaviour | Templates (the library includes Stripe and PayPal) | A library of mock samples for public APIs | From the OpenAPI document | Stripe's OpenAPI fixtures, stateless ([stripe-mock compared](/compare/stripe-cli-sandboxes#stripe-mock)) | Stateful mocks with provider rules: idempotency keys and test cards (free for a plain Stripe payment); declines, bounces and other gateways *(Pro)* |
| State across calls | Scenarios (state machines); Cloud adds persistent state | CRUD on JSON data | No | No | Yes, per provider; scenarios (state machines) and CRUD collections in your own mocks |
| Webhooks and callbacks | Yes | Yes | OpenAPI callbacks | Not found in docs | Provider webhooks, signed where the provider signs them |
| Failure injection | Delays, empty or malformed responses, connection reset; Cloud adds a chaos mode | Latency, rule-based or random responses | Not found in docs | Not found in docs | Error statuses, latency, dropped requests, lost responses, on demand or per route in your own mocks *(Pro)* |
| What you can verify | Requests made to the mock | Request log | Requests and responses against the OpenAPI document | No | Call and webhook log with your app's answers; playbooks also check your app's resulting state *(Pro)* |
| Record and playback | Yes, as a proxy in front of the real API | Yes, as a proxy | No | No | A mock file written from what agnt's proxy recorded: the app's own API and the page's calls to other origins. Calls your server makes are not recorded |
| GUI | WireMock Cloud | Desktop app | No | No | Panel tab in the browser, plus your AI via MCP |
| Licence | Open source; Cloud has paid plans | Open source; Pro has paid plans | Open source | Open source | Open source; Pro is paid |

*Checked against each project's documentation in December 2026:
[WireMock faults](https://wiremock.org/docs/simulating-faults/),
[WireMock state](https://wiremock.org/docs/stateful-behaviour/),
[WireMock templates](https://www.wiremock.io/templates),
[WireMock Cloud chaos](https://www.wiremock.io/post/testing-api-client-code-resiliency-with-wiremock-cloud),
[Mockoon features](https://mockoon.com/features/),
[Prism](https://github.com/stoplightio/prism) and its
[callbacks guide](https://github.com/stoplightio/prism/blob/master/docs/guides/04-callbacks.md),
[stripe-mock](https://github.com/stripe/stripe-mock).*

## When WireMock or Mockoon is the better choice {#when-wiremock-or-mockoon-is-the-better-choice}

- **You need gRPC, WebSockets or deep matching.** WireMock and Mockoon mock
  anything with an HTTP interface, and WireMock also does gRPC, GraphQL and
  WebSockets. agnt's [own-mock format](/features/mocks#write-your-own) matches
  on exact values, regular expressions and presence, with stateful scenarios,
  sequenced responses, templates and per-route faults, but WireMock's JSONPath
  and XPath matchers and Handlebars helpers go further.
- **You want to record what your server sends a real API.** WireMock and
  Mockoon record as a proxy in front of the API, so they see your server's
  calls. agnt [writes a mock from a recording](/features/mocks#from-recording)
  of what its own proxy saw, the app's API and the page's calls to other
  origins, and never forwards to a real provider.
- **Your team shares mocks.** WireMock Cloud and Mockoon Pro sync mocks across
  a team and host them. agnt runs on each developer's machine, on loopback
  only.
- **You need a GUI to build stubs.** Mockoon's desktop app is the easiest way
  to click a mock together.
- **Your tests run on the JVM.** WireMock's JUnit integration is hard to beat.

WireMock Cloud also offers an [MCP server](https://docs.wiremock.io/ai-mcp/mcp-installation),
so a coding assistant can drive it too.

## When agnt is the better choice for payment API mocks {#when-agnt-is-the-better-choice}

- **You do not want to write the provider.** A WireMock stub for
  `POST /v1/payment_intents` answers what you told it to. agnt's Stripe mock
  creates the PaymentIntent, refuses a card that is not one of Stripe's
  published test cards, keeps the object so a later `GET` returns it, honours
  the `Idempotency-Key` header, and sends the signed webhook.
- **You need the provider's failure cases, not just HTTP errors.** A Postmark
  recipient at `inactive.agnt.test` hard-bounces, and the next send to that
  address is refused with Postmark's ErrorCode 406 until the bounce is
  reactivated *(Pro)*. Writing that as stubs means modelling the bounce list yourself.

- **You want to lose an answer** *(Pro)*. A `lost_response` fault lets the
  mock do the work, then drops the connection: the mock has stored the charge
  or captured the email, and your app sees only a failure. WireMock can reset a connection
  and keep scenario state, so you can build this, but you script both halves
  yourself: the stored result and the dropped reply.
- **The page loads Stripe.js or the PayPal SDK.** Opened through agnt's proxy,
  the page gets agnt's stand-in for the Payment Element and PayPal's
  buttons, talking to the same mock as your server.
- **You want the check, not just the mock.** A playbook such as
  `charge-timeout-retry` drives your app through the failure and reports
  whether it charged once. *(Pro)*

## Using WireMock and agnt together {#using-them-together}

agnt does not take over your traffic: your app reaches each mock through an
address in its environment (`AGNT_MOCK_STRIPE_URL` and so on), so a WireMock
server for your internal APIs can run beside it. A common split is agnt for the
payment and email providers it ships, and WireMock or Mockoon for the rest.

## Try agnt's payment mocks {#try-it}

[Install agnt](/getting-started) and connect your AI assistant, then add a
`mocks` block to `.agnt.kdl`:

```kdl
mocks {
    app "http://localhost:3000"
    services {
        stripe {
            webhook "http://localhost:3000/api/webhooks/stripe"
        }
    }
}
```

Approve it with `agnt allow`, restart your app's script, and point your Stripe
SDK at `AGNT_MOCK_STRIPE_URL` with any key starting `sk_test_`
([point each SDK at the mock](/features/mocks)). Pay with `4242 4242 4242 4242`: the
mock creates the PaymentIntent, and your AI can read the call and the webhook
your app received with `mocks {action: "log"}`.

The basic Stripe mock is free; faults, playbooks, the other gateways and the
rest of Stripe are agnt Pro at $19 per seat per month.
The [mock coverage page](/features/mock-coverage) lists every supported operation.

Other comparisons: [Stripe CLI and sandboxes](/compare/stripe-cli-sandboxes), [email testing tools](/compare/email-testing), [webhook tools](/compare/webhook-tools); or back to the [overview](/compare).
