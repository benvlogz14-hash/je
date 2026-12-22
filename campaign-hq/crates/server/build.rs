//! On Windows (GNU toolchain) builds only: puts the Campaign HQ icon and the program's name and version into `campaign-hq.exe`, so
//! it looks right in Explorer and on the taskbar. Needs `windres` (MinGW); without it the program is built plain.

use std::path::PathBuf;
use std::process::Command;

fn main() {
    println!("cargo:rerun-if-changed=build.rs");
    println!("cargo:rerun-if-changed=windows/campaign-hq.ico");
    println!("cargo:rerun-if-env-changed=HQ_BUILD_CANDIDATE");
    println!("cargo:rerun-if-env-changed=HQ_BUILD_OWNER");
    println!("cargo:rerun-if-env-changed=WINDRES");
    if std::env::var("CARGO_CFG_TARGET_OS").as_deref() != Ok("windows") {
        return;
    }
    // The MinGW resource object is for the GNU toolchain; MSVC builds stay as they were.
    if std::env::var("CARGO_CFG_TARGET_ENV").as_deref() != Ok("gnu") {
        return;
    }
    let out = PathBuf::from(std::env::var("OUT_DIR").expect("OUT_DIR"));
    let dir = PathBuf::from(std::env::var("CARGO_MANIFEST_DIR").expect("CARGO_MANIFEST_DIR"));
    let icon = dir.join("windows").join("campaign-hq.ico");
    let version = std::env::var("CARGO_PKG_VERSION").unwrap_or_else(|_| "0.1.0".into());
    let mut nums: Vec<u32> = version.split(['.', '-']).filter_map(|p| p.parse().ok()).take(3).collect();
    nums.resize(4, 0);
    let commas = nums.iter().map(|n| n.to_string()).collect::<Vec<_>>().join(",");
    let candidate = std::env::var("HQ_BUILD_CANDIDATE").ok().map(|s| s.trim().to_string()).filter(|s| !s.is_empty());
    let description = match &candidate {
        Some(c) => format!("Campaign HQ - {c} demo"),
        None => "Campaign HQ".to_string(),
    };
    let esc = |s: &str| s.replace('\\', "\\\\").replace('"', "\"\"");
    let rc = format!(
        r#"#include <winver.h>
1 ICON "{icon}"
VS_VERSION_INFO VERSIONINFO
FILEVERSION {commas}
PRODUCTVERSION {commas}
FILEFLAGSMASK 0x3fL
FILEFLAGS 0x0L
FILEOS VOS_NT_WINDOWS32
FILETYPE VFT_APP
FILESUBTYPE 0x0L
BEGIN
  BLOCK "StringFileInfo"
  BEGIN
    BLOCK "040904b0"
    BEGIN
      VALUE "CompanyName", "Euclidean Media"
      VALUE "FileDescription", "{desc}"
      VALUE "FileVersion", "{version}"
      VALUE "InternalName", "campaign-hq"
      VALUE "OriginalFilename", "campaign-hq.exe"
      VALUE "ProductName", "Campaign HQ"
      VALUE "ProductVersion", "{version}"
    END
  END
  BLOCK "VarFileInfo"
  BEGIN
    VALUE "Translation", 0x409, 1200
  END
END
"#,
        icon = esc(&icon.to_string_lossy().replace('\\', "/")),
        desc = esc(&description),
    );
    let rc_path = out.join("campaign-hq.rc");
    std::fs::write(&rc_path, rc).expect("write campaign-hq.rc");
    let obj = out.join("campaign-hq-res.o");
    let candidates: Vec<String> = match std::env::var("WINDRES") {
        Ok(w) if !w.trim().is_empty() => vec![w],
        _ => vec!["x86_64-w64-mingw32-windres".into(), "windres".into()],
    };
    for w in candidates {
        let ok = Command::new(&w)
            .arg("--input-format=rc")
            .arg("--output-format=coff")
            .arg("-i")
            .arg(&rc_path)
            .arg("-o")
            .arg(&obj)
            .status()
            .map(|s| s.success())
            .unwrap_or(false);
        if ok {
            println!("cargo:rustc-link-arg-bin=campaign-hq={}", obj.display());
            return;
        }
    }
    println!("cargo:warning=windres was not found: campaign-hq.exe is built without its icon and version details");
}
