---
title: Send a component to Figma
---

# Send a component to Figma

Hand a designer the component your app really renders, as Figma layers they can
edit: frames with auto layout, text, images, icons and the CSS variables it
uses. agnt builds the layers from the page's HTML and CSS, so a flex row becomes
a horizontal auto layout and a grid becomes a grid. Sending one component is free.

You need:

- a **Full seat on a paid Figma plan**, and edit access to a Figma design file;
- **Figma's remote MCP server connected to your AI client**. agnt holds no Figma
  login: your AI does the writing through that connection.

## Send it

1. Press **Alt+Shift+I** (**⌥⇧I** on Mac) and click the component.
2. Choose **Design ▾**, then **Send to Figma**.
3. Check what will leave your machine: every text, the images, and what will
   not carry over.
4. Paste the link of the Figma design file it should go to, and choose
   **Prepare request**.
5. The request is now in the agnt panel. Press **Send**. Your AI builds the
   component beside whatever is already on that page of the file, and gives you
   the link.

Every send is a new export. It never changes an earlier one, or anything else
in the file.

## What is left out, and how you know

CSS can do things Figma cannot. agnt lists every one:

- in the dialog, before you send;
- in Figma, in a frame beside the component named
  **agnt: what did not map**. Each name there links to its layer;
- in `limits.json`, in the export's folder.

After the build, agnt compares the text, fonts, sizes and positions in Figma with
the browser's. A difference of more than 2 px is added to the same list.

You will meet these most often:

| On the page | In Figma |
|---|---|
| A font Figma does not have | Another font, named in the list. Install the font in Figma and send again |
| Margins | Spacing, or an extra frame named `margin` |
| `repeat(auto-fit, …)`, percentages, media queries | The layout at the window width you sent it from |
| Hover, focus, transitions and animations | Not carried over. You get the state the page was in |
| `<select>`, checkboxes, `<canvas>`, `<video>`, `<iframe>` | A grey box with the right size |

A colour or size is linked to a Figma variable only when your CSS wrote
`var(--name)` for it. A value that only happens to match one is left as a value.

## What leaves your machine

Text, images, layout and the names of classes and CSS variables go to Figma
under your account, when your AI runs the build. What someone typed into a form
field never does, and neither does text the page hides. The export is saved in
`.agnt/figma/` in your project, so you can read it first.

## If a build stops

Ask your AI to continue the export. It carries on from the last finished step and
does not create anything twice. Until it ends, the notes frame in Figma says
**Incomplete**. To give up instead, ask your AI to discard the export: that
removes only what this export added.

agnt does not read a designer's changes back from Figma yet.
