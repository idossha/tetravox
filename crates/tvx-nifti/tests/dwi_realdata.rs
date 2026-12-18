//! `read_volume` on 25 OpenNeuro diffusion files against nibabel (§3, §6.1, §11).
//!
//! `export TETRAVOX_DWI_TESTDATA=<openneuro-dwi root>` (datasets under their accession numbers). Skips,
//! never fails, when it is unset or a file is missing. Reference values:
//! `python3 -P -E scripts/refvalues/dwi_refvalues.py <root> > scripts/refvalues/dwi_refvalues.json`.

use std::path::PathBuf;

use serde_json::Value;
use tvx_core::NoProgress;
use tvx_nifti::{read_volume, VolumeData};

#[test]
fn openneuro_diffusion_files_open_where_and_as_nibabel_reads_them() {
    let Some(root) = std::env::var_os("TETRAVOX_DWI_TESTDATA").map(PathBuf::from) else {
        eprintln!("skipping: TETRAVOX_DWI_TESTDATA is unset");
        return;
    };
    let refs: Value = serde_json::from_str(
        &std::fs::read_to_string(
            PathBuf::from(env!("CARGO_MANIFEST_DIR"))
                .join("../../scripts/refvalues/dwi_refvalues.json"),
        )
        .unwrap(),
    )
    .unwrap();
    let mut checked = 0;
    for (rel, rec) in refs["files"].as_object().unwrap() {
        let path = root.join(rel);
        let Ok(bytes) = std::fs::read(&path) else {
            eprintln!("skipping {rel}: not under TETRAVOX_DWI_TESTDATA");
            continue;
        };
        let v = read_volume(bytes, None, &mut NoProgress)
            .unwrap_or_else(|e| panic!("{rel}: must open, got {e:?}"));
        let dims: Vec<usize> = rec["dims"]
            .as_array()
            .unwrap()
            .iter()
            .map(|d| d.as_u64().unwrap() as usize)
            .collect();
        assert_eq!(v.dims.to_vec(), dims, "{rel}");
        assert_eq!(v.nvols as u64, rec["nvols"].as_u64().unwrap(), "{rel}");
        for (r, row) in rec["affine"].as_array().unwrap().iter().enumerate() {
            for (c, want) in row.as_array().unwrap().iter().enumerate() {
                let want = want.as_f64().unwrap();
                assert!(
                    (v.affine[r][c] - want).abs() < 1e-4,
                    "{rel}: affine[{r}][{c}] {} vs nibabel {want}",
                    v.affine[r][c]
                );
            }
        }
        let [nx, ny, nz] = v.dims;
        for s in rec["spotValues"].as_array().unwrap() {
            let p: Vec<usize> = s["voxel"]
                .as_array()
                .unwrap()
                .iter()
                .map(|x| x.as_u64().unwrap() as usize)
                .collect();
            let k = s["volume"].as_u64().unwrap() as usize;
            let at = p[0] + nx * (p[1] + ny * (p[2] + nz * k));
            let raw = match &v.data {
                VolumeData::U8(d) => d[at] as f64,
                VolumeData::I8(d) => d[at] as f64,
                VolumeData::U16(d) => d[at] as f64,
                VolumeData::I16(d) => d[at] as f64,
                VolumeData::U32(d) => d[at] as f64,
                VolumeData::I32(d) => d[at] as f64,
                VolumeData::F32(d) => d[at] as f64,
                VolumeData::F64(d) => d[at],
                other => panic!("{rel}: not scalar: {other:?}"),
            };
            let got = raw * v.scl_slope as f64 + v.scl_inter as f64;
            let want = s["physical"].as_f64().unwrap();
            assert!(
                (got - want).abs() <= 1e-5 * want.abs().max(1.0),
                "{rel}: voxel {p:?} volume {k}: {got} vs nibabel {want}"
            );
        }
        checked += 1;
    }
    eprintln!("checked {checked} files");
}
