<p align="center">
  <picture>
    <source media="(prefers-color-scheme: dark)" srcset="docs/media/logo-dark.png">
    <source media="(prefers-color-scheme: light)" srcset="docs/media/logo.png">
    <img src="docs/media/logo.png" alt="Tetravox" width="360">
  </picture>
</p>

<p align="center"><b>A fast desktop viewer for medical volumes, meshes and tractograms — MRI, CT, segmentations, simulation meshes, streamlines.</b></p>

<p align="center">
  <a href="https://github.com/idossha/tetravox/releases/latest"><img src="https://img.shields.io/github/v/release/idossha/tetravox?style=flat" alt="Latest release"></a>
  <a href="https://github.com/idossha/tetravox/actions/workflows/ci.yml"><img src="https://img.shields.io/github/actions/workflow/status/idossha/tetravox/ci.yml?branch=main&label=CI&style=flat" alt="CI status"></a>
  <a href="https://idossha.github.io/tetravox/"><img src="https://img.shields.io/badge/docs-website-blue?style=flat" alt="Documentation"></a>
  <img src="https://img.shields.io/badge/platforms-macOS%20%C2%B7%20Linux%20%C2%B7%20Windows-lightgrey?style=flat" alt="Platforms: macOS, Linux, Windows">
  <a href="LICENSE"><img src="https://img.shields.io/badge/license-GPL--3.0-green?style=flat" alt="License: GPL 3.0"></a>
</p>

---

Tetravox is an advanced high-performance medical viewer that can handle both voxelized volumes and finite-element meshes. It reads MRI and CT, label maps and atlases, cortical surfaces, tetrahedral meshes and tractograms (TRX, TCK, TRK), and renders them with its own Rust-and-WebGL2 engine, so large meshes and 4D volumes render instantly.

It is built for the brain — segmented head models, atlases, cortical surfaces, tractography, and simulated
tES or TMS fields checked against the anatomy they were computed on. CT and MRI of other body regions open
the same way.

For reading a scan it has CT window presets in Hounsfield units, thick-slab MIP / MinIP / mean, a Compare
layout with two independent panes and ready-made looks, panes you can unlink, a clickable volume render and
3D surface, and arrows, pen and lasso annotations saved with the scene.

**[idossha.github.io/tetravox](https://idossha.github.io/tetravox/)**.

Tetravox is free software under the [GNU General Public License, version 3](LICENSE). Sample and demo data keep their
own licences, listed in [NOTICE](NOTICE); the SimNIBS example head is for non-commercial use (CC BY-NC 4.0). Versions up to 0.9.1 were
released under the MIT License. Copyright © 2026 Ido Haber.

Applications can bundle and manage their own TetraVox copy through the public
[managed-mode API](docs/MANAGED-MODE.md).

Contributions are welcome; start with [`CONTRIBUTING.md`](CONTRIBUTING.md).
