---
title: sEEG contacts
---

# sEEG contacts

Check and correct the contacts of stereo-EEG depth electrodes on a registered CT, then write the BIDS
`electrodes.tsv` back with a backup and an edit log. It reads and writes the same files as the 3D Slicer
_SEEG Contact Editor_, so the two can be used on the same subject.

![The sEEG contacts extension: coloured electrode shafts in the 2×2 panes, labelled contacts on the head in 3D, and the extension's panel on the right](/seeg-extension-p077.webp)

Each electrode is drawn in its own colour. Contact numbers and names never change unless you press
**Renumber tip-first**, because a clinical table's numbering maps to the recording system.

## Get it

In Tetravox choose **File ▸ Extensions…**, press **Download & enable** on the _sEEG contacts_ card, and
accept its permissions. Opening a CT or an electrodes table then brings it up.

## The workflow

1. **Open a subject.** Open the registered CT or its `_electrodes.tsv`; the panel finds the other beside
   it, along with the subject's T1. A 3D Slicer `.fcsv` works too.
2. **Select and move.** Click a contact to select it; drag it in a 2D pane to move it. **Add** (`a`) places
   new contacts on the chosen electrode; `n` / `p` step along the shaft.
3. **Correct the shaft.** **Snap** (`s`, `⇧S` for the whole electrode) moves contacts onto the shaft's
   axis, at the metal along it. **Extend** places the contacts an electrode is missing, up to its model's
   count. **Flip tip** (`t`) sets which end is contact 1. **Ghost** (`g`) and **Wire** (`d`) change how contacts are drawn. Undo is
   `z`, redo `⇧Z`.
4. **Save.** **Save** writes the table back, keeping the previous one as a timestamped `.bak` and writing an
   `_editlog.json` of what changed. ⌘S saves the _scene_, not the table.
   **QC export** writes a reslice along each electrode and a 3D view of the implant, as PDF and PNG.

## Links

- [sEEG contacts in the guide](/guide/seeg-contacts): every control, the files it reads and writes
- [Source repository](https://github.com/idossha/tetravox-seeg) and its
  [latest release](https://github.com/idossha/tetravox-seeg/releases/latest)
