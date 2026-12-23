# On-page design: storyboard (review draft)

About 103 s. One synthetic page ("Relay", a bike-courier landing page in
`app/`), the real agnt daemon and proxy, and the real `agnt run claude` with a
scripted stand-in for Claude (`bin/claude`) that applies exactly what agnt
sends. Every on-screen value is measured live; the take throws when a proof
does not hold (see `segments/page.mjs`).

| Time | Beat | On screen | Narration |
|---|---|---|---|
| 0.0 | Cold open | The verified page, a slow push: "Designed on the page. Saved in the source." | (none) |
| 0.4 | Context | The page as built; labels: heavy grey headline, flat cramped button, small phone shot | n1: what we are looking at and what is off |
| 12.7 | agnt | Stamp "wraps your AI coding tools, adds an augmented view of the browser"; panel → Inspect (composer bar) → the headline | n2: what agnt is; Inspect |
| 24.2 | Style editor | Typography rows: font-weight 800 → 600, colour typed as #1b2a4a, live | n3: real styles grouped like a design tool |
| 35.4 | Quick palette | Attach, Re-select, the button: radius 12, padding 16, fill brand orange, live | n4: the palette beside the element |
| 45.8 | Hover state | Edit menu → Hover; the state is forced on the button; fill a darker orange | n4h: hover without the pointer |
| 55.8 | Resize | Re-select, the phone shot (under the panel, picked through it); corner drag with the live W × H readout, snapped to the grid | n5: drag a corner |
| 62.4 | Queued | Release: the size joins the Attach queue ("queued: W × H"), then Attach | n6 |
| 66.4 | Send the rest | The panel with the attached style edits; one line; Send | n7 |
| 73.8 | Claude's side | Lane: each element, the rule it edits, tokens (var(--ink), var(--space-4), var(--brand)), the new .cta:hover rule, reload | n8: rule, token, hover rule |
| 85.3 | Verified | The page rebuilt from the source alone; labels with measured values; the button darkens on hover | n9 |
| 95.1 | Tagline | Slow push | n10a: "agnt. Design on the real page. Your AI writes the..." |
| 99.6 | End card | "Design on the real page. Your AI writes the code." | n10: "code." |

Questions for review: the voice (house MiniMax voice), which beats to cut
(the hover beat and the resize could each stand alone), and what the promo cut
should lead with.
