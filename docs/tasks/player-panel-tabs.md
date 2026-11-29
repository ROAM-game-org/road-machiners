# Player panel tabs

**Status:** executing
**Branch:** claude/handheld-gaming-optimization-hejpen
**Worktree:** /Users/boris/Documents/Korovan/.worktrees/handheld-controls
**Goal:** The inventory, the character screen (Skills, Standing, Map) and the modal journal show one tab row of five tabs in one fixed frame, so a handheld player opens one panel and steps through all five with LB and RB, mouse or touch. I, J, C, M, the HUD system keys and the ring entries open the panel on their tab and close it when pressed on that tab. The owner confirms the feel on the ROG Ally. Useless if: the frame or tab row moves between tabs; switching loses the picked skill, part, scroll or map zoom; LB and RB do not step the five tabs; some of the five lack the row; the town inventory, loot, downed loot, turn time under the inventory or the side journal break.
**Mode:** hands-off

## Context

- `ModalScreens` in `game/src/three/screens.ts` owns three separate screens: `InventoryScreen`, `CharacterScreen` (tabs Skills, Standing, Map) and `JournalScreen`. Each has its own root, frame size and head.
- Every inventory rule keys on `screens.inventory.isOpen()`: `InventoryTime`, `modalOpen`, `inventoryOk`, `blockingOpen`, loot and look paths, panel cues.
- The journal opens as a non-blocking side column beside the world, or as a modal under a scene or on a narrow layer.
- LB and RB call `stepTab()` in `pad-dom.ts`, which clicks the next `[data-tab]` inside the panel under the reticle.

## Design

Keep the three screen objects and their roots. Each draws one shared head, built by `game/src/ui/player-tabs.ts`: the five tabs Inventory, Skills, Standing, Map, Journal as `[data-tab]` keys, the tab's own extra controls (map zoom), and Close. All three roots take the class `player-panel`, one fixed frame from `--modal-top` to the bottom edge at the modal width. A tab switch closes one root and opens another in the same frame.

- One path opens a tab. `ModalScreens.pressTab(tab)` closes the panel when the tab is already shown, and otherwise switches to it. Keys I, J, C, M and the tab clicks reach it through the game key handlers in `game.ts`, so turn waits stay as they are. Standing has no key, so `UiHost.pressPanelTab()` runs it with C's gates.
- A switch keeps state, and only a fresh open resets it: the picked skill, the map view, the inventory's picked part, zoom, loot or looked-over truck, and the scroll of every scroll area per tab.
- A switch carries the scene's `over-scene` look to the next root.
- The pad treats any two `player-panel` roots as the same screen, so after LB or RB the reticle stays where it was.
- The inventory frame is no longer trimmed to its truck, since the frame must match the other tabs.

TDD: yes for `ModalScreens.pressTab` and the state keeping, through fake roots in Vitest. Layout and pad behavior are checked in the browser with `scripts/pad-check.mjs`.

### Invariants

- IV1: `inventory.isOpen()` is true only while the Inventory tab shows. Leaving the tab commits the refit plan, as close does today.
- IV2: The side journal opens, closes and stays non-blocking as today when J is pressed with the panel closed.
- IV3: `InventoryView` hosted in town, outpost, full shop and truck trade is unchanged.
- IV4: Only the five panel tabs carry `data-tab` inside a panel root.

### Assumptions

- AS1: The modal width frame fits the skill page and the journal at 1280x720 and 1067x600 without new layout rules beyond width caps.

## Plan

1. `player-tabs.ts`: `PanelTab`, offered tabs with the same mode gates as the keys, the head row, scroll keep and restore.
2. Screens: character, journal and inventory draw the shared head. Character `open(tab, fresh)`. Journal `open(form)` with a panel form. Inventory `hide()` and `reopen()` keep the picked part and view. Bench without its own title and close bands.
3. `ModalScreens.pressTab`, `shownTab`, `panelTab`. `game.ts` keys and `UiHost.pressPanelTab`.
4. CSS: `player-panel` frame in `game/src/ui/styles/panel.css`.
5. Pad: same-screen rule for panel roots. Pad check step: open by I, C, M, J and the ring, RB and LB through all five, B closes, at both sizes.
6. Docs: ui.md worked examples and the Map tab rule.

## Conclusion

### Hands-off decisions

- make: size Medium, full flow.
- make: worked in the existing worktree and branch the owner named, not a new one. The owner allowed the push.
- udesign: J with the panel closed still opens the side journal beside the world. Inside the panel, the Journal tab shows the modal journal. A five-tab row on the side column would be mouse-only, since the pad treats the side journal as part of the world.
- udesign: tab order Inventory, Skills, Standing, Map, Journal, with the existing catalog words, so no new Russian text.
- udesign: the heads drop the Character, Inventory and Journal titles. The lit tab names the page.

### Deferred (needs user input)

- Side journal: the owner may want J to open the panel's Journal tab instead of the side column.
