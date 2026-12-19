# Changelog

Notable changes to Tetravox. The format is [Keep a Changelog](https://keepachangelog.com/en/1.1.0/)
and the versions are [semantic](https://semver.org/spec/v2.0.0.html).

`scripts/release.sh <version>` dates the section for a version and opens a fresh `[Unreleased]` one;
`docs/RELEASING.md` is the procedure around it.

## [Unreleased]

Nothing yet.

## [0.10.0] - 2026-12-19

### Added

- **Electrodes stand on the skin.** The **Shape** control in a points layer's editor is now a row of three
  pictures: **Ball**, **Disc** and **EEG electrode**. Click one or use the arrow keys. In 3D an EEG electrode
  stands upright on the skin, foot down, instead of being cut in half by it: 1 cm across and 6 mm tall, the size
  of a real one. A disc lies on the nearest surface. The slices show the same electrode where the 3D view stands it, cut by the slice: a dark foot on the
  skin and the cap on top, with its ring, name and click there too. This needs a head mesh open, which may be
  hidden. An EEG net (a `.geo` or `.pos` view whose points have names) now opens as EEG electrodes, and so does
  the ernie EEG sample. Switching shape gives the new shape its own size unless you set the radius yourself. A
  scene or a job can also name a **Stimulation electrode** (12.6 mm across, the size of the real one) or a
  **Dot**. Scenes saved before open with the shape they had, and a job file draws balls unless it names a shape
  ([docs/AUTOMATION.md](docs/AUTOMATION.md)). A scene using a new shape opens in an older Tetravox with balls.
- **MRtrix3 tensors.** **Display ▸ Tensor · MRtrix** in a six-component volume's editor draws a `dwi2tensor` file as it
  is written, with no `mrconvert` first. If most tensors cannot be drawn in the order you chose, Tetravox says
  so and names the order each tool writes.
- **A Diffusion MRI page in the guide**: opening a series, tensors from FSL, MRtrix3 and SimNIBS, what each
  refusal means, and how Tetravox compares with FSL and MRtrix3 on 26 OpenNeuro files.

### Changed

- **Tetravox is now licensed under the GNU General Public License, version 3.** It stays free to use, study, change
  and share; a changed version you distribute must be shared under the same licence, with its source. Versions up to
  0.9.1 keep the MIT License they were released under. The licence text now comes with the app.

### Fixed

- **A diffusion-weighted volume's histogram is its own.** Stepping through a 4D series, the histogram, the
  percentile presets and the threshold editor kept showing the first volume (usually the b0), so **1–99%** on a
  weighted volume set the b0's range and drew it dim. They now follow the volume on screen. The window itself
  still stays put when you step, so volumes compare.

- **A file Tetravox cannot open correctly is refused, with what to do about it.** These files used to open as a
  layer that showed nothing: a header with a zero size, and a NIfTI whose voxel-to-world matrix is empty or
  holds NaN. The second kind now opens through its other matrix, as MRtrix3 opens it; the first is refused.
  A NIfTI that says its data starts at byte 0 now opens as FSL reads it, not with the header drawn as voxels.
- **A diffusion series over 2 GiB opens.** It used to read for a minute and then fail with "Array buffer
  allocation failed". Tetravox now reads such a file one volume at a time, up to 16 GiB, and the slider, the
  probe and the histogram work as they do for any series. One volume larger than 2 GiB, a file over 16 GiB,
  or a `.mgz` over 2 GiB is refused from its header straight away, with how many volumes fit and the `fslroi`
  or `mrconvert` command that extracts them.
- **Clearer reasons when a file will not open.** An Analyze or NIfTI `.hdr`/`.img` pair is refused with the
  command that converts it, not "unrecognised mesh format". A gzip file cut short says it is incomplete. A
  NIfTI stored as complex or 64-bit integers names the conversion. The message now starts with the reason,
  without the internal `loadVolume: parse:` in front of it.
- **Concatenated gzip files open.** A `.nii.gz` made of several gzip members (`cat a.gz b.gz`, `bgzip`) or
  padded with zeros used to fail with "Junk found after end of compressed data"; it now opens whole.
- **`,` and `.` step the 4D scan you are looking at.** They did nothing you could see while a T1 or a tensor layer
  was active, and nothing at all after you used a slider, a checkbox or a menu until you clicked elsewhere. They
  now step the topmost visible 4D scan when the active layer has no volumes to step.
- **Error messages are readable over a picture.** Their background was see-through, so a pane's own text and
  colour bar showed through the message. It is now solid.
- **Balls on the scalp are whole again.** A **Ball** on a surface used to show as a half-moon, sunk into the
  skin along a straight line; it now shows the half that is outside the head.
- **An electrode behind a see-through surface is behind it.** A disc or electrode on the far side of a
  translucent head or brain used to keep its full colour, as if it stood in front; the surface now covers it
  by its opacity. Balls and dots are drawn as before, readable through a see-through surface.

## [0.9.1] - 2026-12-15

### Changed

- **Meshes open faster.** Tetravox no longer builds the index that finds the element under the cursor while a mesh
  loads. It builds it the first time you hover over or click on the mesh, which saves about 160 ms on every
  ernie-sized mesh you open. That first hover takes about as long once before its readout appears; every
  hover after it is as fast as before, and the readout itself is unchanged.

## [0.9.0] - 2026-12-13

### Added

- **Unlink a pane to keep it where it is.** Every slice pane — sagittal, coronal, axial and both Compare panes —
  now has a small chain-link button in its top-left corner (in Compare, beside the orientation picker). Click it,
  or press **k** for the active pane, and that pane keeps its own position: clicking, scrolling, the arrow keys and
  a typed coordinate in it move only that pane, while moving the crosshair anywhere else leaves it alone — handy
  for holding one slice of a CT while you hunt through the MRI beside it. An unlinked pane's button turns amber
  and says **Unlinked**, and the coordinate box shows that pane's own position while it is active. Click again or
  press **k** to link it back to the shared crosshair; **Shift+K** links every pane. Measurements and annotations
  drawn in an unlinked pane land where you clicked in it. Panes start linked, so nothing changes until you use
  it; the 3D view always shows the shared crosshair. The setting is saved with the scene (an older Tetravox opens
  every pane linked), and jobs can set it with `linked` and `viewCursor`.

- **Compare two things side by side.** The toolbar's new **Compare** layout shows two slice panes, each with its
  own orientation (pick sagittal, coronal or axial in the pane's corner) and its own layers — for example a
  sagittal CT on the left and a coronal MRI on the right. A strip above the panes shows one picture of every
  open layer, all the same size, each framed on what the layer shows — a scan's anatomy, an electrode net's
  points — and drawn alone and fully opaque, so a hidden or see-through layer still has a clear picture. Drag one onto a pane to show that layer alone there: the pane zooms to fit it and keeps its
  orientation. Hold **Shift** while dropping to add it on top (CT plus electrodes) without moving the view; an
  added scan gets its own opacity slider in that pane's header. While you drag, the pane says **Replace** or,
  with Shift, **Add**. From the keyboard, focus a picture and press **1** or **2** for the left or right pane,
  **Shift+1** / **Shift+2** to add. Each pane is numbered, the active one is outlined, and pictures of layers a
  pane shows carry that pane's number. Dropping a layer you had hidden shows it again, and a layer you open later
  stays out of a pane until you put it there; a scan's 3D surface is shown only where the scan is. Zoom and pan
  stay per pane and the crosshair is shared. The other layouts, the **x** key and the slice panes you already had
  are unchanged. A scene saved in Compare reopens in Compare; an older Tetravox opens it as 2×2.
  Jobs can drive it with `layout: "compare"` and a pane's `mode` and `show`.
- **Ready-made looks in Compare: one CT as Bone on the left and Soft tissue on the right.** Hover a scan's
  picture in the Compare strip, or click its **Looks ▾**, to see the same scan already set up — **CT windows**
  (**Brain**, **Soft tissue**, **Bone** and **Bone MIP**, where electrode shafts read as lines) and **Auto
  windows** (**Contrast** and **Hot spots**), the row that suits the scan first, so a CT cropped to the head still
  gets the CT ones. Drag one onto a pane (or focus it and press **1** / **2**) and that pane shows the scan that
  way, while the other pane and the layer itself stay as they were. Each pane also has a **Look** menu in its
  corner, and in Compare the number keys pick from the active pane's menu (**0** is the scan's own look). The
  pane's header says which look it shows; its **×**, or dropping the scan's own picture, goes back. A right-drag in that pane fine-tunes the look; the layer panel
  keeps editing the scan's own window and says when a pane shows another. Saved with the scene (an older Tetravox
  shows every pane in the scan's own look); jobs can ask for a look with `show: [{ "layer": …, "look": "bone" }]`.
- **See a volume as a volume in the 3D view.** A scan's **3D** part now has **Volume render**. Its **MIP** mode
  shows, at each point, the brightest voxel behind it — a maximum-intensity projection, as used for vessels, bone
  and contrast; **Translucent** builds the volume up like fog through a **Density** of its own. Pick a **Look** —
  **Bone**, **Skin** or **Metal** for a CT, or **Auto** for anything else — and the render gets its own window and
  see-through ramp in one click, so the slices can stay on a brain window while the 3D view shows the skull, and an
  electrode surface can sit inside it on the same layer. Without a look the render uses the slices' window, as
  before, and **Look ▸ Slice window** goes back to it after a look. The exact numbers are under the 3D part's **Advanced**. **Clear background** keeps the dark padding out of it. Meshes,
  electrodes and 3D surfaces inside the volume hide what is behind them; a see-through mesh in front of the volume
  is still drawn under it. **Click the render to move the crosshair there**, as on a surface: in MIP to the
  brightest point under the pointer, in Translucent to where the picture becomes solid (where half of what you see
  has built up). A surface in front of the render wins the click. Label volumes are not offered it.
  The setting is saved with the scene and a `--job` file's `set` patch can write it (`raycast` with its `mode`,
  `scale` and `opacity`).
- **Click the 3D view to bring the slices there.** A single click on a surface, a volume's 3D surface or a slice
  plane in the 3D pane now puts the crosshair on that point, and the sagittal, coronal and axial panes re-cut
  through it. A slice pane where the point would be out of view pans to put it in the middle, at the zoom you had; a pane that already shows it does not move. Clicking inside a slice pane
  still moves only the crosshair, never the image. Before, only a double-click did this, and clicking a volume's 3D surface did nothing at all. A drag
  still orbits, a click on empty space changes nothing, and measure mode and extension tools take the click
  first, as before. The crosshair shows in the 3D pane as two lines across the pane, like the slice panes' crosshair,
  and moves with them; **c** or the toolbar's crosshair button hides and shows them all.
- **CT window presets.** Every scan's **Presets** menu offers Brain, Subdural, Stroke, Soft tissue and Bone windows
  beside the percentile presets — listed first on a CT with air, and still there on a cropped or masked CT that has
  none. Nothing is applied on its own when a file opens. Every volume shows its window as `W <width> L <level>`.
- **Draw on the slices: arrows with labels, a pen and a lasso.** The toolbar's **Annotate ▾** menu has three new
  tools — **Arrow + label** (`w`), **Pen** (`b`) and **Lasso** (`l`). Drag in a slice pane to draw; an arrow then
  asks for a label (Enter keeps it, Esc drops the arrow), and a lasso shows the area it encloses in mm². Marks show
  on the slice they were drawn on and always in the 3D view, appear in screenshots, are listed under **Marks** in the
  right panel with a delete button each, and are saved with the scene. **Annotate ▸ Clear all…** deletes every mark
  and measurement after asking. Press **e** to turn drawing on or off with the tool you used last — the
  **Annotate** button fills in and shows the tool while it is on — and **h** to hide or show every mark and
  measurement (hidden ones also stay out of screenshots, and the button shows a crossed-out eye). With no tool on,
  click a mark or measurement, or its row in the right panel, to select it, and **Delete** removes it;
  **Shift+Delete** removes the newest one, mark or measurement. Scenes without marks open and save exactly as before; an older Tetravox opens a
  scene with marks but does not show them.
- **Thick-slab MIP, MinIP and mean in the slice panes.** A volume's **2D** part has a **Thickness** row: pick MIP to follow
  vessels or electrode shafts through several millimetres, MinIP for dark veins and airways, or Mean to quiet
  noise, and set the thickness in mm, centred on the slice. The thickness runs from one voxel up to 63 voxels; the
  field shows that ceiling. The 3D view's slice planes show the same slab. The info panel still reads the voxel
  under the crosshair, and while a slab is on it says so beside the value. Off is the plain slice, exactly as
  before; label volumes and tensor views have no slab. A slab is saved with the scene and can be set from a
  `--job` file's `set` patch (`"slab": { "mode": "max", "thicknessMm": 10 }`).

- **Jobs and the Python client reach the new viewing tools.** A `--job` file's `set` can now hide every mark
  and measurement with `"annotations": { "marks": false }`, as the **h** key does. The Python client's
  `set(show=[...])` takes `("ct.nii.gz", "bone")` to show a volume in one of the Compare looks in that pane,
  checks the look and the pane's `mode` before the app launches, and every capture method takes
  `orientation_cube=`. `docs/AUTOMATION.md` shows the slab, volume render and surface as `set` patches. Jobs
  written before are unchanged.

### Changed

- **A scan's panel is one panel with a 2D part and a 3D part.** **2D** is everything about the slice panes — the
  colormap, the histogram, one **Presets** menu, the `W … L …` readout and **Thickness**, picked with one press
  (Off, MIP, MinIP, Mean). **3D** has three switches — **Slice planes**, **Surface** and **Volume render** — each
  with a one-line hint and its few settings right under it while it is on; the render's **Mode** is a one-press
  MIP / Translucent choice. The surface and the render both say that clicking them sets the crosshair. The settings
  you rarely touch sit behind one **Advanced** per part: Clear background, Sampling and Threshold for 2D, the
  render's exact Range and Ramp for 3D. When the Surface is on under a MIP render, which draws over it, the Surface
  says so and **Show both** switches the render to Translucent so the surface shows inside it. No two settings
  share a name: the surface has **Opacity**, the render has **Density**. Label volumes keep Labels (now Fill /
  Outline / Both in one press), Outline and the region list, and 4D volumes keep their frame stepper. Nothing about
  the pictures or saved scenes changes.

- **The viewing panes are black by default.** The area around an image used to be dark graphite; it is now black,
  as on a radiology workstation, in both the light and the dark theme, and the bundled sample scenes open that
  way too. A scene you saved earlier keeps the background it was saved with.

- **Measure is now in the toolbar's Annotate menu.** The `Measure` button became **Annotate ▾**; pick
  **Distance / angle** to measure, exactly as before. While measuring, the button reads **Measure ▾**. The `m` key
  and `Esc` work as they did, and the toolbar is no taller.

### Fixed

- Reopening a scene and saving it again keeps its files in the same order. They used to be listed in
  whichever order they finished loading.
- **Dragging the 3D surface's Iso slider keeps the surface on screen.** The 3D view used to go empty for the whole
  drag and only showed the surface about a second after you let go. It now shows the last finished surface while
  the next one builds, and each surface builds about 20 % faster. Memory from the levels you dragged through is
  released, where before it stayed until the file was closed. Colour and opacity changes still apply at once, and
  saved scenes open as before.
- **A CT's 3D surface no longer crashes the file at some Iso levels.** Levels in a CT's noise (around −1000 HU and
  0 HU) used to stop the file's loader with "The loader crashed", leave "building 0%" on screen for good, and make
  the rest of that file stop updating. Such a level is now built at a coarser resolution, or declined in a line
  under the controls (next entry); the last surface stays and the file keeps working. Surfaces on a large CT also build several times
  faster and with a third of the memory: the skin of a 512 × 512 × 282 CT takes about a second instead of ten or
  more. Surfaces look the same as before.
- **Turning on a scan's Surface shows the head, and never just an error.** On a T1 MRI or a CT, **3D ▸ Surface**
  now starts at the outer boundary of what was scanned — skin against air — instead of a level inside the brain,
  so the first thing you see is the head you can click on. Where a level would need more triangles than can be
  built (a fine 0.5 mm scan, or a level inside image noise), the surface is built at a coarser resolution instead
  of failing, and a quiet line under the controls says **Simplified 2×** (or 3×, …). If a level still cannot be
  built, that line says so in place of the old pop-up message, and **Use suggested level** puts the level back on
  the scan's boundary in one click. A level you set yourself, or one saved in a scene, is kept. Standalone
  isosurface layers behave as before.

## [0.8.2] - 2026-11-07

### Fixed

- **In-app updates work on Windows.** Every earlier Windows build refused updates with "not signed by the application
  owner". **Copies already installed cannot get past this on their own, so download
  `Tetravox-0.8.2-win-x64.exe` from the Releases page and install it once, over the old copy.** Your settings and
  extensions stay. Updates should work from the app after that. macOS and Linux are unchanged.
- The Software Update dialog says "Update failed" when an update fails, rather than always "Could not check".

## [0.8.1] - 2026-11-06

### Added

- **FreeSurfer atlases show names by default.** An aseg or aparc with no lookup file now has real region names and
  FreeSurfer's colours everywhere: the Regions list, the crosshair read-out, search, and extensions. Tetravox assumes
  this only when the ids pass a safety test, so masks, tissue maps and atlases numbered 1 to N keep their numbers, and
  the Regions section always says where its names came from, with **Use numbers** and **Load names…** beside it. A
  file you load always wins, and existing lookup files work as before.

- **Attach MRtrix data to a tractogram.** Open a `.tsf`, or use Attach file… for `tcksift2` weights,
  `tck2connectome -out_assignments` or any `.txt` or `.csv` with one row per streamline. Values follow the
  streamlines on display, and a file from a different tractogram is refused.
- **End-to-end colour** gives a whole streamline one colour, by its overall direction.
- Extensions can now read streamlines and select them, which is what the Tract tools extension is built on.
- **Extensions can analyse every streamline in a file, not just the ones on screen.** The display budget stays as it
  was and still decides what is drawn, but a connectome or a filter count can now cover a file of any size without
  loading it. Attached weights and `.tsf` values come along; TRX per-point fields are refused by name for now.
- **Extensions can open an ROI file or attach a weights file for you**, from their own panel, through the same checks as
  File ▸ Open and Attach file….
- **Extensions can export a folder of files.** You choose one folder once, and the extension writes its tables and
  tractograms into it, of any size. Nothing appears under its final name until it is complete, and the extension can
  only create the file types its permissions list. Existing files are replaced only if it asks.
- **Extensions can have tabs in the right panel.**

### Changed

- **The right panel shows one thing at a time.** Inspect holds the coordinates, measurements, read-out and the file
  header, which now stays closed until you open it. An open extension gets the panel's full height, at 400 px, with its
  own tabs and an **Inspect** button in the toolbar beside the switcher; your saved panel width is untouched when no
  extension is open. Extensions that worked before keep working.
- **An optional one-layer-at-a-time layer panel.** Settings ▸ Appearance ▸ **Show one layer at a time**: opening a layer
  closes the others. Off by default; the layer panel otherwise works as before.

### Fixed

- **Load full could fail with "handle is not live in this worker".** Moving the crosshair or changing a tract layer while a
  tractogram reloaded asked for the copy just freed. The layer now waits for the new copy, and so does anything an
  extension asks for.
- **A FreeSurfer lookup file no longer hides its regions.** Its fourth column is 0 for opaque, and it was read as
  fully transparent.

## [0.8.0] - 2026-11-05

### Added

- **Tractograms.** Open TRX, MRtrix TCK and TrackVis TRK files from anywhere. They overlay your volumes and
  meshes in world millimetres, coloured by direction, a solid colour, any per-vertex or per-streamline field,
  or a group, with a window, threshold, streamline filter and group list. Files of millions of streamlines open
  as a labelled, uniform subset: "displaying N of M", with Load full.
- **Sample onto tracts** makes a new per-vertex field from any open volume, 3-frame vector volume or tet mesh,
  including `|v·t|` and `|v×t|` against the streamline's direction. Saved scenes re-sample when reopened.
- Sampling a vector volume asks which frame it is stored in, world for MRtrix or FSL for `dtifit`, and a label
  volume reads whole labels rather than blends.
- Clicking a streamline reads its index in the file and every field and group at that point.

## [0.7.1] - 2026-11-03

### Added

- **Clear background** for volumes, as in Freeview: voxels at or below a value draw nothing, so the view
  background shows through instead of a black box around the head. It is on by default for a volume with a
  padded background (such as a SimNIBS `T1.nii.gz`), and the checkbox and cut-off value are in the volume's
  editor.
- The left and right sidebars can be resized by dragging their inner edge (arrow keys step it, a
  double-click resets it). The width is remembered across launches, like the collapse state.

## [0.7.0] - 2026-10-31

### Added

- **Each field of a mesh keeps its own colours and range.** A mesh with several fields — a TI-Toolbox
  `<montage>_TI.msh` with `TI_max`, `hf_peak` and `hf_sar` — now shows them as buttons in the layer
  editor's **Field & appearance ▸ Field** (a dropdown past six), and `,` / `.` step through them. Switching
  remembers the colormap, range and threshold of the field you leave and restores them when you come
  back; a field shown for the first time opens at its own min…max, as every field did before. Field
  name and units appear in the field picker, the colour bar title and the probe readout. A `.msh`
  carries no units, so Tetravox shows none unless the scene says so: a mesh layer in a
  `.tetravox.json` scene or a job may carry an optional `fields` block, e.g.
  `"fields": {"TI_max": {"units": "V/m"}, "hf_sar": {"units": "(V/m)^2"}}`, with an optional `label`
  (`"TI_{max}"` shows _max_ as a subscript; a name without a label is shown as is), `colormap`,
  `scale` and `threshold` per field. Scenes without it open exactly as before, and the
  block is saved and reopened with the scene.

## [0.6.3] - 2026-09-23

### Changed

- **Releases can be cut end to end by an agent the maintainer asks.** The release procedure now lets
  an agent push the release commit and tag once the maintainer has asked for that version; every
  other guard — clean `main`, the pre-cut checks, version bumps by `scripts/release.sh`, the
  changelog section, green CI and the `verify` job — is unchanged. Nothing in the app changes.

## [0.6.2] - 2026-09-23

### Added

- **Managed mode is a public, versioned API.** Any application can ship its own private Tetravox
  copy, launch it with `TETRAVOX_MANAGED_BY` (its name) and `TETRAVOX_MANAGED_UPDATE_REQUEST` (an
  absolute path it watches), and own that copy's updates. Such a copy now shows its own Software
  Update window when a newer release exists: **Update to X** closes Tetravox and hands the install to
  the application through a small request/receipt file protocol (v1), and that application
  downloads, verifies and reopens it; **Skip This Version** and **Later** work as usual. The
  specification — environment variables, when the mode applies, JSON Schemas, a reference host,
  security and platform notes, and the promise that v1 only changes additively — is
  [docs/MANAGED-MODE.md](docs/MANAGED-MODE.md). Standalone installs update exactly as before, and an
  application that sets only `TETRAVOX_MANAGED_BY` keeps today's behaviour: updates stay off and
  **File ▸ Check for Updates…** names it.

## [0.6.1] - 2026-09-20

### Fixed

- **Save works on scenes opened by another application.** After a native scene API open,
  **File ▸ Save** (⌘S / Ctrl+S) updates that scene instead of reporting "not on the write list".
  Dataset files and unrelated scenes receive no write permission; the request protocol is unchanged.

## [0.6.0] - 2026-09-20

### Added

- **Diffusion tensors can be viewed as direction-coloured ellipsoids.** In a six-component
  floating-point volume, choose **Layer properties ▸ Display ▸ Tensor · FSL / SimNIBS** or
  **Tensor · NIfTI symmetric matrix**, then adjust glyph spacing and minimum FA. Coordinate
  conventions are selectable; ordinary scalar frames and saved scenes retain their existing display.

- **External applications can load and save scenes.** The native scene API opens a scene or exports
  the current edited view to a caller-selected path, with a completion reply and optional overwrite.
  Existing scene files and native **File ▸ Save / Save As…** behavior are unchanged.
- **Surface outlines follow scalar fields continuously.** Slice outlines use the surface's
  colormap and threshold, including soft edges. Solid and annotation outlines are unchanged.
- **Gmsh sidecars can select the initial field.** The first explicitly visible view seeds its
  unambiguous field, range and supported colormap for meshes and triangle-only surfaces.
  Caller-specified scene settings take precedence; opacity functions are not converted into thresholds.
  Sidecars without visibility metadata retain their previous defaults.

### Fixed

- **Scene requests restore a missing viewer window.** A running app without a window waits for its
  new renderer before delivering the request.

- **A mesh field threshold with no upper bound no longer hides the whole layer.** `hide` with
  `hi` left open (`null` in a scene file) is "hide everything below `lo`"; it used to measure its
  soft edge against the float sentinel standing in for infinity and dropped every value.

## [0.5.2] - 2026-09-15

### Fixed

- **The toolbar keeps one row for longer in a narrow window.** The side columns now give way
  before the centre controls wrap, and the right-hand controls are never pushed out of view. At
  full width nothing moves.

### Changed

- **The Extensions button is always in the toolbar.** With nothing installed its menu holds
  **Manage extensions…**, so installing one no longer starts from **File ▸ Extensions…** alone.

## [0.5.1] - 2026-09-15

### Fixed

- **Toolbar controls no longer overlap at narrow window widths.** When the toolbar's centre cluster
  wrapped onto a second row, the right-hand controls (Extensions, `?`, `⚙`) floated to the middle of
  the taller row instead of staying pinned to the first — they now stay aligned to the top, so nothing
  overlaps.

- **The Extensions button stays one line tall.** Its label could wrap onto two lines under a shrinking
  toolbar, doubling its height compared to every other button. It now keeps to one line at any width.

- **A launch that finds a new version now opens Software Update itself.** Checking for updates on
  launch previously only posted a toast; the update dialog now opens automatically, with the same
  Update/Skip/Later choices the manual check has always had. It defers to a toast instead if another
  dialog is already open, so it never interrupts what you're doing.

### Added

- **Check for Updates… is in the Tetravox menu.** Previously only the native macOS app menu could
  open Software Update; the in-app "Tetravox" menu now has the same entry.

## [0.5.0] - 2026-09-15

### Fixed

- **Point layers keep their filenames.** Loading `.geo` or `.pos` files no longer replaces the layer
  name with an internal view title such as “view 1”.

- **Replace numeric bounds freely.** Contrast and threshold inputs allow clearing all characters;
  valid replacements commit on Enter or when leaving the input.

- **Surface colors follow scene order during concurrent loading.** A faster download no longer
  takes another surface’s default color. Explicit colors are retained.

### Changed

- **Windows portable ZIP.** Builds include an x64 ZIP for managed installations alongside the
  regular NSIS installer, avoiding replacement of a separately installed copy.

- **Native application integration.** The browser embed and its host protocol are removed. Open
  `.tetravox.json` files with the native application; batch rendering through `--job` is retained.
- **Managed installations keep their pinned version.** Launches with `TETRAVOX_MANAGED_BY` set leave
  updates to that installation manager and explain this in Updates.

- **Annotations color 2D surface outlines.** Axial, coronal and sagittal outlines follow the attached
  annotation's region colors and visibility, as well as layer opacity.
- Removed the Reverse cut button from clip-plane controls.

- **NIfTI thresholds are ready to edit.** Contrast and threshold rows sit beneath the histogram, with
  thresholds initially spanning min–max. Removed the enable checkbox and Use display range button;
  switching Values/Percentiles preserves the selected cutoffs.
- **Reverse mesh cuts directly.** Reverse cut keeps the opposite side without moving the plane.
  Filled caps inherit mesh colors automatically, replacing the cap and color-source controls.

- **Simpler mesh controls.** Field colors share the volume contrast, histogram and optional threshold
  editor. Controls follow the selected color source; vector components, tissue overrides and attached
  data remain available. Mesh edges use one switch, cross-sections use Fill/Outline, and single-tissue
  meshes omit search and bulk controls. Removed redundant advanced appearance controls.

- **Grab all four histogram bounds directly.** Contrast and threshold low/high handles have distinct,
  staggered grab markers that remain accessible at the plot edges. Removed threshold helper paragraphs.

- **Less clutter in 3D surface controls.** Use the iso slider; the redundant exact input is removed.
  Build progress disappears when the surface is ready. Surfaces use smooth, two-sided shading
  without extra toggles.

- **Choose threshold values or percentiles.** Switch units without changing visibility; intermediate
  percentiles are estimated. **3D slices** and **3D surface** now sit side by side with clearer tooltips.

- **Simpler volume contrast and thresholding.** In **Layers ▸ Volume properties**, display bounds,
  histogram and 1–99%, 50–99.9%, 95–99.9% presets share one panel. Enable thresholding to make values
  outside a separate range transparent. Label volumes focus on tissue controls. Advanced volume scale
  and threshold selectors are removed; editing contrast now uses a linear scale.

### Added

- **An embedded Tetravox tells a surface from a mesh.** The browser build speaks **protocol 3**, and
  a `ViewSpec` now has a third geometry layer kind: `"surface"`. A **mesh** is a tetrahedral FEM
  volume — a SimNIBS `.msh` with an interior, tissue tags, per-element fields and a clip plane that
  can be capped. A **surface** is a triangular sheet — FreeSurfer `lh.pial` / `rh.white` /
  `lh.central`, GIfTI, STL/PLY/OBJ — with none of that, and one colour source at a time: a solid
  colour, a per-vertex `overlay` (curvature, thickness, a `.func.gii`), or an `annotation` (a
  `.annot` or `.label.gii` atlas). It is the same distinction the desktop app gained in 0.4.0, said
  in the host protocol.

  A `.annot`, a morph file or a data-only GIfTI is attached by listing it in the dataset's
  `sidecars.fields` — resolved against the surface's own directory, so SimNIBS's
  `../segmentation/lh.ernie_DK40.annot` is written exactly like that. The geometry format is read
  from the file's bytes and never from its name, which is why the extensionless FreeSurfer surfaces
  work; there is deliberately no `format` field to get wrong.

  **A host written for protocol 2 needs no change**, and every volume/mesh/points scene it can write
  means what it always did. What it must not do is send a `surface` layer to a build whose
  `ready.version` is below 3: an older viewer silently drops a layer kind it does not know and still
  reports a successful load. From protocol 3 that failure is gone in the other direction too — an
  unknown layer kind is refused with an error naming the layer and the four kinds that exist, rather
  than opening a scene with a hole in it. `docs/EMBED.md` §4.0 and §5(c) are the contract.

- **An embedded panel can show only the visualization.** Add `presentation=viewport` beside `embed=1`
  to give the entire frame to the view grid while your application supplies the controls. Orientation
  annotations, 3D gestures and host messages remain available. The full viewer stays the default when
  the option is omitted; `docs/EMBED.md` §2 documents the URL and the inactive shell shortcuts.

- **The browser embed ships with a checksum and a manifest beside it.** Every release now carries
  `tetravox-embed-<version>.tgz.sha256` (in `sha256sum` format, so `sha256sum -c` works on it) and
  `tetravox-embed-<version>.manifest.json` — a copy of the manifest inside the tarball. An
  application that installs the viewer automatically can read which protocol a release implements
  before downloading it, and verify what it downloaded before unpacking it. The release workflow
  refuses to publish unless all three are attached and the digest matches the tarball.

- **Tetravox embeds in a web application.** A new release asset, `tetravox-embed-<version>.tgz`,
  contains a browser build of the viewer that a host serves from any route and mounts in an
  `<iframe>`, then drives over `postMessage` — load a scene, move the cursor, patch a layer, probe a
  point, take a screenshot, read the scene back. It is the same shell and the same WebGL2 engine the
  desktop window runs, not a cut-down second viewer, so every message ends in something a user could
  have done with the mouse. `docs/EMBED.md` is the contract: the URL, the message table, the headers
  and CSP a host must send, three complete `ViewSpec` examples, and a working example page. The
  protocol is versioned (`{ tvx: 1, … }`) and additive-only from here.
- **Datasets can be loaded from URLs.** A scene may point at `https://…` files, and the dataset
  worker streams them the way it has always streamed local ones. This was previously listed as a
  non-goal; it is now a supported, tested path, exercised on every CI run against real NIfTI and
  `.msh` data over HTTP. Remote _browsing_ is still out of scope — a host names files, and there is
  no catalogue or directory listing.

- **An embedded Tetravox can show electrodes, answer clicks, and remember where the camera was.**
  The browser build includes **protocol 2's point controls**, retained in protocol 3; all are optional. A host
  can put a **points layer** straight into the scene — the coordinates inline, its own ids, and each
  point marked `selected`, `disabled` or neither, so an application says _what an electrode is_
  rather than working out what selected should look like. It can arm the same point tool the sEEG
  contact editor uses, so a user places and drags points with the mouse and the host hears about it;
  it can ask to be told **what a click landed on** — the point, the region, the tissue tag and the
  world position, in one message; and it can read the 3-D camera and put it back. `docs/EMBED.md` §6
  is the contract.

  **A host written against protocol 1 needs no change at all.** The message envelope is still
  `tvx: 1`; only the feature level a host reads out of `ready.version` (and the tarball's
  `manifest.json`) identifies the supported protocol. The new events are off until asked for, so an older host receives
  exactly the messages it received before — which is a test, not a promise.

- **An embedded host can be told which point the pointer is on.** `setHoverEvents` turns on a
  `pointHover` message naming the point under the mouse, and naming nothing when it leaves one — so
  an application can light up the electrode you are about to click. It reports the same point a
  click would select, and it fires when the answer changes rather than on every mouse move.

### Fixed

- **Solid ROI meshes no longer close the viewer while a scene loads.** Saved scenes from hosts
  that represented an absent mesh field as `null` now open correctly, including when the mesh
  finishes before its anatomical volumes, and the host receives its completion reply.

- **Interrupted embed loads answer their callers.** Replacing a pending scene or resetting the
  viewer returns a cancellation error for the original request instead of leaving the host waiting.
- **Unnamed embed layers appear once.** Omitting a layer name keeps the engine's default name
  without adding a duplicate layer during scene restoration.

- **Scenes appear as their datasets finish loading.** A small surface or volume no longer waits
  behind another file before it can be viewed, and progress identifies files while they are being
  parsed. Failed files are reported while successful layers remain available. Layer ordering and
  saved camera settings are preserved.
- **Adding to an embedded selection keeps datasets already loaded.** Only missing URLs are read;
  removing a selection releases its resources. Use **Reload** to refresh a file changed at the same
  URL. Reset and interrupted loads cannot restore an obsolete scene afterward; the existing embed
  protocol remains compatible.

- **Dot-shaped points are dot-shaped in the 3D view too.** `shape: 'dot'` asks for a marker of a
  fixed size on screen, and it worked only in the slice views: a 3D view drew a millimetre sphere
  whatever the setting said, so an electrode net looked right when scrolling through slices and
  wrong the moment you rotated the head — and asking for a bigger or smaller dot changed nothing at
  all there. A 3D dot is now the size you asked for at any camera distance, flat rather than shaded
  so its colour reads as one value, still hidden behind the scalp when it is behind the scalp, and
  clickable across the whole marker.

- **An idle electrode can be given its own colour.** A points layer's `stateColors.idle` was
  accepted, documented and ignored — a host that asked for "grey when this electrode is in no
  channel" silently got the layer's colour instead and had to paint every idle point by hand. It is
  now applied, and a layer that does not set it behaves exactly as before.

- **An embedded viewer now answers when you tell it to change its points.** `setPointTool`,
  `setPointSelection` and `setPoints` did the work and said nothing back, so a host application that
  waited for confirmation — the ordinary "select this electrode, then redraw" shape — waited for
  ever. Each now replies once the change is in the scene. Sending them without asking for a reply
  works exactly as before.

- **`setLayout` could kill an embedded viewer.** Four of the pane arrangements `docs/EMBED.md` has
  documented since the first release — `3d`, `axial`, `coronal`, `sagittal` — were not arrangements
  the renderer had, and asking for one left the layout with no panes and stopped the viewer on the
  next frame, silently, with no way back but reloading the page. They now do what the documentation
  always said, and a name the viewer does not know is answered with an error instead of a blank
  window.

## [0.4.0] - 2026-09-07

### Added

- **Surfaces are their own layer kind** — a `.gii`, FreeSurfer, STL/PLY/OBJ shell opens as a `surface`
  layer with a simpler editor of its own: one colour source (solid, overlay, annotation) with **Attach
  file…**, the atlas's regions when one is shown, appearance, the 2D outline, and clip planes. No tissue
  table, isolation, glyphs or caps on a surface. The layer row says `surface` and leads with the
  hemisphere. Tet meshes are unchanged. Scenes saved before this that held a surface as a mesh layer
  still open, as a mesh layer.
- **Surface annotations and overlays** — open a FreeSurfer `.annot` (SimNIBS's
  `segmentation/lh.<subject>_DK40.annot`, `a2009s`, `HCP_MMP1`), a morph file (`curv`, `sulc`, `thickness`) or
  a data-only `.func`/`.shape`/`.label.gii` onto a surface that is already open: through Open / drag-and-drop,
  which picks the matching hemisphere, or the layer panel's **Attach file…**, which names the surface. An
  annotation colours the surface by its atlas and fills the Region panel; a scalar becomes a field with its own
  colour bar. Attached files are saved with the scene and re-attached on load.

## [0.3.11] - 2026-09-04

### Changed

- **Direct anatomical views** — Sagittal, Coronal and Axial buttons display a single slice. The 3D+1
  option is removed; older scenes using it open in 1+3 with their view settings preserved.

### Fixed

- **Layer controls stay inside the sidebar** — opacity sliders and mesh numeric fields shrink to
  fit, keeping adjacent buttons visible without horizontal scrolling.

- **Screenshot options fit the window** — size, background and annotations sit beside the preview,
  with figure controls grouped below it. All export options remain available without scrolling at
  the minimum supported window size.

## [0.3.10] - 2026-09-04

### Fixed

- **Changing surface opacity no longer exposes buried triangle seams.** Mesh and volume-derived
  surfaces retain smooth shading while you adjust transparency in the 3D viewer. Explicit boundary
  lines remain controlled by the surface-edge setting; fully opaque rendering is unchanged.

## [0.3.9] - 2026-09-04

### Added

- **An extension can read and restore the 3-D camera, and can hear what you clicked on.** Two
  additions to the extension API. `scene.camera()` / `scene.setCamera()` mean an extension that moves
  the 3-D view — a QC export taking the four anatomical shots, say — can put it back exactly where
  you had it, instead of leaving you on whichever preset it used last. And an extension can now
  subscribe to the probe itself, so a panel showing "what is under the crosshair" updates when the
  answer for a surface or a mesh actually arrives, rather than showing the previous point's reading.
  Both are additive: every existing extension keeps working unchanged, and none needs a new release.

## [0.3.8] - 2026-09-04

### Fixed

- **File ▸ Extensions… now always shows at least what your copy of Tetravox shipped with.** When the
  online catalogue was behind the application, it replaced the built-in one — so a machine with a
  network connection could be offered an _older_ extension than one with none, or not be offered an
  extension at all. The two lists are now merged: the online catalogue can only add newer versions
  and new extensions, never take one away. New extension releases still appear without updating
  Tetravox.

## [0.3.7] - 2026-09-04

### Added

- **The sEEG contact editor 0.2.2 is in the catalogue.** Its QC figures now look exactly like seegprep's, with
  each electrode's colour and the 3-D distance between contacts on the reslice and a glass-brain implant view.

### Fixed

- **macOS release builds failed on the macos-26 runner image.** electron-builder's temporary signing keychain
  rejected its own passphrase on Darwin 25.6; the release leg is pinned to macos-15.

## [0.3.6] - 2026-09-04

### Added

- **The sEEG contact editor 0.2.1 is in the catalogue.** Its QC figures are now PDFs, export failures say why,
  and the pop-out window opens sized for its contents. It needs this version of Tetravox or newer.
- **Extensions can write PDF figures.** An extension's figure channel accepted `.png` only, so a QC report
  that is naturally several pages — one electrode per page, say — had nowhere to go but a single tall
  raster. `.pdf` is now accepted alongside `.png`, under the same 32 MiB cap and the same rule about
  _where_ an extension may write: only paths its own Save sheet admitted. Nothing changes for an extension
  that writes PNGs.

## [0.3.5] - 2026-09-03

### Added

- **Extensions can export QC figures and BIDS derivatives.** An extension can now sample a volume along
  arbitrary paths (an oblique reslice, an intensity profile down a shaft), point the 3-D view at any anatomical
  preset (superior, left, anterior, …), take a PNG of a pane or of the whole view grid, write `.png` and `.svg`
  files, and declare where its output belongs with a `{derivatives}` target
  — so a report lands in `derivatives/<pipeline>/sub-<id>/…` beside the data it describes, with the folders
  created for it, rather than in whatever directory the Save sheet happened to open in. Nothing changes for an
  extension that does not use them, and the extensions you already have keep behaving exactly as they did.

- **The sEEG contact editor 0.2.0 is in the catalogue.** File ▸ Extensions… now offers tetravox-seeg 0.2.0: snapping
  that keeps every contact on the electrode's shaft, an electrode-model section with per-gap residuals, and QC figure
  exports (spacing histogram, per-electrode reslice, 3-D implant) written to `derivatives/tetravox/`. It needs this
  version of Tetravox or newer.

### Fixed

- **An extension could write a file with an extension you never agreed to.** Writing text went to a path a Save
  sheet had admitted, but nothing checked the _suffix_, so an extension holding a companion-file permission
  could put an executable next to the table you actually named. Text writes are now limited to
  `.tsv .csv .json .txt .fcsv .svg .html`, and pictures to `.png`.
- **The developer stand-in renderer pointed the camera the wrong way.** Windows launched with `?engine=mock`
  used a stale table for the six camera presets, so "superior" showed the view from the front. It now uses the
  same rotations the real renderer does. No shipped window was affected.

## [0.3.4] - 2026-09-02

### Changed

- **The 2-D panes zoom five times deeper.** R2's floor was 0.05 mm/px — about 25 mm across a 512 px
  pane, too coarse to work at the scale of a single object. It is now 0.01 mm/px, roughly 5 mm across
  the same pane, which is past the scale of one sEEG contact without letting a single CT voxel fill
  the view. The 20 mm/px ceiling is unchanged, and so is the **fit**: `r` still frames a volume at
  0.05 mm/px rather than filling the pane with a small one, because how a volume is framed by default
  is a separate question from how far it can then be zoomed into.

### Added

- **The sEEG extension offers 0.1.4 and 0.1.5.** 0.1.5 draws a guide while a contact is dragged — the
  electrode's fitted shaft axis as one unbroken line, with the 3-D centre-to-centre distance to each
  immediate neighbour beside it, so a contact can be aimed back onto the line it left. Its contact
  list now shows true 3-D neighbour spacing in place of the old plane-relative offset. 0.1.4 fits the
  pop-out window to the panel.

## [0.3.3] - 2026-08-31

### Added

- **Extension updates no longer wait for a Tetravox release.** The catalogue is refreshed from the
  curated index at launch and whenever **File ▸ Extensions…** opens, so a new version of an extension
  appears as **Update to X** on its own. Offline is unchanged: a failed refresh leaves the previous
  catalogue standing, and the copy the app ships is still the floor. A fetched index is validated
  strictly — every hash checked, and every download URL required to be HTTPS on a GitHub host.
- **Extensions pop out into their own windows, and several can be live at once.** The docked slot
  still holds one extension — it is one section of a 320 px column — but an extension whose manifest
  allows it can be moved into a window of its own, and the ones that are out stay live alongside it.
  Moving is never destructive: popping out, re-docking and closing the window all keep the instance,
  its history, its layers and its block, and docking a second extension pops the first out rather
  than closing it. Main's window-open handler is now a whitelist, and every popup is denied outright
  outside `'normal'` window mode, so a `--job` run can never raise a window on an unattended machine.
- **The sEEG extension offers 0.1.3**, whose panel pops out into its own window and reflows to two
  columns when it has the room.

## [0.3.2] - 2026-08-31

### Added

- **The extension slot folds.** A ▾ arrow beside the slot's ✕ hides the panel body and gives the
  column back to the Info panel, while the extension stays active — its layers, its table and its
  history are all still there, and the arrow puts the panel back.

### Changed

- **Nothing ships bundled any more — every extension is a download.** The sEEG contact editor is no
  longer packed inside the application and pre-consented at first launch; like every extension it is
  fetched once from **File ▸ Extensions…**, and nothing runs until the permission sheet is answered.
  The bundled tier is gone whole: `modules.lock`, the build-time fetch, the pre-consent seeding, the
  un-removable "Bundled" card. Consents you have already granted are unaffected; a job that names
  sEEG now needs it downloaded and enabled first.
- **One word: extension.** The product no longer says "module" anywhere a user or a document reads —
  the switcher, the keyboard sheet, the dialogs, every error message, the guide and the website all
  say _extension_. Machine surfaces keep their historical names (the job-file action
  `"type": "module"`, the manifest keys, `tetravox://module`, `~/.tetravox/modules/`,
  `@tetravox/module-sdk`, Python's `Job.module()`): they are wire and disk formats frozen against
  published extensions, saved scenes and existing job scripts.
- The catalogue offers **`tetravox.seeg` 0.1.2**, which marks the selected contact in its list and in
  its shaft sketch. It is a download like every other extension — the pin that used to bundle it went
  with the tier.

### Fixed

- The updater hardening reviewed after v0.3.1 was cut actually ships now (it had been committed but
  not pushed before the release): the notify-mode feed timeout covers the whole response, a launch
  check can no longer stomp an in-flight download, "skip this version" cannot dead-end the dialog,
  unsaved extension edits are asked about _before_ the installer runs on Windows/AppImage, and an
  oversized skip value can no longer reset `settings.json`.

## [0.3.1] - 2026-08-31

### Added

- **In-app updates** (ARCHITECTURE §12.4). A few seconds after launch the app asks the GitHub
  Releases feed whether a newer version exists — one small request, never a download — and says so
  with a notification and a status-bar pill. **File ▸ Check for Updates…** shows the release notes;
  updating is always the user's click: download with progress, then restart into the new version
  (or keep working — a downloaded update installs on the next quit). macOS, Windows and the Linux
  AppImage update in place; a `.deb`/`.tar.gz` install is offered the Releases page instead. The
  launch check has a Settings ▸ Startup toggle, any version can be skipped, and dev builds and
  `--job` runs never check. Releases now carry `latest-mac.yml` / `latest-linux.yml` / `latest.yml`
  feed files beside the installers, and the release workflow's verify gate requires the mac and
  linux ones.

## [0.3.0] - 2026-08-31

A first-party **extension surface** and its flagship, plus downloadable extensions.

### Added — extensions

- **Modules (ARCHITECTURE §13).** A first-party extension surface: data-only manifests, a frozen
  `ModuleHost` API behind an ESLint import wall (a module never touches `Engine`, the store or the
  preload bridge), a docked module panel with a toolbar switcher, module keys resolved after the core
  keymap, a promise-based confirm dialog, per-module scene-state carried through save/load, and a
  `docs-guard` CI job. A `tetravox.hello` fixture module ships behind `?modules=hello`.
- **Downloadable extensions.** A **File ▸ Extensions…** catalogue (Download → per-module consent
  sheet → Enable, with Update and Remove), a `tetravox://module` host that serves an installed module
  from an in-memory, sha256-verified map, an install store under `~/.tetravox/modules/`, a registry
  index (`idossha/tetravox-extensions`), a versioned `@tetravox/module-sdk` (types + an inlined
  runtime shim), and `modules.lock` so pinned modules ship inside the packaged app pre-consented. The
  toolbar dropdown stays the enabled-module load/unload switcher.
- **sEEG contact editor** (`tetravox.seeg`, a bundled extension in
  [idossha/tetravox-seeg](https://github.com/idossha/tetravox-seeg)). Localise and hand-correct
  stereo-EEG depth-electrode contacts on a registered CT and write a corrected BIDS `electrodes.tsv`
  back: a tolerant reader, one contacts layer (named dots, per-electrode colours, coloured shaft
  lines, off-plane ghosting), place / select / drag / snap-to-metal / re-fit / renumber / flip-tip,
  a wire toggle and a size control, undo/redo, and a save that writes the table plus a timestamped
  `.bak` and a seegprep-compatible `_electrodes_editlog.json`. Every panel action is also a job-file
  operation, with Python wrappers.

### Added — engine

- **A points editing substrate.** Per-point identity, grouping and ordinal on a points layer;
  off-plane ghosting (a contact stays visible as you scroll, and a ghosted point is clickable —
  clicking it selects it and jumps the slice); per-point / per-electrode label and line colours; a
  screen-pixel dot size; a `LayerBase.module` owner tag.
- **An engine-owned 2D point tool** — place, select and drag contacts, with one commit per drag, an
  `Esc` grammar, and mutual exclusivity with measure mode.
- **A voxel-neighbourhood read** (`sampleVoxelBox` / `peakCentroid`) for intensity-weighted
  snap-to-metal, matching 3D Slicer's window.

### Added — app

- **The first unsaved-changes guard.** New / Open / Open-Recent / drop / close-dataset and window
  close now prompt before discarding a module's unsaved edits; the module IPC admits a Save sheet's
  declared sibling files and writes a `.bak` atomically.
- **Module job actions** in the automation surface, validated from the manifests before a window
  exists, with an AUTOMATION reference generated from them.

### Fixed

- A volume's 3D isosurfaces follow the layer's opacity slider and each region's per-region opacity;
  a translucent isosurface blends instead of switching; an isosurface adds no empty probe row.
- `⌘S` on a scene opened from disk now saves it in place.

### Security

- The extension consent sheet states every capability a module's manifest grants (reads, writes and
  their declared siblings, keys, job operations, scene storage); a module cannot widen its writes past
  what its consent showed, cannot forge its own consent record, and loses its file-write and serving
  capability the moment it is disabled or removed.

## [0.2.0] - 2026-08-28

The first release with artefacts. 0.1.0 was the scaffold; this is the version you can download.

### Added — packaging and release

- **Cross-platform artefacts.** macOS `.dmg` and `.zip` for **arm64 and x64**, Linux `.AppImage`,
  `.deb` and `.tar.gz` for x64, and a Windows `.exe` NSIS installer for x64. One naming scheme
  everywhere: `Tetravox-<version>-<os>-<arch>.<ext>`.
- **File associations on all three platforms** for `.nii`, `.nii.gz`, `.msh`, `.gii`, `.geo`, `.pos`
  and `.tetravox.json`. `.geo` registers as `rank: Default`, not `Owner` — the extension is shared
  with Gmsh's geometry-script language, which Tetravox does not open.
- **`.github/workflows/release.yml`** — a `v*` tag builds the whole matrix on four runners, runs an
  artefact smoke test on each, and uploads to a **draft** GitHub Release with generated notes.
- **An artefact smoke test** (`scripts/smoke-artefact.mjs`), which is what ARCHITECTURE.md §12.1 asks
  of every `package` leg: launch the _packaged_ binary with `--job` on a committed synthetic fixture
  and assert `job-result.json` is `ok` with a real PNG on disk. macOS and Linux run it; Windows runs
  launch-and-exit.
- **`scripts/package-linux.sh`** — Linux artefacts from a macOS host, via Docker, with the AppImage
  smoke-tested under Xvfb in the container.
- **`scripts/release.sh`** — one command that bumps all five `package.json`s and
  `[workspace.package]` in `Cargo.toml`, dates the CHANGELOG, commits and tags. It never pushes.
- **`docs/RELEASING.md`** — cutting a release, the notarisation switch, what CI does, and how to
  smoke-test locally.
- `ci.yml`'s `package` legs are real builds now instead of `exit 1` placeholders (ROADMAP Phase 3).

### Capabilities in this release

Carried over from `docs/ROADMAP.md`; 0.2.0 is the first version in which they are downloadable.

- **Formats** — NIfTI-1/2 (`.nii`, `.nii.gz`, 4D, every dtype but complex and 64-bit ints), Gmsh
  `.msh` v2.2 and v4.1 with `$NodeData`/`$ElementData` and `.msh.opt` sidecars, Gmsh parsed views
  (`.geo`/`.pos`), GIfTI, FreeSurfer surfaces / `curv` / `annot`, STL, PLY, OBJ, and LUT sidecars in
  FreeSurfer, SimNIBS, ITK-SNAP and generic formats.
- **Volumes** — N-layer slice compositing, the full `Scale` model (linear and heat, negative branch,
  `truncate`, `inverse`), soft-edged thresholds, 15 colormaps plus user-defined ones, label
  fill/outline/both with per-region show/hide/opacity/recolour, 4D frame stepping, `showIn3D` slice
  planes, and per-region isosurfaces.
- **Meshes** — tagged tissue surfaces, boundary extraction for tri-less tet meshes, node and element
  field colouring with component selection, six clip planes with exact per-element caps and a drag
  gizmo, element isolation by tag / field range / sphere / box / label volume, masked-barycentric
  element edges, vector glyphs with four scaling modes, two-phase transparency, and mesh
  cross-sections in the 2D panes.
- **Views** — linked 3D + sagittal/axial/coronal panes in four layouts, oblique planes, per-pane zoom
  about the pointer, Freeview-style mouse handling, ID picking, orientation letters, corner info,
  RAD/NEU badge, scale bar, orientation cube, colour bars, and light and dark themes.
- **Coordinates** — world RAS, per-volume voxel and FreeSurfer tkr-RAS, MNI through a SimNIBS `toMNI/`
  folder (affine and nonlinear reported separately), surface vertex index, and an fsaverage vertex
  and coordinate when a `sphere.reg` and an fsaverage subject are both present.
- **Tools** — a distance/angle measurement tool saved in the scene, a region panel for label volumes,
  mesh tags and annots, a histogram widget with draggable window and threshold handles, and a
  screenshot dialog that writes DPI into the PNG.
- **Scenes** — `*.tetravox.json` carrying every layer setting, region edit, measurement, camera,
  layout and the theme, with ⌘S / Save As / Open Recent, drop-to-open, relative paths with a
  fingerprint-keyed relocate dialog, and an optional reopen-on-launch.
- **Automation** — `Tetravox --job job.json --out DIR` runs the app offscreen and executes
  `set` / `screenshot` / `sweep` / `orbit` / `tween` actions into PNGs, GIFs and MP4s, with a
  stdlib-only Python client. See `docs/AUTOMATION.md`.
- **Verification** — 235 Rust tests, 1,128 vitest tests, 66 Playwright specs and 40 goldens, with
  analytic pixel assertions on synthetic fixtures and a pure-Python reference renderer for pane-scale
  slice diffs.

### Known limitations

- **Every artefact is unsigned.** macOS Gatekeeper refuses the first launch until
  `xattr -dr com.apple.quarantine`; Windows SmartScreen warns. Signing and notarisation are a
  documented switch (`docs/RELEASING.md` §4), and auto-update is out of scope while unsigned.
- **Linux and Windows are x64 only.** Linux arm64 is a one-line matrix addition once a runner is
  worth the minutes; Windows arm64 is not planned.
- **The AppImage needs `--no-sandbox`** unless `chrome-sandbox` is made root-owned setuid.
- **On Linux, the compound extensions `.nii.gz` and `*.tetravox.json` get no MIME association.**
  electron-builder skips dotted extensions on that platform; the simple ones (`.nii`, `.msh`, `.gii`,
  `.geo`, `.pos`) register normally, and a compound one still opens from the command line and from
  _Open With_. macOS and Windows associate all seven. `docs/RELEASING.md` §1 has the fix.

## [0.1.0]

The scaffold: the engine, the parsers, the shell, the test suites and CI. Not released as artefacts.
