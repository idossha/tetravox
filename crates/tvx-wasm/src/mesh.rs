//! `load_mesh` and every mesh-side §6.4 export, plus the §6.5.1 `MeshMeta` they build.

use std::collections::BTreeMap;

use tvx_core::{Error, Field, FieldStats, LabelTable, Plane, ProgressSink, Result};
use tvx_geom::IsolateCriteria;
use tvx_mesh_io::{ElmField, Format, Mesh, MshOptions};
use tvx_nifti::VolumeData;
use wasm_bindgen::prelude::*;

use crate::{geo, geom, handles, jsv, lut, stats, surface};

// ---------------------------------------------------------------------------------------------
// load_mesh
// ---------------------------------------------------------------------------------------------

fn dispatch(bytes: Vec<u8>, chosen: Format, p: &mut dyn ProgressSink) -> Result<Mesh> {
    match chosen {
        Format::Msh => tvx_mesh_io::read_msh(bytes, p),
        Format::Gifti => tvx_mesh_io::read_gifti(bytes, p),
        Format::FsSurface => tvx_mesh_io::read_fs_surface(bytes),
        Format::Stl => tvx_mesh_io::read_stl(bytes),
        Format::Ply => tvx_mesh_io::read_ply(bytes),
        Format::Obj => tvx_mesh_io::read_obj(bytes),
        Format::Vtk => tvx_mesh_io::read_vtk(bytes, p),
        Format::VtkXml => tvx_mesh_io::read_vtk_xml(bytes, p),
        Format::Off => tvx_mesh_io::read_off(bytes),
        Format::Medit => tvx_mesh_io::read_medit(bytes),
        // Unreachable: `load` peels the parsed-view format off first, because a `GeoView` is not
        // a `Mesh` and the conversion needs the whole view, not just its triangles.
        Format::Geo => Err(Error::Unsupported(
            "a parsed post-processing view is not a mesh; see `crate::geo`".into(),
        )),
    }
}

/// Which format `load` will use, without consuming the bytes — `dispatch`'s first half, lifted so
/// the parsed-view branch can be taken **before** the mesh readers see the file.
fn chosen_format(bytes: &[u8], format: &str) -> Result<Format> {
    match format {
        "auto" => tvx_mesh_io::sniff(bytes, None),
        "msh" => Ok(Format::Msh),
        "gii" => Ok(Format::Gifti),
        "fs" => Ok(Format::FsSurface),
        "stl" => Ok(Format::Stl),
        "ply" => Ok(Format::Ply),
        "obj" => Ok(Format::Obj),
        "geo" => Ok(Format::Geo),
        "vtk" => Ok(Format::Vtk),
        "vtu" | "vtp" => Ok(Format::VtkXml),
        "off" => Ok(Format::Off),
        "medit" => Ok(Format::Medit),
        other => Err(Error::Unsupported(format!(
            "load_mesh format {other:?}; expected auto|msh|gii|fs|stl|ply|obj|geo|vtk|vtu|vtp|off|medit"
        ))),
    }
}

/// A deterministic glasbey-like fallback palette (§6.2's last rung). Indexed by the **volume** tag
/// — `1xxx` folds to `1xxx − 1000` first — so a surface and the volume it bounds get the same
/// colour even when neither is named anywhere.
const PALETTE: [[u8; 4]; 20] = [
    [0xE6, 0x19, 0x4B, 255],
    [0x3C, 0xB4, 0x4B, 255],
    [0x43, 0x63, 0xD8, 255],
    [0xF5, 0x82, 0x31, 255],
    [0x91, 0x1E, 0xB4, 255],
    [0x46, 0xF0, 0xF0, 255],
    [0xF0, 0x32, 0xE6, 255],
    [0xBC, 0xF6, 0x0C, 255],
    [0xFA, 0xBE, 0xBE, 255],
    [0x00, 0x80, 0x80, 255],
    [0xE6, 0xBE, 0xFF, 255],
    [0x9A, 0x63, 0x24, 255],
    [0xFF, 0xFA, 0xC8, 255],
    [0x80, 0x00, 0x00, 255],
    [0xAA, 0xFF, 0xC3, 255],
    [0x80, 0x80, 0x00, 255],
    [0xFF, 0xD8, 0xB1, 255],
    [0x00, 0x00, 0x75, 255],
    [0x80, 0x80, 0x80, 255],
    [0xFF, 0xE1, 0x19, 255],
];

/// §6.2: "surface tag `1xxx` inherits the colour of volume tag `1xxx − 1000`".
fn base_tag(t: i32) -> i32 {
    if t > 1000 {
        t - 1000
    } else {
        t
    }
}

fn pick<T>(table: &[(i32, T)], tag: i32) -> Option<&T> {
    let base = base_tag(tag);
    table
        .iter()
        .find(|(k, _)| *k == tag)
        .or_else(|| table.iter().find(|(k, _)| *k == base))
        .map(|(_, v)| v)
}

fn lut_pairs(t: &LabelTable) -> Vec<(i32, (String, [u8; 4]))> {
    t.entries
        .iter()
        .map(|e| (e.id as i32, (e.name.clone(), e.color)))
        .collect()
}

/// Tag names and tag colours, in the same order, one entry per tag the mesh actually uses.
type ResolvedTags = (Vec<(i32, String)>, Vec<(i32, [u8; 4])>);

/// §6.2's tag ladder, resolved once at load: `$PhysicalNames` → sibling `_LUT.txt` → sibling
/// `.msh.opt` → the deterministic palette. Names and colours walk the same ladder, but
/// `$PhysicalNames` carries no colour and the palette carries no name, so the two can land on
/// different rungs for the same tag.
fn resolve_tags(
    mesh: &Mesh,
    table: Option<&LabelTable>,
    opt: Option<&MshOptions>,
    opt_names: &[(i32, String)],
) -> ResolvedTags {
    let lut_entries: Vec<(i32, (String, [u8; 4]))> = table.map(lut_pairs).unwrap_or_default();
    let mut tags: Vec<i32> = mesh
        .tri_tags
        .iter()
        .chain(mesh.tet_tags.iter())
        .copied()
        .collect();
    tags.sort_unstable();
    tags.dedup();

    let mut names = Vec::new();
    let mut colors = Vec::new();
    for t in tags {
        if let Some(n) = pick(&mesh.physical_names, t)
            .cloned()
            .or_else(|| pick(&lut_entries, t).map(|(n, _)| n.clone()))
            .or_else(|| pick(opt_names, t).cloned())
        {
            // Trimmed **here**, at the display layer, not in the parsers. SimNIBS writes
            // `Physical Volume (" Scalp",5)` with a leading space and `testdata/manifest.json`
            // records that verbatim as the parser's ground truth — but `MeshMeta.tags[].name` is
            // what §8's tissue table and the info panel show, and `ernie.msh` has no
            // `$PhysicalNames`, so without this every tissue in the app reads " Scalp", " GM", ….
            names.push((t, n.trim().to_string()));
        }
        let c = pick(&lut_entries, t)
            .map(|(_, c)| *c)
            .or_else(|| opt.and_then(|o| pick(&o.tag_color, t).copied()))
            .unwrap_or_else(|| PALETTE[base_tag(t).rem_euclid(PALETTE.len() as i32) as usize]);
        colors.push((t, c));
    }
    (names, colors)
}

fn unique_view_index(mesh: &Mesh, is_node: bool, name: &str) -> Option<usize> {
    let mut matches = mesh
        .gmsh_field_order
        .iter()
        .enumerate()
        .filter(|(_, (node, field))| *node == is_node && field == name);
    let (index, _) = matches.next()?;
    matches.next().is_none().then_some(index)
}

fn field_meta(name: &str, source: &str, ncomp: usize, n: usize, s: &FieldStats) -> js_sys::Object {
    let o = jsv::obj();
    jsv::set_str(&o, "name", name);
    jsv::set_str(&o, "source", source);
    jsv::set_usize(&o, "ncomp", ncomp);
    jsv::set_usize(&o, "n", n);
    jsv::set(&o, "stats", &jsv::stats(s).into());
    o
}

fn opt_to_js(o: &MshOptions) -> js_sys::Object {
    let color = jsv::obj();
    for (tag, c) in &o.tag_color {
        jsv::set(
            &color,
            &tag.to_string(),
            &jsv::nums(c.iter().map(|x| f64::from(*x))).into(),
        );
    }
    let visible = jsv::obj();
    for (tag, v) in &o.tag_visible {
        jsv::set_bool(&visible, &tag.to_string(), *v);
    }
    let views = js_sys::Array::new();
    for v in &o.views {
        let jv = jsv::obj();
        if let Some(n) = &v.name {
            jsv::set_str(&jv, "name", n);
        }
        if let Some(x) = v.custom_min {
            jsv::set_f64(&jv, "customMin", f64::from(x));
        }
        if let Some(x) = v.custom_max {
            jsv::set_f64(&jv, "customMax", f64::from(x));
        }
        if let Some(x) = v.range_type {
            jsv::set_f64(&jv, "rangeType", f64::from(x));
        }
        if let Some(x) = v.saturate_values {
            jsv::set_bool(&jv, "saturateValues", x);
        }
        if let Some(x) = v.colormap_number {
            jsv::set_f64(&jv, "colormapNumber", f64::from(x));
        }
        if let Some(x) = v.show_scale {
            jsv::set_bool(&jv, "showScale", x);
        }
        if let Some(x) = v.vector_type {
            jsv::set_f64(&jv, "vectorType", f64::from(x));
        }
        if let Some(x) = v.visible {
            jsv::set_bool(&jv, "visible", x);
        }
        if let Some(x) = v.colormap_alpha_power {
            jsv::set_f64(&jv, "colormapAlphaPower", f64::from(x));
        }
        views.push(&jv);
    }
    let out = jsv::obj();
    jsv::set(&out, "tagColor", &color.into());
    jsv::set(&out, "tagVisible", &visible.into());
    jsv::set(&out, "views", &views.into());
    out
}

/// §6.5.1 `MeshMeta`. `name` is the worker's to fill: `load_mesh` is handed bytes, not a path.
///
/// `fingerprint` is §4.6's `tvxfp1` digest, taken by [`load`] over the input bytes **before** the
/// parser consumes and frees them (§5 rule 5), so it is threaded in rather than recomputed.
fn meta(
    handle: u32,
    st: &handles::MeshState,
    orient: &tvx_geom::OrientReport,
    fingerprint: &str,
) -> JsValue {
    let m = &st.mesh;
    let o = jsv::obj();
    jsv::set_u32(&o, "handle", handle);
    jsv::set_str(&o, "name", "");
    jsv::set_str(&o, "fingerprint", fingerprint);
    jsv::set_usize(&o, "nNodes", m.nodes.len());
    jsv::set_usize(&o, "nTris", m.tris.len());
    jsv::set_usize(&o, "nTets", m.tets.len());
    jsv::set_bool(&o, "hasTris", !m.tris.is_empty());
    // §6.2's identity rule holds iff the file numbers its elements 1..N in (tris then tets) order.
    // When it does, a consumer can turn an `ownerElm` / `ownerTet` into a row of `field`'s element
    // values with `gmsh - 1`; when it does not, it must not (§6.5.1).
    jsv::set_bool(&o, "identityElementNumbers", m.gmsh_elm_numbers.is_none());
    // §4.3: what the loader baked into the node coordinates. `tvx-mesh-io` applies GIfTI's
    // CoordinateSystemTransformMatrix but its frozen `Mesh` has nowhere to report *which* matrix
    // (docs/DECISIONS.md), so identity is what this layer can honestly claim.
    jsv::set(
        &o,
        "appliedTransform",
        &jsv::nums([
            1.0, 0.0, 0.0, 0.0, 0.0, 1.0, 0.0, 0.0, 0.0, 0.0, 1.0, 0.0, 0.0, 0.0, 0.0, 1.0,
        ])
        .into(),
    );
    jsv::set(&o, "bounds", &surface::bounds(&m.bounds).into());

    let mut counts: BTreeMap<(i32, bool), usize> = BTreeMap::new();
    for t in &m.tri_tags {
        *counts.entry((*t, true)).or_insert(0) += 1;
    }
    for t in &m.tet_tags {
        *counts.entry((*t, false)).or_insert(0) += 1;
    }
    let tags = js_sys::Array::new();
    for ((tag, is_tri), count) in counts {
        let e = jsv::obj();
        jsv::set_f64(&e, "id", f64::from(tag));
        if let Some(n) = st.tag_names.iter().find(|(k, _)| *k == tag) {
            jsv::set_str(&e, "name", &n.1);
        }
        let c = st
            .tag_colors
            .iter()
            .find(|(k, _)| *k == tag)
            .map(|(_, c)| *c)
            .unwrap_or([128, 128, 128, 255]);
        jsv::set(
            &e,
            "color",
            &jsv::nums(c.iter().map(|x| f64::from(*x))).into(),
        );
        jsv::set_str(&e, "kind", if is_tri { "tri" } else { "tet" });
        jsv::set_usize(&e, "count", count);
        tags.push(&e);
    }
    jsv::set(&o, "tags", &tags.into());

    let fields = js_sys::Array::new();
    for f in &m.node_fields {
        let jf = field_meta(
            &f.name,
            "node",
            f.ncomp,
            f.data.len() / f.ncomp.max(1),
            &f.stats,
        );
        if let Some(u) = &f.units {
            jsv::set_str(&jf, "units", u);
        }
        if let Some(index) = unique_view_index(m, true, &f.name) {
            jsv::set_u32(&jf, "gmshViewIndex", index as u32);
        }
        jsv::set_bool(&jf, "partial", f.partial);
        fields.push(&jf);
    }
    for f in &m.elm_fields {
        let n = (f.tri.len() + f.tet.len()) / f.ncomp.max(1);
        let jf = field_meta(&f.name, "elm", f.ncomp, n, &f.stats);
        if let Some(u) = &f.units {
            jsv::set_str(&jf, "units", u);
        }
        if let Some(index) = unique_view_index(m, false, &f.name) {
            jsv::set_u32(&jf, "gmshViewIndex", index as u32);
        }
        jsv::set_bool(&jf, "partial", f.partial);
        fields.push(&jf);
    }
    jsv::set(&o, "fields", &fields.into());

    let skipped = js_sys::Array::new();
    for (ty, n) in &m.skipped {
        let e = jsv::obj();
        jsv::set_u32(&e, "elemType", *ty);
        jsv::set_f64(&e, "count", *n as f64);
        skipped.push(&e);
    }
    jsv::set(&o, "skipped", &skipped.into());
    jsv::set(&o, "orient", &surface::orient(orient).into());
    if let Some(opt) = &st.opt {
        jsv::set(&o, "opt", &opt_to_js(opt).into());
    }
    if !st.label_tables.is_empty() {
        let t = jsv::obj();
        for (name, table) in &st.label_tables {
            jsv::set(&t, name, &jsv::label_entries(table).into());
        }
        jsv::set(&o, "labelTables", &t.into());
    }
    o.into()
}

/// `load_mesh`'s body (§6.4). Morton reorder and `build_tet_blocks` happen here (see
/// `crate::geom`); the result carries **no bulk arrays** — only `{ meta }`.
pub fn load(
    bytes: Vec<u8>,
    format: &str,
    opt_bytes: Option<Vec<u8>>,
    lut_bytes: Option<Vec<u8>>,
    p: &mut dyn ProgressSink,
) -> Result<JsValue> {
    let opt = match &opt_bytes {
        Some(b) => Some(tvx_mesh_io::read_msh_opt(b)?),
        None => None,
    };
    let opt_names: Vec<(i32, String)> =
        opt.as_ref().map(|o| o.tag_name.clone()).unwrap_or_default();
    let table = match &lut_bytes {
        Some(b) => Some(lut::parse(&String::from_utf8_lossy(b))?),
        None => None,
    };

    // §4.6 / §5 rule 3: over the bytes the loader was handed, before `read_msh` (or its sibling)
    // takes ownership and frees them (§5 rule 5). The sidecars are **not** in it — a `.msh.opt`
    // edit must not make the mesh look like a different file.
    let fingerprint = tvx_core::fingerprint(&bytes);
    let chosen = chosen_format(&bytes, format)?;
    // A parsed post-processing view is not a mesh file: it becomes one (`crate::geo`), and its
    // points / labels / line segments ride out on the additive `geo` half of the result (§6.5.1).
    let views = if chosen == Format::Geo {
        Some(geo::read(bytes.clone())?)
    } else {
        None
    };
    let mut mesh = match &views {
        Some(v) => {
            drop(bytes);
            geo::to_mesh(v)
        }
        None => dispatch(bytes, chosen, p)?,
    };
    // §6.2: a `.label.gii` carries its `<LabelTable>` on the mesh (it used to need a second parse
    // of the same bytes through an additive entry point).
    let gifti_labels = mesh.label_table.take();
    let (names, colors) = resolve_tags(&mesh, table.as_ref(), opt.as_ref(), &opt_names);
    let (blocks, orient) = geom::load_time(&mut mesh);

    let mut st = handles::MeshState::new(mesh);
    st.blocks = blocks;
    st.opt = opt;
    st.tag_names = names;
    st.tag_colors = colors;
    if let Some(t) = gifti_labels {
        if !t.entries.is_empty() {
            // §6.5.1 keys `labelTables` by node-field name. `tvx-mesh-io` names a GIfTI array from
            // its `Name` metadata, falling back to the short intent — `label` for a `.label.gii`.
            let named: Vec<String> = st
                .mesh
                .node_fields
                .iter()
                .filter(|f| f.name.eq_ignore_ascii_case("label"))
                .map(|f| f.name.clone())
                .collect();
            let keys = if named.is_empty() && st.mesh.node_fields.len() == 1 {
                vec![st.mesh.node_fields[0].name.clone()]
            } else {
                named
            };
            for k in keys {
                st.label_tables.push((k, t.clone()));
            }
        }
    }

    let handle = handles::insert(handles::Dataset::Mesh(Box::new(st)));
    let m = handles::with_mesh(handle, |st| Ok(meta(handle, st, &orient, &fingerprint)))?;
    let out = jsv::obj();
    jsv::set(&out, "meta", &m);
    if let Some(v) = &views {
        jsv::set(&out, "geo", &geo::payload(v));
    }
    Ok(out.into())
}

// ---------------------------------------------------------------------------------------------
// attach_field
// ---------------------------------------------------------------------------------------------

/// `attachField`'s body (§6.4, 2026-09-06): per-vertex data read from a **second file** onto the
/// surface this handle already holds — a `.annot`, a FreeSurfer morph file or a data-only GIfTI.
///
/// The vertex count is the only correspondence a `.annot` carries, so it is checked against the
/// mesh before anything is kept: a mismatch is a parse error naming both counts, and the mesh is
/// untouched. A field with the same name (the same file attached twice) is replaced, table and
/// all. Returns `{ fields: MeshFieldMeta[]; labelTables?: Record<name, LabelEntryT[]> }` — the
/// additions only, never the whole meta, so the caller merges rather than rebuilds.
pub fn attach_field(handle: u32, bytes: Vec<u8>, name: &str) -> Result<JsValue> {
    let data = tvx_mesh_io::read_node_data(&bytes, name)?;
    drop(bytes);
    handles::with_mesh_mut(handle, |st| {
        let n_nodes = st.mesh.nodes.len();
        for f in &data.fields {
            let n = f.data.len() / f.ncomp.max(1);
            if n != n_nodes {
                return Err(Error::Parse(format!(
                    "{name} has {n} vertices; the surface has {n_nodes}"
                )));
            }
        }
        let out = jsv::obj();
        let fields = js_sys::Array::new();
        for f in data.fields {
            st.mesh.node_fields.retain(|g| g.name != f.name);
            st.label_tables.retain(|(k, _)| *k != f.name);
            let jf = field_meta(
                &f.name,
                "node",
                f.ncomp,
                f.data.len() / f.ncomp.max(1),
                &f.stats,
            );
            jsv::set_bool(&jf, "partial", f.partial);
            fields.push(&jf);
            st.mesh.node_fields.push(f);
        }
        jsv::set(&out, "fields", &fields.into());
        if let Some((key, table)) = data.label_table {
            let t = jsv::obj();
            jsv::set(&t, &key, &jsv::label_entries(&table).into());
            jsv::set(&out, "labelTables", &t.into());
            st.label_tables.push((key, table));
        }
        Ok(out.into())
    })
}

// ---------------------------------------------------------------------------------------------
// surface / boundary / topology
// ---------------------------------------------------------------------------------------------

pub fn surface_op(
    handle: u32,
    mask_id: Option<u32>,
    variant: &str,
    p: &mut dyn ProgressSink,
) -> Result<JsValue> {
    let v = surface::variant_of(variant)
        .ok_or_else(|| Error::Parse(format!("variant {variant:?}; expected indexed|deindexed")))?;
    handles::with_mesh(handle, |st| {
        let mask = st.mask(mask_id)?;
        // §6.3: a mesh that ships surface elements is drawn from its own tagged triangles, and
        // `tag_surfaces` takes no topology. Only a tri-less tet mesh needs the boundary.
        let s = if !st.mesh.tris.is_empty() && mask.is_none() {
            geom::tag_surfaces(&st.mesh, v, p)?
        } else {
            geom::extract_boundary(&st.mesh, st.topo.as_ref(), mask, v, p)?
        };
        Ok(surface::to_js(&s))
    })
}

pub fn boundary_op(
    handle: u32,
    mask_id: Option<u32>,
    variant: &str,
    p: &mut dyn ProgressSink,
) -> Result<JsValue> {
    let v = surface::variant_of(variant)
        .ok_or_else(|| Error::Parse(format!("variant {variant:?}; expected indexed|deindexed")))?;
    handles::with_mesh(handle, |st| {
        let mask = st.mask(mask_id)?;
        let s = geom::extract_boundary(&st.mesh, st.topo.as_ref(), mask, v, p)?;
        Ok(surface::to_js(&s))
    })
}

pub fn build_topology(handle: u32, p: &mut dyn ProgressSink) -> Result<JsValue> {
    handles::with_mesh_mut(handle, |st| {
        let topo = geom::build_topology(&st.mesh, p)?;
        let faces = topo.faces.len();
        let boundary = topo
            .face_tets
            .iter()
            .filter(|ft| ft[0] < 0 || ft[1] < 0)
            .count();
        st.topo = Some(topo);
        let o = jsv::obj();
        jsv::set_usize(&o, "faces", faces);
        jsv::set_usize(&o, "boundaryFaces", boundary);
        Ok(o.into())
    })
}

// ---------------------------------------------------------------------------------------------
// cut
// ---------------------------------------------------------------------------------------------

pub fn cut(
    handle: u32,
    planes: &[f32],
    mask_id: Option<u32>,
    out: Option<crate::CutOut>,
) -> Result<JsValue> {
    if !planes.len().is_multiple_of(4) {
        return Err(Error::Parse(format!(
            "cut planes carry {} floats; 4 per plane",
            planes.len()
        )));
    }
    let n = planes.len() / 4;
    if n == 0 || n > 6 {
        return Err(Error::Parse(format!("{n} cut planes; §6.4 allows 1..=6")));
    }
    let ps: Vec<Plane> = planes
        .chunks_exact(4)
        .map(|c| Plane {
            normal: [c[0], c[1], c[2]],
            offset: c[3],
        })
        .collect();
    handles::with_mesh(handle, |st| {
        let mask = st.mask(mask_id)?;
        let cuts = if st.mesh.tets.is_empty() {
            Vec::new()
        } else {
            geom::plane_cut(&st.mesh, st.blocks.as_ref(), &ps, mask)?
        };
        Ok(match &out {
            Some(pool) => surface::cuts_to_pool(&cuts, pool),
            None => surface::cuts_to_js(&cuts),
        })
    })
}

// ---------------------------------------------------------------------------------------------
// isolate
// ---------------------------------------------------------------------------------------------

/// Reinterpret the cloned label volume's bytes per `LabelVolumeCriteria.dtype` (§6.3). A
/// `dtype`/`dims`/byte-length mismatch is `Error::Parse`.
fn label_volume_data(
    bytes: &[u8],
    dtype: &str,
    dims: [usize; 3],
    index: usize,
) -> Result<VolumeData> {
    let voxels = dims[0] * dims[1] * dims[2];
    let width = match dtype {
        "u8" | "i8" => 1,
        "u16" | "i16" => 2,
        "u32" | "i32" | "f32" => 4,
        "f64" => 8,
        other => {
            return Err(Error::Parse(format!(
                "label volume dtype {other:?} is not an index type"
            )))
        }
    };
    if voxels == 0 || !bytes.len().is_multiple_of(voxels * width) {
        return Err(Error::Parse(format!(
            "label volume is {} bytes; dims {dims:?} × {width} does not divide it",
            bytes.len()
        )));
    }
    let nvols = bytes.len() / (voxels * width);
    if index >= nvols {
        return Err(Error::Parse(format!(
            "label volume index {index} of {nvols}"
        )));
    }
    Ok(match dtype {
        "u8" => VolumeData::U8(bytes.to_vec()),
        "i8" => VolumeData::I8(bytes.iter().map(|b| *b as i8).collect()),
        "u16" => VolumeData::U16(
            bytes
                .chunks_exact(2)
                .map(|c| u16::from_le_bytes([c[0], c[1]]))
                .collect(),
        ),
        "i16" => VolumeData::I16(
            bytes
                .chunks_exact(2)
                .map(|c| i16::from_le_bytes([c[0], c[1]]))
                .collect(),
        ),
        "u32" => VolumeData::U32(
            bytes
                .chunks_exact(4)
                .map(|c| u32::from_le_bytes([c[0], c[1], c[2], c[3]]))
                .collect(),
        ),
        "i32" => VolumeData::I32(
            bytes
                .chunks_exact(4)
                .map(|c| i32::from_le_bytes([c[0], c[1], c[2], c[3]]))
                .collect(),
        ),
        "f32" => VolumeData::F32(
            bytes
                .chunks_exact(4)
                .map(|c| f32::from_le_bytes([c[0], c[1], c[2], c[3]]))
                .collect(),
        ),
        _ => VolumeData::F64(
            bytes
                .chunks_exact(8)
                .map(|c| f64::from_le_bytes([c[0], c[1], c[2], c[3], c[4], c[5], c[6], c[7]]))
                .collect(),
        ),
    })
}

pub fn isolate(
    handle: u32,
    criteria_json: &str,
    label_volume: Option<Vec<u8>>,
    p: &mut dyn ProgressSink,
) -> Result<JsValue> {
    let crit: IsolateCriteria = serde_json::from_str(criteria_json)
        .map_err(|e| Error::Parse(format!("isolate criteria: {e}")))?;
    let data = match (&crit.label_volume, &label_volume) {
        (Some(c), Some(b)) => Some(label_volume_data(b, &c.dtype, c.dims, c.volume_index)?),
        (Some(_), None) => {
            return Err(Error::Parse(
                "criteria.labelVolume is set but the `labelVolume` argument is missing".into(),
            ))
        }
        (None, _) => None,
    };
    handles::with_mesh_mut(handle, |st| {
        let mask = geom::isolate(&st.mesh, &crit, data.as_ref(), p)?;
        let visible = mask.count_ones();
        let id = st.add_mask(mask);
        let o = jsv::obj();
        jsv::set_u32(&o, "maskId", id);
        jsv::set_usize(&o, "visibleTets", visible);
        jsv::set_u32(&o, "generation", st.generation);
        Ok(o.into())
    })
}

// ---------------------------------------------------------------------------------------------
// fields
// ---------------------------------------------------------------------------------------------

enum Component {
    Mag,
    At(usize),
}

fn component_of(s: &str) -> Result<Component> {
    match s {
        "mag" => Ok(Component::Mag),
        "0" => Ok(Component::At(0)),
        "1" => Ok(Component::At(1)),
        "2" => Ok(Component::At(2)),
        other => Err(Error::Parse(format!(
            "component {other:?}; expected mag|0|1|2"
        ))),
    }
}

/// Select one component out of a row-major `n × ncomp` array. `mag` of a scalar is the scalar
/// itself, signed — taking `|v|` there would silently rectify a signed field.
fn select(data: &[f32], ncomp: usize, c: &Component) -> Result<Vec<f32>> {
    let ncomp = ncomp.max(1);
    match c {
        Component::Mag if ncomp == 1 => Ok(data.to_vec()),
        Component::Mag => Ok(data
            .chunks_exact(ncomp)
            .map(|r| r.iter().map(|x| x * x).sum::<f32>().sqrt())
            .collect()),
        Component::At(i) if *i < ncomp => {
            Ok(data.iter().skip(*i).step_by(ncomp).copied().collect())
        }
        Component::At(i) => Err(Error::Parse(format!(
            "component {i} of a {ncomp}-component field"
        ))),
    }
}

/// `true` when the crate's own `stats` already describes exactly this selection (§6.0: "of the
/// magnitude when `ncomp > 1`"), so nothing has to be recomputed.
fn stats_are_reusable(ncomp: usize, c: &Component) -> bool {
    matches!(c, Component::Mag) || (ncomp <= 1 && matches!(c, Component::At(0)))
}

/// One element field as the wire carries it: `[tris…, tets…]` in **the file's element order**
/// (§6.5.2), so row *i* is the file's *i*-th element and §6.2's identity rule makes its Gmsh number
/// `i + 1` — which is what `SurfacePayload.ownerElm`, `CutPayload.ownerTet` and
/// `meshCentroids.ownerTet` all carry.
///
/// The tet block therefore has to be **un-permuted**: §6.3 reorders tets by Morton code at load and
/// permutes every tet-side `ElmField` with them, so `f.tet[j]` is Morton tet `j`, whose file row is
/// `tet_perm[j]`. Handing that order out would key `E`/`TI_max` to the wrong element for every
/// consumer that only knows a Gmsh number — a picture that looks entirely plausible and is wrong
/// (§11). The tri block is never reordered, so it is already in file order.
fn elm_values(mesh: &Mesh, f: &ElmField) -> Vec<f32> {
    let nc = f.ncomp.max(1);
    let ntets = f.tet.len() / nc;
    let mut v = Vec::with_capacity(f.tri.len() + f.tet.len());
    v.extend_from_slice(&f.tri);
    if mesh.tet_perm.len() != ntets {
        // No permutation was built (no tets, or §6.3 not built in): the order is already the file's.
        v.extend_from_slice(&f.tet);
        return v;
    }
    let base = v.len();
    v.resize(base + f.tet.len(), f32::NAN);
    for j in 0..ntets {
        let row = mesh.tet_perm[j] as usize;
        if row >= ntets {
            continue;
        }
        let dst = base + row * nc;
        v[dst..dst + nc].copy_from_slice(&f.tet[j * nc..(j + 1) * nc]);
    }
    v
}

fn find_node_field<'a>(m: &'a Mesh, name: &str) -> Result<&'a Field> {
    m.node_fields
        .iter()
        .find(|f| f.name == name)
        .ok_or_else(|| Error::Parse(format!("no node field {name:?}")))
}

fn find_elm_field<'a>(m: &'a Mesh, name: &str) -> Result<&'a ElmField> {
    m.elm_fields
        .iter()
        .find(|f| f.name == name)
        .ok_or_else(|| Error::Parse(format!("no element field {name:?}")))
}

pub fn field(handle: u32, source: &str, name: &str, component: &str) -> Result<JsValue> {
    let c = component_of(component)?;
    handles::with_mesh(handle, |st| {
        let (values, base, ncomp, partial) = match source {
            "node" => {
                let f = find_node_field(&st.mesh, name)?;
                (select(&f.data, f.ncomp, &c)?, &f.stats, f.ncomp, f.partial)
            }
            "elm" => {
                let f = find_elm_field(&st.mesh, name)?;
                (
                    select(&elm_values(&st.mesh, f), f.ncomp, &c)?,
                    &f.stats,
                    f.ncomp,
                    f.partial,
                )
            }
            other => {
                return Err(Error::Parse(format!(
                    "field source {other:?}; expected node|elm"
                )))
            }
        };
        let s = if stats_are_reusable(ncomp, &c) {
            base.clone()
        } else {
            stats::of(&values)
        };
        let o = jsv::obj();
        jsv::set_usize(&o, "n", values.len());
        jsv::set(&o, "values", &jsv::f32s(&values).into());
        jsv::set(&o, "stats", &jsv::stats(&s).into());
        jsv::set_bool(&o, "partial", partial);
        Ok(o.into())
    })
}

pub fn convert_field(handle: u32, direction: &str, source_name: &str) -> Result<JsValue> {
    handles::with_mesh(handle, |st| {
        let (name, values, s) = match direction {
            "elmToNode" => {
                let f = find_elm_field(&st.mesh, source_name)?;
                let out = geom::elm_to_node(&st.mesh, f)?;
                (out.name.clone(), out.data.clone(), out.stats.clone())
            }
            "nodeToElm" => {
                let f = find_node_field(&st.mesh, source_name)?;
                let out = geom::node_to_elm(&st.mesh, f)?;
                (
                    out.name.clone(),
                    elm_values(&st.mesh, &out),
                    out.stats.clone(),
                )
            }
            other => {
                return Err(Error::Parse(format!(
                    "direction {other:?}; expected elmToNode|nodeToElm"
                )))
            }
        };
        let o = jsv::obj();
        jsv::set_str(&o, "name", &name);
        jsv::set(&o, "values", &jsv::f32s(&values).into());
        jsv::set(&o, "stats", &jsv::stats(&s).into());
        Ok(o.into())
    })
}

// ---------------------------------------------------------------------------------------------
// locate / contours / marching tets
// ---------------------------------------------------------------------------------------------

fn named_values(pairs: &[(String, Vec<f32>)]) -> js_sys::Object {
    let o = jsv::obj();
    for (name, v) in pairs {
        jsv::set(&o, name, &jsv::nums(v.iter().map(|x| f64::from(*x))).into());
    }
    o
}

pub fn locate(handle: u32, x: f32, y: f32, z: f32) -> Result<JsValue> {
    handles::with_mesh_mut(handle, |st| {
        let hit = geom::locate_point(&st.mesh, &mut st.locator, [x, y, z])?;
        let o = jsv::obj();
        match hit {
            None => jsv::set(&o, "hit", &JsValue::NULL),
            Some(h) => {
                let j = jsv::obj();
                jsv::set_u32(&j, "elementId", h.gmsh_elm);
                jsv::set_f64(&j, "tag", f64::from(h.tag));
                jsv::set(&j, "nodeValues", &named_values(&h.node_values).into());
                jsv::set(&j, "elmValues", &named_values(&h.elm_values).into());
                jsv::set(&o, "hit", &j.into());
            }
        }
        Ok(o.into())
    })
}

/// `mesh_centroids` (§6.4) → `{ positions, ownerTet }`, the volumetric `GlyphSpec` origins.
///
/// `stride` and the optional tag list are validated here; everything else is
/// [`tvx_geom::tet_centroids`]. The result carries **no** triangles — §7.4's "no new geometry from
/// WASM" is what this op exists to keep true.
pub fn centroids(
    handle: u32,
    mask_id: Option<u32>,
    stride: u32,
    tags: Option<Vec<i32>>,
) -> Result<JsValue> {
    handles::with_mesh(handle, |st| {
        let mask = st.mask(mask_id)?;
        let c = geom::tet_centroids(&st.mesh, mask, stride as usize, tags.as_deref())?;
        let o = jsv::obj();
        jsv::set(&o, "positions", &jsv::f32s(&c.positions).into());
        jsv::set(&o, "ownerTet", &jsv::u32s(&c.owner_tet).into());
        Ok(o.into())
    })
}

/// `contours` (§6.5.2). `annotation` names a node label field for categorical per-segment
/// indices; `field` / `component` (2026-09-18) name a node field whose interpolated values come
/// back as `values`, two endpoints per segment, for a colormap-coloured outline. Both absent is the plain
/// single-colour result. `annotation` wins when both are given: an outline is categorical or scalar,
/// not both.
pub fn contours(
    handle: u32,
    plane: &[f32],
    mask_id: Option<u32>,
    annotation: Option<String>,
    field: Option<String>,
    component: Option<String>,
) -> Result<JsValue> {
    if plane.len() != 4 {
        return Err(Error::Parse(format!(
            "contour plane carries {} floats; expected 4",
            plane.len()
        )));
    }
    let pl = Plane {
        normal: [plane[0], plane[1], plane[2]],
        offset: plane[3],
    };
    handles::with_mesh(handle, |st| {
        let mask = st.mask(mask_id)?;
        let o = jsv::obj();
        let segs = if let Some(name) = annotation {
            let field = find_node_field(&st.mesh, &name)?;
            if field.ncomp != 1 {
                return Err(Error::Parse("annotation must be scalar".into()));
            }
            let (segments, labels) =
                geom::labeled_surface_contours(&st.mesh, &pl, mask, &field.data)?;
            jsv::set(&o, "labels", &jsv::u32s(&labels).into());
            segments
        } else if let Some(name) = field {
            let f = find_node_field(&st.mesh, &name)?;
            let c = component_of(component.as_deref().unwrap_or("mag"))?;
            let values = select(&f.data, f.ncomp, &c)?;
            let (segments, values) = geom::valued_surface_contours(&st.mesh, &pl, mask, &values)?;
            jsv::set(&o, "values", &jsv::f32s(&values).into());
            segments
        } else {
            geom::surface_contours(&st.mesh, &pl, mask)?
        };
        jsv::set(&o, "segments", &jsv::f32s(&segs).into());
        Ok(o.into())
    })
}

pub fn marching_tets(
    handle: u32,
    source: &str,
    name: &str,
    component: &str,
    iso: f32,
    mask_id: Option<u32>,
    p: &mut dyn ProgressSink,
) -> Result<JsValue> {
    let c = component_of(component)?;
    handles::with_mesh(handle, |st| {
        let nodal: Vec<f32> = match source {
            "node" => {
                let f = find_node_field(&st.mesh, name)?;
                select(&f.data, f.ncomp, &c)?
            }
            "elm" => {
                // Reduce to a scalar element field first, then interpolate to the nodes: §6.3's
                // `marching_tets` takes one value per node.
                let f = find_elm_field(&st.mesh, name)?;
                let tri = select(&f.tri, f.ncomp, &c)?;
                let tet = select(&f.tet, f.ncomp, &c)?;
                let scalar = ElmField {
                    name: f.name.clone(),
                    ncomp: 1,
                    tri,
                    tet,
                    units: f.units.clone(),
                    partial: f.partial,
                    stats: f.stats.clone(),
                };
                geom::elm_to_node(&st.mesh, &scalar)?.data
            }
            other => {
                return Err(Error::Parse(format!(
                    "field source {other:?}; expected node|elm"
                )))
            }
        };
        let mask = st.mask(mask_id)?;
        let s = geom::marching_tets(&st.mesh, &nodal, iso, mask, p)?;
        Ok(surface::to_js(&s))
    })
}

/// The mesh node nearest a world point (§6.4's `mesh_nearest_vertex`).
///
/// `{ vertex, coord }`, or `{ vertex: null }` for a mesh with no nodes — the same "no hit is not an
/// error" shape [`locate`] uses, because a click in empty space is not a failure.
pub fn nearest_vertex(handle: u32, x: f32, y: f32, z: f32) -> Result<JsValue> {
    handles::with_mesh(handle, |st| {
        let o = jsv::obj();
        match geom::nearest_vertex(&st.mesh.nodes, [x, y, z])? {
            None => jsv::set(&o, "vertex", &JsValue::NULL),
            Some((i, c)) => {
                jsv::set_u32(&o, "vertex", i);
                jsv::set(&o, "coord", &jsv::f32s(&c).into());
            }
        }
        Ok(o.into())
    })
}

/// `{ foot, normal, distance }` for each point (§6.4's `mesh_seat_points`).
pub fn seat_points(
    handle: u32,
    points: &[f32],
    patch: &[f32],
    centre: [f32; 3],
    reach: f32,
    outermost: bool,
) -> Result<JsValue> {
    handles::with_mesh(handle, |st| {
        let (foot, normal, distance) =
            geom::seat_points(&st.mesh, points, patch, centre, reach, outermost)?;
        let o = jsv::obj();
        jsv::set(&o, "foot", &jsv::f32s(&foot).into());
        jsv::set(&o, "normal", &jsv::f32s(&normal).into());
        jsv::set(&o, "distance", &jsv::f32s(&distance).into());
        Ok(o.into())
    })
}

/// Node coordinates by index — `{ positions }`, 3 f32 per requested index (§6.4's `mesh_vertices`).
///
/// `indices = None` means **every** node, in file order, which is how the fsaverage sphere's
/// 163,842 directions reach the subject's worker for [`sphere_map`]: 2.0 MB as one transferable,
/// against a second wasm instance that would have to hold a whole second surface. An index past the
/// end is [`Error::Parse`], never a silently zeroed coordinate — a wrong vertex coordinate in a
/// readout is exactly the class of bug §8's laterality rules exist to prevent.
pub fn vertices(handle: u32, indices: Option<Vec<u32>>) -> Result<JsValue> {
    handles::with_mesh(handle, |st| {
        let nodes = &st.mesh.nodes;
        let mut out: Vec<f32> = Vec::new();
        match indices {
            None => {
                out.reserve(nodes.len() * 3);
                for n in nodes {
                    out.extend_from_slice(n);
                }
            }
            Some(ix) => {
                out.reserve(ix.len() * 3);
                for &i in &ix {
                    let n = nodes.get(i as usize).ok_or_else(|| {
                        Error::Parse(format!(
                            "vertex index {i} is past this mesh's {} nodes",
                            nodes.len()
                        ))
                    })?;
                    out.extend_from_slice(n);
                }
            }
        }
        let o = jsv::obj();
        jsv::set(&o, "positions", &jsv::f32s(&out).into());
        Ok(o.into())
    })
}

/// Subject `sphere.reg` vertex → nearest fsaverage `sphere` vertex (§6.4's `surface_sphere_map`).
///
/// `handle` is the **subject's** registered sphere; `target` is the fsaverage sphere's node
/// coordinates, flat `xyz` triples, fetched with [`vertices`] from the worker that owns that file.
/// Two handles would need both surfaces inside one wasm instance, which §5 rule 1 does not allow —
/// one worker, one dataset. Returns `{ map }`, one `u32` per subject node.
pub fn sphere_map(handle: u32, target: &[f32]) -> Result<JsValue> {
    if !target.len().is_multiple_of(3) {
        return Err(Error::Parse(format!(
            "target sphere has {} floats, which is not a whole number of xyz triples",
            target.len()
        )));
    }
    let target: Vec<[f32; 3]> = target.chunks_exact(3).map(|c| [c[0], c[1], c[2]]).collect();
    handles::with_mesh(handle, |st| {
        let map = geom::sphere_map(&st.mesh.nodes, &target)?;
        let o = jsv::obj();
        jsv::set(&o, "map", &jsv::u32s(&map).into());
        Ok(o.into())
    })
}
