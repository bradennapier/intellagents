# Spacing, type and motion in intellagents

## Browser support

The app supports the latest stable Chrome only. Use any CSS or JavaScript feature that Chrome ships, also a new one, with no fallback and no polyfill. Examples: container size and style queries, `scroll-state()` queries, anchor positioning, `interestfor`, `popover="hint"`, `commandfor`, `@starting-style`, view transitions, `::details-content` and `interpolate-size`.

## Sizes

Use the sizes in `src/ui.css`. Tailwind utilities and component CSS use the same base unit of `0.25rem` (4 px at the default text size). For example, `p-4` and `padding: var(--space-4)` give a panel the same inset.

| Element         | How to size it                                                                                                                                                                                                                |
| --------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Icon and label  | Start with an 8 px gap. Use a 4 px gap for a small status mark next to its value.                                                                                                                                             |
| Event header    | Use `--row-h` for the minimum height. Align the icon, label and timestamp on one row when space permits. Let the header grow when text wraps.                                                                                 |
| Related content | Use 8 px to separate items in the same group, 12–16 px inside a panel, and 24–32 px between major sections.                                                                                                                   |
| Text block      | Use `--text-pad` on each side (`--text-pad-tight` inside a card, also named `--prose-pad`) and `--leading-prose` for line spacing. Leave a separate gap between paragraphs. Keep long prose around 65–75 characters per line. |
| Type            | Use `--text-xs` for timestamps and secondary counts, `--text-sm` for controls, and `--text-md` or `--text-lg` for reading. Use a heading size for a change of subject.                                                        |
| Code and diffs  | Keep the code's indentation. Let wide lines or tables scroll inside their panel. Give the panel the same inset as adjacent prose.                                                                                             |
| Dense charts    | Keep the chart's geometry accurate. Tick marks and short bars can be smaller than a spacing step. Give the accompanying text and controls their own room.                                                                     |

Check a long prompt, a multi-paragraph reply and a wide diff at desktop and phone widths. On touch screens, give primary actions at least 44 px of target height. Check that zoomed text wraps and that a row with several lines keeps its padding.

## Owner rules for every page

These rules come from the owner's review (`REQUEST.md` follow-ups 7, 9, 10, 11 and 12). They apply to every area.

| Rule          | How to follow it                                                                                                                                                                                                                                                                                                                                                                                                                                         |
| ------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Buttons       | Use `.text-button` (secondary) or `.view-button` (primary) from `shell/shell.css` "Buttons". The icon and the label stay on one line, and the label does not wrap. Give every button of one group the same height: `--control-h`, or `--control-h-sm` for all of them.                                                                                                                                                                                   |
| Toolbars      | Put a row of buttons, fields and links in `.toolbar`. It wraps as a whole: beside a title it moves under the title first, then it wraps between its items. A card head's actions (`.data-card-actions`) work the same way.                                                                                                                                                                                                                               |
| Selects       | Give a page select the class `menu-select`. Its list opens as the shared overlay menu (`appearance: base-select`). Keep the field look in the page rule.                                                                                                                                                                                                                                                                                                 |
| Overlays      | Every tooltip, hover card, popover, menu, select list, dialog and sheet uses the one overlay surface (`shell/overlay.css`, tokens `--overlay-*`). A component sets only its layout and radius. Never run an opacity, filter or mask animation with fill mode `both` or `forwards` on an ancestor of an overlay: the blur then shows nothing.                                                                                                             |
| Card grids    | Cards in one grid have one size. Use CSS grid for the cards and subgrid rows for their parts (head, body, foot), with `1fr` body tracks, so heads and bodies line up (examples: Ask starters, Settings "Connected services"). A card that is a size container (`.card`) or has layout or paint containment cannot be a subgrid: drop `container-type` and `contain` on it, or keep it equal by grid stretch. In one column, cards keep their own height. |
| Wrapped lines | UI text has a line height of at least `--leading-normal`, prose `--leading-prose`. A flex or grid row that wraps has a row gap of at least `--space-1`, and `--space-1_5` or more when its items carry icons or chips.                                                                                                                                                                                                                                   |
| Card look     | Fable's card conventions only: the glass edge (`--glass-edge`), Fable shadows, small radii, the card head (`.data-card-head`). No bright borders, gradient fills or header bands.                                                                                                                                                                                                                                                                        |

## Motion

Use the timing values in `src/ui.css`. Use `--duration-fast` (120 ms) for a control's response, `--duration-base` (200 ms) for a fade, and `--duration-layout` (260 ms) with `--ease-layout` when content changes size.

When a row opens or closes, move the rows below it through the full distance. Let a second click reverse the movement. Keep the control in place and preserve keyboard focus. Use the shared disclosure styles for in-page details. Mark floating menus with `data-overlay` so opening one keeps nearby rows in place.

Use an element view transition for a result, label or chart that changes in place. Limit the capture to the component that changed. Use a page transition when the user navigates to another page. Typing, live updates and deep links must respond immediately.

Check both directions with a keyboard and a pointer. Try a long reply or diff on its first open. With reduced motion enabled, the same controls must reach the same state immediately.

## Containers

A component changes its layout from the space it has, not from the viewport width. The dock, the rail and a side pane all take space from the page.

| Container   | Name and type             | Where                                                                             | Use it for                                                                   |
| ----------- | ------------------------- | --------------------------------------------------------------------------------- | ---------------------------------------------------------------------------- |
| Page column | `page`, inline size       | `.shell-main` (`shell/shell.css`)                                                 | Page layout and page parts: a narrow page column, also when the dock is open |
| Rail        | `rail`, inline size       | `.rail`                                                                           | The compact rail: icons over short labels below 8rem                         |
| Top bar     | `topbar`, inline size     | `.topbar`                                                                         | The page trail and the search field                                          |
| A component | its own name, inline size | the component root, for example `result-table`, `card`, `home`, `session-results` | The component's own forms: rows to cards, columns to a stack                 |

- Name every container (`container: <name> / inline-size`). An unnamed query matches the nearest container of any name and breaks when someone adds one between.
- Query the nearest container that sets the space: a card queries `card`, a page part queries `page`.
- Never put a `position: fixed` element (outside the top layer) inside a size container: containment can change its containing block. Popovers and dialogs are in the top layer and are safe.

Context that is not a size goes in an inherited custom property, and a component reads it with a style query. The shell sets these on `.app-shell` and on `.dock`:

| Property       | Values               | Set by                         | Use it for                                                                                                           |
| -------------- | -------------------- | ------------------------------ | -------------------------------------------------------------------------------------------------------------------- |
| `--density`    | `regular`, `compact` | `.dock` sets `compact`         | Shorter rows and smaller gaps where each line costs more, for example result tables in Ask (`shell/table/table.css`) |
| `--dock`       | `closed`, `open`     | `.app-shell[data-dock='open']` | A page part that changes when the dock shares the window                                                             |
| `--sticky-top` | a length             | `.dock` sets `0px`             | Where level-1 sticky bars stick. Absent: under the top bar (`--topbar-h`)                                            |

```css
@container style(--density: compact) {
  .result-table tbody td {
    block-size: var(--control-h);
  }
}
```

## Sticky bars

A sticky bar keeps the context of the content that scrolls under it. Use the `.sticky-bar` system in `shell/shell.css`:

1. Put the bar in an element with `className="sticky-bar"` and `data-level="1"`, `"2"` or `"3"`. Level 1 sticks under the top bar, level 2 under level 1, level 3 under level 2.
2. Put the visible bar in a child with `className="sticky-bar-surface"`. It turns into a glass bar with an edge and a shadow only while it is stuck (`scroll-state(stuck: block-start)`).
3. On the page, set `--sticky-1-h` (and `--sticky-2-h`) to the block size of the bar above, and give that bar the same block size. Example: Charts (`gallery/GalleryPage.tsx`, `src/styles.css`).

Keep each bar to one row and under 12 % of the viewport height. Stack at most 3 levels. Do not change a size in the stuck state: the scroll position would jump. A table that scrolls in its own box keeps its own sticky header (`shell/table/table.css`).

## Scrolling inside a scrolling page

One wheel gesture scrolls one container (`shell/scroll-latch.ts`). A gesture is a run of wheel events with gaps under 250 ms.

- The container under the pointer that can scroll in the wheel direction takes the gesture. A nested container that moves under the pointer during the gesture does not take it.
- At its edge, the container keeps the gesture: the parent does not scroll. After a pause, a new gesture at the edge scrolls the parent.
- A pointer move of 6 px or more ends the gesture, so hover and clicks work again at once.
- An element that uses the wheel itself (a zoomable timeline) sets `data-wheel-latch="off"` and handles its own wheel events.

## Narrow screens

- Pass the sentence that explains a page as `intro` to `ViewHeader`. Below 40rem of page width it leaves the screen, and screen readers still read it. Put a message that the reader must see in `children`.
- Keep the visible name of a control whose icon alone does not explain the action.
