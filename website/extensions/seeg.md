---
title: sEEG contacts
---

# sEEG contacts

![The sEEG contacts extension editing subject P077: coloured electrode shafts in the 2×2 panes, labelled contacts on the head in 3D, and the SEEG CONTACTS panel.](/seeg-extension-p077.webp)

`tetravox.seeg` is a contact editor for stereo-EEG depth electrodes. It opens a registered CT and the BIDS
`electrodes.tsv` localised on it, lets you correct the contacts, and saves the table back with a backup and
an edit log. It reads and writes the same files as the 3D Slicer _SEEG Contact Editor_, so the two can be
used on the same subject.

Each electrode is drawn in its own colour. Contact numbers and names never change unless you press
**Re-fit** or **Renumber tip-first**.

## The workflow

1. **Open a subject.** Open the registered CT or its `_electrodes.tsv`; the panel finds the other beside
   it, along with the subject's T1. A 3D Slicer `.fcsv` works too.
2. **Select and move.** Click a contact to select it; drag it in a 2D pane to move it. **Add** (`a`) places
   new contacts on the chosen electrode; `n` / `p` step along the shaft.
3. **Correct the shaft.** **Snap** (`s`, `⇧S` for the whole electrode) moves a contact onto the metal it
   sits in. **Re-fit** (`f`) fits a line through a shaft and re-spaces its contacts. **Flip tip** (`t`)
   sets which end is contact 1. **Ghost** (`g`) and **Wire** (`d`) change how contacts are drawn. Undo is
   `z`, redo `⇧Z`.
4. **Save.** **Save** writes the table back, keeping the previous one as a timestamped `.bak` and writing an
   `_editlog.json` of what changed. ⌘S saves the _scene_, not the table.

## Install

**File ▸ Extensions…** → _sEEG contacts_ → **Download & enable**, then accept its permissions.

## Links

- [Using sEEG contacts](/guide/seeg-contacts) — step-by-step usage
- [Source repository](https://github.com/idossha/tetravox-seeg) ·
  [latest release](https://github.com/idossha/tetravox-seeg/releases/latest)
