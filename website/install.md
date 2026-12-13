---
title: Install
---

# Install

Download the file for your machine from the
[**Releases page**](https://github.com/idossha/tetravox/releases/latest).

| Platform               | File                                       | Notes                                                 |
| ---------------------- | ------------------------------------------ | ----------------------------------------------------- |
| macOS, Apple silicon   | `Tetravox-<version>-mac-arm64.dmg`         | Signed and notarised.                                 |
| macOS, Intel           | `Tetravox-<version>-mac-x64.dmg`           | Signed and notarised.                                 |
| Linux, x86-64          | `Tetravox-<version>-linux-x86_64.AppImage` | Any distribution; no install.                         |
| Linux, Debian / Ubuntu | `Tetravox-<version>-linux-amd64.deb`       | Adds a menu entry and file associations.              |
| Linux, anything else   | `Tetravox-<version>-linux-x64.tar.gz`      | Unpack and run `Tetravox` from the folder.            |
| Windows, x86-64        | `Tetravox-<version>-win-x64.exe`           | Installer. Unsigned, so SmartScreen warns; see below. |

## macOS

Open the `.dmg` and drag **Tetravox** into **Applications**.

## Linux

```sh
# AppImage
chmod +x Tetravox-*.AppImage
./Tetravox-*.AppImage

# Debian / Ubuntu
sudo apt install ./Tetravox-*-linux-amd64.deb
```

If the app will not start and mentions `chrome-sandbox`, run it with `--no-sandbox`. If the status bar
reports a **software renderer**, your GPU is blocklisted: Tetravox works, but slowly.

## Windows

Run the installer. SmartScreen warns that the publisher is unknown: choose **More info → Run anyway**.

## Updating

Tetravox checks for a new release at launch and tells you; **File ▸ Check for Updates…** installs it when
you say so. On macOS, Windows and the AppImage it updates in place; a `.deb` or `.tar.gz` is updated the
way it was installed. The launch check can be turned off in **Settings ▸ Startup**. Settings and scenes
carry over between versions. What changed is in the
[changelog](https://github.com/idossha/tetravox/blob/main/CHANGELOG.md).

## Requirements

- A GPU with **WebGL2**: any machine from the last decade.
- Memory in proportion to your data: a full head mesh takes several times its file size. See
  [Troubleshooting](/guide/troubleshooting).
- Nothing else. Python is only needed to [drive the app from a script](/automation); building from
  source is a [developer topic](/developers/building).
