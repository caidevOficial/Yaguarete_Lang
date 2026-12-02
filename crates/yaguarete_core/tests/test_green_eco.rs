use rustc_hash::FxHashMap;
use std::sync::atomic::Ordering;
use yaguarete_core::value::{ArchivoHandle, StructInstance, Value, IO_READ_OPS, IO_WRITE_OPS};
use yaguarete_core::{
    run_code, run_code_vm, run_code_vm_eco, run_file_vm_eco, run_file_vm_fast, EcoMetrics,
};

#[test]
fn test_archivo_streaming_lookahead_and_crlf_and_empty() {
    let dir = std::env::temp_dir();
    let empty_path = dir.join("yaguarete_green_empty.txt");
    let crlf_path = dir.join("yaguarete_green_crlf.txt");

    std::fs::write(&empty_path, "").unwrap();
    let mut h_empty = ArchivoHandle::new(empty_path.to_str().unwrap(), "lectura").unwrap();
    assert!(h_empty.is_eof());
    assert_eq!(h_empty.read_line().unwrap(), Value::Cadena(String::new()));
    h_empty.close();
    let _ = std::fs::remove_file(&empty_path);

    // CRLF + LF mixed lines, without trailing newline on last line
    std::fs::write(&crlf_path, "100\r\n3.5\nHOLA\r\nVERDADERO").unwrap();
    let mut h = ArchivoHandle::new(crlf_path.to_str().unwrap(), "r").unwrap();
    assert!(!h.is_eof());
    assert_eq!(h.peeked_line.as_deref(), Some("100"));

    assert_eq!(h.read_line().unwrap(), Value::Entero(100));
    assert!(!h.is_eof());
    assert_eq!(h.read_line().unwrap(), Value::Real(3.5));
    assert!(!h.is_eof());
    assert_eq!(h.read_line().unwrap(), Value::Cadena("HOLA".to_string()));
    assert!(!h.is_eof());
    assert_eq!(h.read_line().unwrap(), Value::Booleano(true));
    assert!(h.is_eof());
    assert_eq!(h.reads_count, 4);

    h.close();
    let _ = std::fs::remove_file(&crlf_path);
}

#[test]
fn test_archivo_bufwriter_flush_on_drop_and_append() {
    let path = std::env::temp_dir().join("yaguarete_green_drop_flush.txt");
    let path_str = path.to_str().unwrap();

    let writes_before = IO_WRITE_OPS.load(Ordering::Relaxed);
    {
        let mut h = ArchivoHandle::new(path_str, "w").unwrap();
        h.write_line(&Value::Cadena("linea_uno".to_string())).unwrap();
        h.write_line(&Value::Entero(42)).unwrap();
        assert_eq!(h.writes_count, 2);
        // Drop without explicit close() must flush BufWriter cleanly
    }
    let writes_after = IO_WRITE_OPS.load(Ordering::Relaxed);
    assert!(writes_after >= writes_before + 2);

    {
        let mut h_app = ArchivoHandle::new(path_str, "a").unwrap();
        h_app
            .write_line(&Value::Cadena("linea_tres".to_string()))
            .unwrap();
        h_app.close();
    }

    let content = std::fs::read_to_string(&path).unwrap();
    let lines: Vec<&str> = content.lines().collect();
    assert_eq!(lines, vec!["linea_uno", "42", "linea_tres"]);

    let _ = std::fs::remove_file(&path);
}

#[test]
fn test_struct_instance_fxhashmap_and_vm_parity() {
    let mut fields: FxHashMap<String, Value> = FxHashMap::default();
    fields.insert("energia".to_string(), Value::Entero(10));
    let inst = StructInstance {
        struct_name: "SensorEco".to_string(),
        fields,
        field_order: vec!["energia".to_string()],
    };
    let val = Value::Struct(std::rc::Rc::new(std::cell::RefCell::new(inst)));
    assert_eq!(val.to_canonical_string(), "SensorEco{energia: 10}");

    let code = r#"
    ESTRUCTURA NodoEco:
        CADENA etiqueta
        ENTERO watts
    FIN ESTRUCTURA

    INICIO
        NodoEco n
        n.etiqueta = "CPU"
        n.watts = 15
        IMPRIMIR(n.etiqueta, n.watts)
    FIN
    "#;
    assert_eq!(run_code(code, false).unwrap(), run_code_vm(code, false).unwrap());
}

#[test]
fn test_eco_metrics_vm_and_capture_output_toggle() {
    let tmp_io = std::env::temp_dir()
        .join("yaguarete_green_vm_eco_io.txt")
        .to_str()
        .unwrap()
        .replace('\\', "/");

    let code = format!(
        r#"
    ESTRUCTURA Punto:
        ENTERO pos_x
        ENTERO pos_y
    FIN ESTRUCTURA

    FUNCION acumular(n: ENTERO): ENTERO
        SI (n <= 0)
            RETORNAR 0
        FIN SI
        RETORNAR n + acumular(n - 1)
    FIN FUNCION

    INICIO
        Punto p
        p.pos_x = 3
        p.pos_y = 4
        ENTERO v[] = [10, 20, 30]
        CADENA msg = "SUMA=" + acumular(4)

        ARCHIVO fw = ABRIR_ARCHIVO("{}", "escritura")
        fw.ESCRIBIR_LINEA(msg)
        fw.ESCRIBIR_LINEA(p.pos_x + p.pos_y)
        fw.CERRAR_ARCHIVO()

        ARCHIVO fr = ABRIR_ARCHIVO("{}", "lectura")
        CADENA l1 = fr.LEER_LINEA()
        ENTERO l2 = fr.LEER_LINEA()
        BOOLEANO es_eof = fr.findearchivo
        fr.CERRAR_ARCHIVO()

        // Verificar también auto-avance por bucle sin lectura explícita en VM
        ENTERO conteo = 0
        ARCHIVO fr2 = ABRIR_ARCHIVO("{}", "lectura")
        MIENTRAS NO fr2.findearchivo
            conteo++
        FIN MIENTRAS
        fr2.CERRAR_ARCHIVO()

        IMPRIMIR(l1, l2, es_eof, v.largo, conteo)
    FIN
    "#,
        tmp_io, tmp_io, tmp_io
    );

    let reads_before = IO_READ_OPS.load(Ordering::Relaxed);
    let (out_captured, metrics_captured) = run_code_vm_eco(&code, false, true).unwrap();
    let reads_after = IO_READ_OPS.load(Ordering::Relaxed);

    assert_eq!(out_captured, vec!["SUMA=10 7 VERDADERO 3 2"]);
    assert!(reads_after >= reads_before + 4);
    assert!(metrics_captured.opcodes_executed > 20);
    assert!(metrics_captured.peak_stack_slots >= 4);
    assert!(metrics_captured.allocations_est >= 5);
    assert_eq!(metrics_captured.file_writes, 2);
    assert_eq!(metrics_captured.file_reads, 4);

    // Without output capture: output Vec must stay empty (0 RAM buffered lines)
    let (out_unbuffered, metrics_unbuffered) = run_code_vm_eco(&code, false, false).unwrap();
    assert!(out_unbuffered.is_empty());
    assert_eq!(metrics_unbuffered.opcodes_executed, metrics_captured.opcodes_executed);
    assert_eq!(metrics_unbuffered.file_writes, 2);
    assert_eq!(metrics_unbuffered.file_reads, 4);

    let _ = std::fs::remove_file(&tmp_io);
}

#[test]
fn test_run_file_vm_eco_and_fast() {
    let script_path = std::env::temp_dir().join("yaguarete_green_script_test.yaguarete");
    let script = r#"
    INICIO
        ENTERO total = 0
        PARA (ENTERO i = 1; i <= 5; i++)
            total = total + i
        FIN PARA
        IMPRIMIR("TOTAL:", total)
    FIN
    "#;
    std::fs::write(&script_path, script).unwrap();

    run_file_vm_fast(&script_path, false).unwrap();
    let metrics: EcoMetrics = run_file_vm_eco(&script_path, false).unwrap();
    assert!(metrics.opcodes_executed > 10);
    assert!(metrics.peak_stack_slots >= 1);

    let _ = std::fs::remove_file(&script_path);
}
