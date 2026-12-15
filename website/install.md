---
title: Install
---

# Install

Tetravox is a free desktop app for macOS, Linux and Windows. Download one file from the
[Releases page](https://github.com/idossha/tetravox/releases/latest), install it, and the app tells you
when a new version is out.

## Which file

| Your machine                         | Download                                   |
| ------------------------------------ | ------------------------------------------ |
| Mac with Apple silicon (M1 or later) | `Tetravox-<version>-mac-arm64.dmg`         |
| Mac with an Intel processor          | `Tetravox-<version>-mac-x64.dmg`           |
| Linux, any distribution              | `Tetravox-<version>-linux-x86_64.AppImage` |
| Linux, Debian or Ubuntu              | `Tetravox-<version>-linux-amd64.deb`       |
| Windows, 64-bit                      | `Tetravox-<version>-win-x64.exe`           |

Not sure which Mac you have? Apple menu ▸ **About This Mac**: it says **Chip: Apple M…** or
**Processor: Intel**.

## macOS

1. Open the `.dmg`.
2. Drag **Tetravox** into **Applications**.
3. Open it from Applications. The app is signed and notarised by Apple, so it opens without a warning.

## Linux

The AppImage runs on any distribution without installing anything:

```sh
chmod +x Tetravox-*.AppImage
./Tetravox-*.AppImage
```

On Debian or Ubuntu the `.deb` adds a menu entry and opens `.nii`, `.msh` and `.gii` files by
double-click (a `.nii.gz` or a scene opens from the app or from **Open With**):

```sh
sudo apt install ./Tetravox-*-linux-amd64.deb
```

For other cases there is also a plain archive, `Tetravox-<version>-linux-x64.tar.gz`: unpack it and
run `tetravox` from the folder.

## Windows

Run the `.exe` installer. The app is not signed, so Windows SmartScreen says the publisher is unknown:
choose **More info**, then **Run anyway**. You choose the install folder, and you get a Start menu
entry and a desktop shortcut.

## If it does not start

- **Linux, a message about `chrome-sandbox`:** your system blocks the app's normal sandbox. Start it
  with `./Tetravox-*.AppImage --no-sandbox`; the flag turns off one layer of protection, so use it only
  when you get this message.
- **Linux, "AppImages require FUSE to run":** install your distribution's `libfuse2` package, or use
  the `.tar.gz` instead.
- **"No WebGL2 context", or a slow app with "software rasteriser" in the status bar:** your graphics
  driver was refused. Update it; see [Troubleshooting](/guide/troubleshooting).

## What you need

- A graphics card or chip with WebGL2, which any computer from the last ten years has.
- Memory in proportion to your data: a mesh takes about twice its file size.
- Nothing else. Tetravox reads FreeSurfer, SimNIBS and MRtrix files directly; Python is needed only
  to [drive the app from a script](/automation).

## Updates

When a new version is out, Tetravox tells you a few seconds after it starts. Nothing is installed
until you say so; **File ▸ Check for Updates…** asks at any time.

- On macOS, Windows and the Linux AppImage, you choose to download it, and it is installed when the
  app restarts.
- A `.deb` or `.tar.gz` install is not replaced for you: the app shows the new version and links to
  the Releases page, and you install it the way you installed the first one.

To stop the check at launch, turn off **Settings ▸ Startup ▸ Check for updates on launch**. Your
settings and saved scenes carry over between versions. What changed in each version is in the
[changelog](https://github.com/idossha/tetravox/blob/main/CHANGELOG.md).

Now take the [first steps](/get-started).
