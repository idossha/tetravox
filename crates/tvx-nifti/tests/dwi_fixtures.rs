//! `read_volume` against `testdata/dwi/` (ARCHITECTURE.md §3, §6.1, §11): diffusion-shaped series and
//! the header and container edge cases found in the wild, each either opened where and as nibabel
//! reads it or refused with words a user can act on.
//!
//! Every expected number is in `testdata/dwi/manifest.json`, written by `scripts/gen-dwi-fixtures.py`
//! from nibabel reading each file back; the refusal substrings are the contract and are written there
//! by hand.

use std::path::{Path, PathBuf};

use serde_json::Value;
use tvx_core::{Error, NoProgress};
use tvx_nifti::{read_volume, Volume, VolumeData};

fn dir() -> PathBuf {
    Path::new(env!("CARGO_MANIFEST_DIR")).join("../../testdata/dwi")
}

fn cases() -> Vec<(String, Value)> {
    let p = dir().join("manifest.json");
    let text = std::fs::read_to_string(&p)
        .unwrap_or_else(|e| panic!("{}: {e} (run scripts/gen-dwi-fixtures.py)", p.display()));
    let m: Value = serde_json::from_str(&text).expect("manifest.json is not valid JSON");
    m["cases"]
        .as_object()
        .expect("manifest has no `cases`")
        .iter()
        .map(|(k, v)| (k.clone(), v.clone()))
        .collect()
}

fn read(name: &str) -> tvx_core::Result<Volume> {
    let bytes = std::fs::read(dir().join(name)).unwrap();
    read_volume(bytes, None, &mut NoProgress)
}

fn f(v: &Value) -> f64 {
    v.as_f64().unwrap_or_else(|| panic!("not a number: {v}"))
}

/// The physical value (§4.2: raw · slope + inter) at a voxel and 4D index.
fn physical(v: &Volume, voxel: [usize; 3], volume: usize) -> f64 {
    let [nx, ny, nz] = v.dims;
    let at = voxel[0] + nx * (voxel[1] + ny * (voxel[2] + nz * volume));
    let raw = match &v.data {
        VolumeData::U8(d) => d[at] as f64,
        VolumeData::I8(d) => d[at] as f64,
        VolumeData::U16(d) => d[at] as f64,
        VolumeData::I16(d) => d[at] as f64,
        VolumeData::U32(d) => d[at] as f64,
        VolumeData::I32(d) => d[at] as f64,
        VolumeData::F32(d) => d[at] as f64,
        VolumeData::F64(d) => d[at],
        other => panic!("not a scalar volume: {other:?}"),
    };
    raw * v.scl_slope as f64 + v.scl_inter as f64
}

#[test]
fn every_fixture_is_in_the_manifest_and_on_disk() {
    let cases = cases();
    assert!(cases.len() >= 25, "expected the full DWI fixture set");
    for (name, _) in &cases {
        assert!(
            dir().join(name).is_file(),
            "{name} is in the manifest but not on disk"
        );
    }
}

#[test]
fn volumes_open_where_and_as_nibabel_reads_them() {
    for (name, rec) in cases().into_iter().filter(|(_, r)| r["open"] == true) {
        let v = read(&name).unwrap_or_else(|e| panic!("{name}: must open, got {e:?}"));
        let dims: Vec<usize> = rec["dims"]
            .as_array()
            .unwrap()
            .iter()
            .map(|d| d.as_u64().unwrap() as usize)
            .collect();
        assert_eq!(v.dims.to_vec(), dims, "{name}: dims");
        assert_eq!(
            v.nvols,
            rec["nvols"].as_u64().unwrap() as usize,
            "{name}: volumes"
        );
        for (r, row) in rec["affine"].as_array().unwrap().iter().enumerate() {
            for (c, want) in row.as_array().unwrap().iter().enumerate() {
                let got = v.affine[r][c];
                assert!(
                    (got - f(want)).abs() < 1e-4,
                    "{name}: affine[{r}][{c}] is {got}, {} says {}",
                    rec["affine_from"],
                    f(want)
                );
            }
        }
        for s in rec["spotValues"].as_array().unwrap() {
            let vox: Vec<usize> = s["voxel"]
                .as_array()
                .unwrap()
                .iter()
                .map(|x| x.as_u64().unwrap() as usize)
                .collect();
            let k = s["volume"].as_u64().unwrap() as usize;
            let want = f(&s["physical"]);
            let got = physical(&v, [vox[0], vox[1], vox[2]], k);
            assert!(
                (got - want).abs() <= 1e-4 * want.abs().max(1.0),
                "{name}: voxel {vox:?} volume {k} is {got}, nibabel reads {want}"
            );
        }
        if rec["scalar"] == true {
            assert!(
                !v.is_label,
                "{name}: a masked DWI must not be taken for a label volume"
            );
        }
    }
}

#[test]
fn bad_files_are_refused_with_words_a_user_can_act_on() {
    for (name, rec) in cases()
        .into_iter()
        .filter(|(_, r)| r.get("error").is_some())
    {
        let want = &rec["error"];
        let err = match read(&name) {
            Ok(v) => panic!(
                "{name}: must be refused, opened as {:?} × {}",
                v.dims, v.nvols
            ),
            Err(e) => e,
        };
        let (kind, msg) = match &err {
            Error::Parse(m) => ("Parse", m),
            Error::Unsupported(m) => ("Unsupported", m),
            Error::Io(m) => ("Io", m),
            Error::OutOfMemory(m) => ("OutOfMemory", m),
            Error::Cancelled => panic!("{name}: cancelled"),
        };
        assert_eq!(kind, want["kind"].as_str().unwrap(), "{name}: {msg}");
        for needle in want["contains"].as_array().unwrap() {
            let needle = needle.as_str().unwrap();
            assert!(
                msg.contains(needle),
                "{name}: {msg:?} must mention {needle:?}"
            );
        }
    }
}

#[test]
fn an_unusable_sform_is_skipped_by_name_and_the_source_stays_one_word() {
    // `affineSource` is matched exactly downstream (`packages/engine/src/scene/fromMeta.ts` reads
    // the code of the form actually used); the skipped form is a separate field.
    for name in ["hdr_sform_singular.nii.gz", "hdr_sform_nan.nii.gz"] {
        let v = read(name).unwrap();
        let h: Value = serde_json::from_str(&v.header_json).unwrap();
        assert_eq!(h["affineSource"], "qform", "{name}");
        assert_eq!(h["affineSkipped"], serde_json::json!(["sform"]), "{name}");
    }
    let v = read("dwi_int16_las_7vol.nii.gz").unwrap();
    let h: Value = serde_json::from_str(&v.header_json).unwrap();
    assert_eq!(h["affineSource"], "sform");
    assert!(
        h.get("affineSkipped").is_none(),
        "absent when nothing was skipped"
    );
}

#[test]
fn a_tensor_file_draws_as_the_file_it_was_made_from() {
    use tvx_nifti::tensor::{tensor_payload, TensorBasis, TensorOrder};
    let mut seen = 0;
    for (name, case) in cases() {
        let Some(t) = case.get("tensor") else {
            continue;
        };
        let order = match t["order"].as_str() {
            Some("mrtrix") => TensorOrder::Mrtrix,
            Some("nifti") => TensorOrder::Nifti,
            other => panic!("{name}: no tensor order {other:?}"),
        };
        let basis = match t["basis"].as_str() {
            Some("world") => TensorBasis::World,
            Some("voxel") => TensorBasis::Voxel,
            other => panic!("{name}: no tensor basis {other:?}"),
        };
        let got = tensor_payload(&read(&name).unwrap(), order, basis, 1, 2048).unwrap();
        let fsl = read("../tensor_fsl.nii.gz").unwrap();
        let want = tensor_payload(&fsl, TensorOrder::Fsl, TensorBasis::Fsl, 1, 2048).unwrap();
        assert_eq!(got.dims, want.dims, "{name}");
        for (i, (a, b)) in got.data.iter().zip(&want.data).enumerate() {
            assert!((a - b).abs() <= 1e-6, "{name}: texel {i}: {a} vs {b}");
        }
        assert_eq!(
            (got.nonzero, got.drawn),
            (want.nonzero, want.drawn),
            "{name}"
        );
        // Read as FSL's order instead, most of it is not positive definite: the engine's hint.
        let wrong = tensor_payload(
            &read(&name).unwrap(),
            TensorOrder::Fsl,
            TensorBasis::Fsl,
            1,
            2048,
        )
        .unwrap();
        assert!(
            wrong.drawn * 2 < wrong.nonzero,
            "{name}: {} of {}",
            wrong.drawn,
            wrong.nonzero
        );
        seen += 1;
    }
    assert!(seen > 0, "no tensor case in the manifest");
}
