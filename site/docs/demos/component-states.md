---
id: component-states
title: "Every look a component can take"
description: agnt reads every state a component can take from its real CSS, renders each one in a sealed browser, and shows them as a matrix. Three findings on a component library an AI assistant built; two fixed and rechecked.
---

import DemoVideo from '@site/src/components/DemoVideo';
import MadeWithAgnt from '@site/src/components/MadeWithAgnt';

# Every look a component can take

Kiln is a component library an AI coding assistant built: buttons, fields,
badges and toggles. Every screen looks finished. But a button isn't just one look:
it has a hover, a keyboard focus, a disabled state, sizes and variants, and
nobody clicks through all of them. agnt's design library crawls the app, reads
each component's states straight from its CSS, and renders every one in a
sealed, throwaway browser.

<DemoVideo
  src="/video/component-states.webm"
  poster="/img/component-states-poster.webp"
  label="Demo: Kiln's component library looks finished; agnt's design library crawls it with state rendering on, shows the Button matrix of every variant and state, and reports three findings: no visible keyboard focus, a hover that drops text contrast to 1.8 to 1, and a hover rule that was never tested. Claude fixes the focus rule and the ghost hover color and rechecks just those two findings; the matrix renders again with focus rings and readable hover text." />

*Narrated, 2:17. Kiln is a small component library made for the film.*

**At a glance**

- **Problem:** A component library looks right in its default state, but its other states (hover, keyboard focus, disabled, variants) are never all looked at.
- **Edge case:** A focus ring removed by one CSS rule, a hover color that fails contrast, and a hover rule no example could test.
- **agnt features:** The [design library](/features/design-library) with state rendering (`design_library {action: "crawl", states: true}`), the Matrix tab, findings, and a targeted `recheck`.
- **Result:** Three findings, each naming the rule to change; after the fix, a recheck of just those two findings re-renders their states and both are resolved. The third, a review item, stays.

## What happens

**The library.** Kiln's Projects page, close on the ghost Export button: the
cursor hovers it on camera and its text all but disappears. Pulled back, labels
name the states a single screenshot never shows.

**The crawl.** Claude calls
`design_library {action: "crawl", states: true}`. agnt crawls the three pages,
reads every stylesheet, works out each component's state dimensions from its
selectors, and renders the states in disposable, network-sealed browser
contexts. The log shows the real answer: 137 states across all components, how
long it took, and three findings.

**The matrix.** First, the hover's CSS rule sits beside what agnt drew from it.
Then comes the Button component's Matrix: each of the seven rows a real variant, each
column a state read from the CSS (hover, keyboard focus, disabled, forced
colors), each cell a real render. Six core states are in view. Cells with findings are marked by severity.

**The findings.** The ghost button's hover text at 1.80:1 against the 4.50:1
minimum (Export and Filter both do it), no visible keyboard focus on any button (`.btn:focus{outline:none}`),
and `.card .btn--link:hover`, which was not tested because no link button sits
inside a card on these pages. Each finding names the rule,
the declaration and its source line, such as `src/buttons.css:4`.

**The fix.** Claude edits those two source lines. It gives the ghost
hover readable text, swaps the focus rule for a `:focus-visible` ring, and calls `design_library {action: "recheck"}` for
those two findings only. It re-renders just their states, and both are
resolved. The hover text goes from 1.80:1 to 14.30:1. The matrix renders again with the rings and the hover text visible;
the review item about the untested rule stays, for you to decide.

<MadeWithAgnt demo="component-states">

Every rendered state, finding and duration on screen came from agnt's own runs against Kiln, a sample component library in the demo's own folder. Because the first crawl takes about a minute, it ran on the same project just before filming and the video shows its real result and measured time. The recheck ran on camera with its wait cut out, and the source edits are scripted.

</MadeWithAgnt>
