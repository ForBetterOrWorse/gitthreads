---
paths:
  - 'src/components/settings/**/*.tsx'
  - 'src/components/settings/**/*.css'
---

# Settings rows

Build every setting from the shared parts in `src/components/settings/`: `SettingBox` for the bordered box, `SettingRow` for a row with any control, and `SettingSwitchRow` for a row with a switch.

- The control sits at the right of its row, whatever it is and whether or not the row has a description. A position that depended on the description would make controls jump between left and right on one page.
- Related settings share a box, and unrelated settings get separate boxes. Settings that can't be undone go in a box of their own with `danger`.
- A setting and the rows it controls share a box. The child rows are nested under it, and hidden while it is off. When there are no child rows yet, a message takes their place in the box and follows the same rule. It has no border of its own, so it never reads as a box inside a box.
- A titled section below other content goes in `SettingSection`, which sets the same space above it on every page.
- A long list of rows, such as the keyboard shortcuts, is a section with a heading. Its search field sits between the heading and one bordered box, where each group's title is a row on the muted background and dividers run the full width.
- Rows that are still useful while a setting is off stay visible instead, with a banner in the section it is about, not under the switch, that says the setting is off. For example, the user can look up and change keys before turning shortcuts on.
- The description has its own column and never runs under the control. Give a setting one only when it says something the name, the control, and the page don't show. Link it to the control with `aria-describedby`, which `SettingSwitchRow` does itself.
- An on or off setting is a switch, not a checkbox. Settings save at once, and a checkbox suggests a Save button.
- Settings pages that list the same rows as a sidebar show the same icons.
