use std::io::Write;
use std::process::{Command, Stdio};

fn example_file() -> std::path::PathBuf {
    std::path::Path::new(env!("CARGO_MANIFEST_DIR"))
        .parent()
        .unwrap()
        .parent()
        .unwrap()
        .join("ejemplos_codigo").join("ejemplo.yaguarete")
}

fn base_cmd() -> Command {
    let mut c = Command::new(env!("CARGO_BIN_EXE_yaguarete"));
    c.env("YAGUARETE_NO_UPDATE_CHECK", "1");
    c.env("YAGUARETE_HIDE_BANNER", "1");
    c
}

#[test]
fn eco_run_subcommand_muestra_reporte() {
    let out = base_cmd()
        .args(["run", example_file().to_str().unwrap(), "--eco"])
        .output()
        .unwrap();
    assert!(out.status.success());
    let s = String::from_utf8_lossy(&out.stdout);
    assert!(s.contains("Semáforo Ecológico"));
    assert!(s.contains("opcodes"));
    assert!(s.contains("CO2eq"));
}

#[test]
fn eco_directo_funciona_igual() {
    let out = base_cmd()
        .args([example_file().to_str().unwrap(), "--eco"])
        .output()
        .unwrap();
    assert!(out.status.success());
    assert!(String::from_utf8_lossy(&out.stdout).contains("Semáforo Ecológico"));
}

#[test]
fn eco_respeta_no_color() {
    let out = base_cmd()
        .env("NO_COLOR", "1")
        .args(["run", example_file().to_str().unwrap(), "--eco"])
        .output()
        .unwrap();
    assert!(out.status.success());
    let s = String::from_utf8_lossy(&out.stdout);
    assert!(s.contains("Semáforo Ecológico"));
    let report = &s[s.find("REPORTE EDUCATIVO").unwrap()..];
    assert!(!report.contains("\x1b["));
}

#[test]
fn sin_eco_no_muestra_reporte() {
    let out = base_cmd()
        .args(["run", example_file().to_str().unwrap()])
        .output()
        .unwrap();
    assert!(out.status.success());
    assert!(!String::from_utf8_lossy(&out.stdout).contains("Semáforo Ecológico"));
}

#[test]
fn repl_eco_alterna_y_conserva_variables() {
    let mut child = base_cmd()
        .arg("repl")
        .stdin(Stdio::piped())
        .stdout(Stdio::piped())
        .stderr(Stdio::piped())
        .spawn()
        .unwrap();
    child
        .stdin
        .take()
        .unwrap()
        .write_all(b":eco\nENTERO x = 42\nx + 1\n:eco\n:ayuda\n:salir\n")
        .unwrap();
    let out = child.wait_with_output().unwrap();
    let s = String::from_utf8_lossy(&out.stdout);
    assert!(s.contains("Modo Eco ACTIVADO"));
    assert!(s.contains("=> 43"));
    assert!(s.contains("[ECO]") && s.contains("variables activas"));
    assert!(s.contains("Modo Eco DESACTIVADO"));
    assert!(s.contains(":eco"));
}
