---
title: Send a component to Figma
description: "Send a component from your running app to Figma as editable layers, built from the page's real HTML and CSS rather than a screenshot."
---

# Send a component to Figma

Hand a designer the component your app really renders, as Figma layers they can
edit: frames with auto layout, text, images, icons and the CSS variables it
uses. agnt builds the layers from the page's HTML and CSS, so a flex row becomes
a horizontal auto layout and a grid becomes a grid. Sending one component is free.

{/* Film, ready to publish. Take this comment away in the change that drops `draft` from
demos/send-to-figma.md and pins its media; the import goes below the front matter.

import DemoVideo from '@site/src/components/DemoVideo';

<DemoVideo
  src="/video/send-to-figma.webm"
  poster="/img/send-to-figma-poster.webp"
  label="Demo: a berth card from a running app arrives in Figma as editable layers" />

[What happens in the film](../../demos/send-to-figma.md)
*/}

You need:

- **your app open through agnt** (the proxy address in agnt's status bar), and
  your AI connected to agnt in the same project folder. The button and the saved
  export both belong to that project;
- a **Full seat on a paid Figma plan**, and edit access to a Figma design file;
- **Figma's remote MCP server connected to your AI client**. agnt holds no Figma
  login: your AI does the writing through that connection;
- for a component with images, an AI client that can run `curl`, which uploads
  them to Figma.

## Send it

1. Press **Alt+Shift+I** (**⌥⇧I** on Mac) and click the component.
2. Choose **Design ▾**, then **Send to Figma**.
3. Review the component name, route, text, images and differences. Expand
   **Layer names** to see each distinct name. **CSS variables** shows each
   name and description. Selectors omit attribute values.
4. Paste the link of the Figma design file it should go to, and choose
   **Prepare request**. A link copied from a page or a layer (with `node-id` in
   it) puts the component on that page. A plain file link uses the first page.
5. The request is now in the agnt panel. Press **Send**. If you had an unsent
   message there, it is left alone and you get the request to copy instead. Your
   AI builds the component beside whatever is already on that page of the file,
   and gives you the link.

Every send is a new export. It never changes an earlier one, or anything else
in the file.

## What is left out, and how you know

CSS can do things Figma cannot. agnt lists every one:

- in the dialog, before you send;
- in Figma, in a frame beside the component named
  **agnt: what did not map**. Each name there links to its layer. A text links to
  the frame around it;
- in `limits.json`, in the export's folder.

Losses that several layers share are explained once, with every layer linked.

After the build, agnt compares Figma with the browser: the text, the font and
size of every run, and where each layer sits. A different text or font, or a
distance of more than 2 px, is added to the same list. Where Figma had to use
another font, the layers that moved or changed size with it are listed apart, and
your AI tells you how many there are.

You will meet these most often:

| On the page | In Figma |
|---|---|
| A font Figma does not have | Another font, named in the list. Install the font in Figma and send again |
| Margins | Spacing, or an extra frame named `margin` |
| `repeat(auto-fit, …)`, percentages, media queries | The layout at the window width you sent it from |
| `clip-path`, `mask`, filters other than blur | Drawn without them |
| Hover, focus and transitions | Not carried over. You get the state the page was in |
| Rotation | A rotated element stays rotated and editable. Scale, skew and 3D keep only the space they take up |
| Animations | A finished one keeps its last frame. One that is still running is left out: you get the component as it looks without it |
| `<select>`, checkboxes, `<canvas>`, `<video>`, `<iframe>` | A grey box with the right size |

A colour, gap or padding is linked to a Figma variable when your CSS wrote
`var(--name)` for it. A value that only happens to match one is left as a value.
A border links only when every visible side uses the same variable.
A variable used for anything else, such as a radius or a font size, keeps its
current value and is listed.

If a stylesheet from another site cannot be read, agnt cannot tell which sizes
and variables it sets. The list says so, and grid tracks keep their measured
sizes.

## What leaves your machine

When your AI runs the build, Figma receives the text, images, layout, layer
names, CSS variable names and descriptions, and list of differences under
your account. Layer names come from your
`data-component`, `id`, `data-testid` and class names.

Left out:

- what someone typed into a form field, or any editable text. A placeholder is
  kept;
- text the page shows only as dots (`-webkit-text-security`). The list says so;
- the address of an image or mask file, also where the list names the setting;
- anything hidden by `display`, `visibility`, `opacity: 0`,
  `content-visibility: hidden` or a closed `<details>`. An element that is
  invisible but takes up room becomes an empty, invisible frame named `hidden`.

Text that is only moved or clipped out of view, such as a label for screen
readers, is still on the page, so it is sent. The dialog lists every text before
you send. If your app shows typed text somewhere else on the page, such as a
live preview, that is ordinary text and is sent. The export is saved in
`.agnt/figma/` in your project, so you can read all of it first.

## If a build stops

Ask your AI to continue the export. It carries on from the last finished step and
does not create anything twice: Figma applies a step completely or not at all,
and a step that ran keeps its result in the file. If a layer of an unfinished
build was moved to another frame, deleted or copied, the build stops and says
so. Until it ends, the notes frame in Figma says **Incomplete**.

To give up, ask your AI to discard the export: that removes only what this
export added. It stops, and names the layer, if you copied, added or moved
something inside the unfinished build. Move your work out, delete copies or
return moved layers to their original frames. Then ask again.

A finished export is yours. To remove it, delete the component, the frame beside
it and, if there is one, the variable collection `agnt / <component> · <id>`.

If **Prepare request** takes too long to answer, the export may still have been
saved. The dialog says so: ask your AI to list the exports before you send
again.

A component can have up to 500 layers and 8 MiB of images.

agnt does not read a designer's changes back from Figma yet.
