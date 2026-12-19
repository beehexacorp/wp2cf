# Multi-slot shells (#49)

## Problem
`export.mjs` finds the content root of a template by diffing three sample pages and taking the lowest common ancestor (LCA)
of everything that differs. The root becomes the single slot of the shell (`before` + `<!--WP2CF-CONTENT-->` + `after`).
twentynineteen puts a post's featured image, title and byline *inside* `header#masthead`, so the differences sit in two
branches (`#masthead`, `#content`) and the LCA is `#page`. The shell shrinks to a few hundred characters and every page
file carries the whole header, menu and footer (about 25 KB on 4641 posts in the report).

## Design
A shell may have **several slots**. One slot per branch under the wrapper, in document order.

| | single slot (all existing output) | multi-slot (new) |
|---|---|---|
| `shells.json` entry | `{ before, after, sample }` | `{ before: "", after: "", parts: [p0, p1, …, pn], main, sample }` — n slots, n + 1 parts |
| page file body | the slot's HTML | slot bodies joined by `<!--WP2CF-SLOT-->` |
| render (`Page.astro`) | `before + body + after` | `p0 + s0 + p1 + s1 + … + pn` |

`main` is the index of the largest slot at export time. A page without the marker (404, a page added later) is placed there.

### When it is used
Only when the single-LCA result is clearly wrong, so well-behaved sites export exactly as before:

1. the single root has a path (not `<body>`), and what is left outside it (the shell) is under 10% of the page;
2. splitting the diff paths by their first step under the root gives 2 to 4 slots, every one resolvable on the sample page;
3. the multi-slot shell is more than 4× the single one and over 20% of the page.

If any condition fails, or a page lacks one of the slot nodes, that page uses the old single-root path (its own shell).

### Backwards compatibility
* `shells.json` entries and page files of existing workspaces are untouched; multi-slot only appears on re-export, and only for templates meeting the rules above.
* Single-slot shells keep `before`/`after` and no `parts`, so `Page.astro`'s old branch is unchanged.
* A multi-slot shell keeps `before`/`after` as empty strings: an older template renders it without chrome rather than with duplicated markup.
* Page files stay `frontmatter + html`; a body without `<!--WP2CF-SLOT-->` is read as one slot.

### Not covered
* More than 4 slots, or a difference located on the wrapper itself, falls back to the single root.
* Slot order is the document order of the sample page; pages of one template are assumed to share structure.
* Menu "current item" state is re-added per part (`markCurrent`), which is fine because slots are cut at element boundaries.
