#[cfg(target_os = "macos")]
fn build_diarizer() {
    use std::{env, path::PathBuf, process::Command};
    let vendor = PathBuf::from("../../../vendor/fluidaudio-nemotron");
    let out = PathBuf::from(env::var_os("OUT_DIR").unwrap());
    let arch = match env::var("CARGO_CFG_TARGET_ARCH").unwrap().as_str() {
        "aarch64" => "arm64",
        "x86_64" => "x86_64",
        _ => panic!("unsupported macOS architecture"),
    };
    println!("cargo:rerun-if-changed={}", vendor.display());
    println!("cargo:rerun-if-changed=NemotronBridge.swift");
    println!("cargo:rerun-if-changed=AudioImport.swift");
    let mut files: Vec<_> = vendor
        .read_dir()
        .unwrap()
        .map(|p| p.unwrap().path())
        .filter(|p| p.extension().is_some_and(|e| e == "swift"))
        .collect();
    files.sort();
    let swift = Command::new("xcrun")
        .args(["--find", "swiftc"])
        .output()
        .unwrap();
    let swift = PathBuf::from(String::from_utf8(swift.stdout).unwrap().trim());
    let libs = swift.parent().unwrap().join("../lib/swift/macosx");
    let status = Command::new("xcrun")
        .args(["--sdk", "macosx", "swiftc"])
        .args([
            "-target",
            &format!("{arch}-apple-macosx15.0"),
            "-parse-as-library",
            "-O",
            "-whole-module-optimization",
            "-D",
            "Diarizer",
            "-module-name",
            "MeetingDiarizer",
            "-emit-library",
            "-static",
            "-module-cache-path",
        ])
        .arg(out.join("swift-cache"))
        .args(files)
        .arg("NemotronBridge.swift")
        .arg("AudioImport.swift")
        .arg("-o")
        .arg(out.join("libMeetingDiarizer.a"))
        .status()
        .expect("Swift compiler");
    assert!(status.success(), "Nemotron Swift build failed");
    println!("cargo:rustc-link-search=native={}", out.display());
    println!("cargo:rustc-link-search=native={}", libs.display());
    println!("cargo:rustc-link-search=native=/usr/lib/swift");
    println!("cargo:rustc-link-lib=static=MeetingDiarizer");
    for name in ["CoreML", "Foundation", "Accelerate", "AppKit", "AudioToolbox", "UniformTypeIdentifiers"] {
        println!("cargo:rustc-link-lib=framework={name}");
    }
}

fn main() {
    #[cfg(target_os = "macos")]
    build_diarizer();
    tauri_build::build();
}
