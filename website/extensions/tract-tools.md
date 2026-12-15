---
title: Tract tools
---

# Tract tools

Choose the connections between atlas regions in a tractogram, see just those streamlines, and export the
connectivity matrix, lengths, statistics and tables as plain files. Pick the regions a connection starts
**From** and goes **To**; every number uses every streamline in the file, not just the ones on screen, and
agrees with MRtrix 3.0.8.

<img src="/tract-tools-network.webp" alt="The Tract tools panel: Left-Thalamus chosen as From, both cerebral cortices as To, and the region-by-region connectivity matrix with the chosen cells outlined" width="396">

## Get it

In Tetravox (0.8.1 or later) choose **File ▸ Extensions…**, press **Download & enable** on the _Tract
tools_ card, and accept its permissions.

## The workflow

1. **Build.** Open a tractogram (`.tck`, `.trk`, `.trx`) and an atlas or mask, choose the atlas and press
   **Build**. Region names come from the atlas's lookup table, a table you load (**Load region names…**), or
   FreeSurfer's names when the ids match them.
2. **Choose.** **From** and **To** are search boxes: type part of a region's name or its id and press Enter.
   Take several; with no **To** you get everything the From regions reach. Clicking a cell or a row of the
   matrix chooses that connection; clicking a region's name sets **From**. _Min streamlines_ drops weak
   connections.
3. **Measure.** _Show_ switches the matrix between streamline count, mean length, total weight and the mean
   of a value. _Weights_ takes any per-streamline field or a `tcksift2` file; _Value_ samples an open image
   along each streamline, or uses a `.tsf`.
4. **Keep and export.** **Save** keeps the choice as a named tract. **Export to folder…** writes the matrices,
   the chosen streamlines (`.tck`, `streamlines.csv`), the tables and a `methods.txt` that records the
   inputs and the matching MRtrix commands.

A saved scene keeps the recipe and recomputes it when reopened.

## Links

- [Tractograms](/guide/tractograms): opening, colouring and filtering streamlines in Tetravox itself
- [Source repository](https://github.com/idossha/tetravox-tract-tools) and its
  [latest release](https://github.com/idossha/tetravox-tract-tools/releases/latest): how it is checked
  against MRtrix, job operations and development
