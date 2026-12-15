//! Writes one synthetic mesh from the benchmark generator to a file, for `scripts/bench-wasm-load.mjs`:
//! `cargo run --release -p tvx-mesh-io --example synth_msh -- <tets> <22|41> <fields|plain> <out>`.
#[path = "../benches/synth/mod.rs"]
mod synth;

fn main() {
    let a: Vec<String> = std::env::args().skip(1).collect();
    let [tets, version, fields, out] = &a[..] else {
        panic!("usage: synth_msh <tets> <22|41> <fields|plain> <out>");
    };
    let m = synth::tet_mesh(tets.parse().expect("tets"));
    let with_fields = fields == "fields";
    let bytes = match version.as_str() {
        "22" => synth::msh22(&m, with_fields),
        "41" => synth::msh41(&m, with_fields),
        v => panic!("version {v}: 22 or 41"),
    };
    std::fs::write(out, &bytes).expect("write");
    println!(
        "{out}: {} B, {} nodes, {} tris, {} tets",
        bytes.len(),
        m.nodes.len(),
        m.tris.len(),
        m.tets.len()
    );
}
