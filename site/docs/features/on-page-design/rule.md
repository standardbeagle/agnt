---
title: Edit a rule
description: "Edit the CSS rule behind an element instead of the element itself: pick the rule or write a selector, see its matches outlined, and send the change to your AI."
---

# Edit a rule

1. Open **Inspect** and click a matching element. For a conditional rule,
   [choose the state or query](width.md) first. Changing it later unpins a rule.
2. Open **Scope**. Under **A rule**, check the selector, stylesheet and
   conditions, then choose the rule. Alternatively, open **Rules** beside
   a property and choose a declaration. **wins** marks the effective one.
   Crossed-out declarations lost the cascade.
3. Edit the property. Check the match count in **Scope**. Inspect outlines up to 200 matches. A rule chosen in Scope checks all current matches. A rule applied from a selection checks up to 200 selected elements. For a complete live check, the message reports how many matches remain unchecked. A dashed amber outline means
   another declaration wins. Reopen **Scope** to see which one.
4. Review the pending change and choose **Attach Changes**. Choose **Selected
   elements** in **Scope** to resume individual edits.

## Use your own selector

Under **A selector**, choose a suggestion or type CSS such as
`.card.featured` and press **Enter** or choose **Use selector**. Invalid CSS
keeps your previous choice. Inspect edits an exact rule in the chosen scope
or previews a new rule and suggests where your AI can add it.

## Start from an edited row

**Apply to the rule** edits the shared winning declaration. **Add to a rule**
lists rules matching every selected element. Both require a readable rule
in the exact scope. If none qualifies, keep the individual edits.

## Which rules qualify?

A base or standalone state excludes media and container queries, even
when they match. A query scope requires that exact enclosing query. Layers
and matching `@supports` blocks qualify. Inspect excludes failed or
unverified conditions and counts unreadable stylesheets. **Rules** names
the ancestor for inherited values.

If CSS reloads, Inspect checks the rule again. If it changed or disappeared,
Inspect reports which selected elements keep the preview as individual edits.

## What your AI receives

Individual edits use `style-edit`, existing rules use `style-rule-edit` and
a new selector uses `style-new-rule`. A new rule includes the declarations,
scope, match count, up to 20 examples and a suggested location. Generated
sheets or utility layers prompt a suggestion to use your own CSS file.
Each rule declaration includes the override count and up to 20 examples.
