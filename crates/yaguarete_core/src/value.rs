use crate::error::YaguareteError;
use rustc_hash::FxHashMap;
use std::cell::{Cell, RefCell};
use std::collections::HashSet;
use std::fmt;
use std::fs::{File, OpenOptions};
use std::io::{BufRead, BufReader, BufWriter, Write};
use std::path::Path;
use std::rc::Rc;
use std::sync::atomic::{AtomicU64, Ordering};

pub static IO_READ_OPS: AtomicU64 = AtomicU64::new(0);
pub static IO_WRITE_OPS: AtomicU64 = AtomicU64::new(0);

thread_local! {
    static TL_IO_READ_OPS: Cell<u64> = const { Cell::new(0) };
    static TL_IO_WRITE_OPS: Cell<u64> = const { Cell::new(0) };
}

#[inline(always)]
fn record_io_read() {
    IO_READ_OPS.fetch_add(1, Ordering::Relaxed);
    TL_IO_READ_OPS.with(|c| c.set(c.get().wrapping_add(1)));
}

#[inline(always)]
fn record_io_write() {
    IO_WRITE_OPS.fetch_add(1, Ordering::Relaxed);
    TL_IO_WRITE_OPS.with(|c| c.set(c.get().wrapping_add(1)));
}

/// Devuelve los contadores acumulados de operaciones de lectura y escritura del hilo actual.
#[inline(always)]
pub fn thread_io_counters() -> (u64, u64) {
    let r = TL_IO_READ_OPS.with(|c| c.get());
    let w = TL_IO_WRITE_OPS.with(|c| c.get());
    (r, w)
}

/// Devuelve los contadores atómicos globales de operaciones de lectura y escritura.
#[inline(always)]
pub fn global_io_counters() -> (u64, u64) {
    (
        IO_READ_OPS.load(Ordering::Relaxed),
        IO_WRITE_OPS.load(Ordering::Relaxed),
    )
}

#[derive(Debug)]
pub struct ArchivoHandle {
    pub path: String,
    pub mode: String,
    pub reader: Option<BufReader<File>>,
    pub peeked_line: Option<String>,
    pub is_closed: bool,
    pub read_during_iteration: bool,
    pub writer: Option<BufWriter<File>>,
    pub reads_count: u64,
    pub writes_count: u64,
}

impl ArchivoHandle {
    pub fn new(path: &str, mode: &str) -> Result<Self, YaguareteError> {
        let norm_mode = mode.to_lowercase();
        let mut reader = None;
        let mut peeked_line = None;
        let mut writer = None;

        if norm_mode == "lectura" || norm_mode == "r" {
            if !Path::new(path).exists() {
                return Err(YaguareteError::Runtime {
                    message: format!("El archivo '{}' no existe para lectura.", path),
                    line: 0,
                    column: 0,
                });
            }
            let file = File::open(path).map_err(|e| YaguareteError::Runtime {
                message: format!("Error al abrir archivo '{}': {}", path, e),
                line: 0,
                column: 0,
            })?;
            let mut buf_reader = BufReader::new(file);
            peeked_line = Self::fetch_next_line(&mut buf_reader, path)?;
            reader = Some(buf_reader);
        } else if norm_mode == "escritura" || norm_mode == "w" {
            let f = OpenOptions::new()
                .write(true)
                .create(true)
                .truncate(true)
                .open(path)
                .map_err(|e| YaguareteError::Runtime {
                    message: format!("Error al abrir archivo '{}' para escritura: {}", path, e),
                    line: 0,
                    column: 0,
                })?;
            writer = Some(BufWriter::new(f));
        } else if norm_mode == "anexo" || norm_mode == "a" {
            let f = OpenOptions::new()
                .create(true)
                .append(true)
                .open(path)
                .map_err(|e| YaguareteError::Runtime {
                    message: format!("Error al abrir archivo '{}' para anexo: {}", path, e),
                    line: 0,
                    column: 0,
                })?;
            writer = Some(BufWriter::new(f));
        } else {
            return Err(YaguareteError::Runtime {
                message: format!(
                    "Modo de archivo no reconocido: '{}'. Use 'lectura' o 'escritura'.",
                    mode
                ),
                line: 0,
                column: 0,
            });
        }

        Ok(Self {
            path: path.to_string(),
            mode: norm_mode,
            reader,
            peeked_line,
            is_closed: false,
            read_during_iteration: false,
            writer,
            reads_count: 0,
            writes_count: 0,
        })
    }

    fn fetch_next_line(
        reader: &mut BufReader<File>,
        path: &str,
    ) -> Result<Option<String>, YaguareteError> {
        let mut buf = String::new();
        let bytes = reader.read_line(&mut buf).map_err(|e| YaguareteError::Runtime {
            message: format!("Error al leer línea de '{}': {}", path, e),
            line: 0,
            column: 0,
        })?;
        if bytes == 0 {
            return Ok(None);
        }
        while buf.ends_with('\n') || buf.ends_with('\r') {
            buf.pop();
        }
        Ok(Some(buf))
    }

    pub fn is_eof(&self) -> bool {
        if self.is_closed {
            return true;
        }
        if self.mode == "lectura" || self.mode == "r" {
            return self.peeked_line.is_none();
        }
        true
    }

    pub fn read_line(&mut self) -> Result<Value, YaguareteError> {
        if self.is_closed {
            return Err(YaguareteError::Runtime {
                message: "Intento de leer de un archivo ya cerrado.".to_string(),
                line: 0,
                column: 0,
            });
        }
        if self.mode != "lectura" && self.mode != "r" {
            return Err(YaguareteError::Runtime {
                message: "El archivo no está abierto en modo lectura.".to_string(),
                line: 0,
                column: 0,
            });
        }

        self.read_during_iteration = true;
        let Some(line) = self.peeked_line.take() else {
            return Ok(Value::Cadena(String::new()));
        };

        self.reads_count += 1;
        record_io_read();

        if let Some(ref mut reader) = self.reader {
            self.peeked_line = Self::fetch_next_line(reader, &self.path)?;
        }

        Ok(parse_auto_value_owned(line))
    }

    pub fn write_line(&mut self, content: &Value) -> Result<(), YaguareteError> {
        if self.is_closed {
            return Err(YaguareteError::Runtime {
                message: "Intento de escribir en un archivo ya cerrado.".to_string(),
                line: 0,
                column: 0,
            });
        }
        if let Some(ref mut w) = self.writer {
            writeln!(w, "{}", content.to_canonical_string()).map_err(|e| YaguareteError::Runtime {
                message: format!("Error al escribir en archivo: {}", e),
                line: 0,
                column: 0,
            })?;
            self.writes_count += 1;
            record_io_write();
            Ok(())
        } else {
            Err(YaguareteError::Runtime {
                message: "El archivo no está abierto en modo escritura.".to_string(),
                line: 0,
                column: 0,
            })
        }
    }

    pub fn close(&mut self) {
        if !self.is_closed {
            if let Some(ref mut w) = self.writer {
                let _ = w.flush();
            }
            self.writer = None;
            self.reader = None;
            self.peeked_line = None;
            self.is_closed = true;
        }
    }

    pub fn notify_loop_step(&mut self) {
        if self.mode == "lectura" || self.mode == "r" {
            if !self.read_during_iteration && self.peeked_line.is_some() {
                self.peeked_line = None;
                self.reads_count += 1;
                record_io_read();
                if let Some(ref mut reader) = self.reader {
                    if let Ok(next) = Self::fetch_next_line(reader, &self.path) {
                        self.peeked_line = next;
                    }
                }
            }
            self.read_during_iteration = false;
        }
    }
}

impl Drop for ArchivoHandle {
    fn drop(&mut self) {
        self.close();
    }
}

fn parse_auto_value_owned(text: String) -> Value {
    let stripped = text.trim();
    if stripped.is_empty() {
        return Value::Cadena(text);
    }

    if stripped.eq_ignore_ascii_case("VERDADERO") || stripped.eq_ignore_ascii_case("TRUE") {
        return Value::Booleano(true);
    }
    if stripped.eq_ignore_ascii_case("FALSO") || stripped.eq_ignore_ascii_case("FALSE") {
        return Value::Booleano(false);
    }
    if stripped.eq_ignore_ascii_case("NULO")
        || stripped.eq_ignore_ascii_case("NULL")
        || stripped.eq_ignore_ascii_case("NONE")
    {
        return Value::Nulo;
    }

    if let Ok(n) = stripped.parse::<i64>() {
        return Value::Entero(n);
    }

    if stripped.contains('.') || stripped.contains('e') || stripped.contains('E') {
        if let Ok(r) = stripped.parse::<f64>() {
            return Value::Real(r);
        }
    }

    Value::Cadena(text)
}

pub fn parse_auto_value(text: &str) -> Value {
    parse_auto_value_owned(text.to_string())
}

#[derive(Debug, Clone)]
pub struct StructInstance {
    pub struct_name: String,
    pub fields: FxHashMap<String, Value>,
    pub field_order: Vec<String>,
}

#[derive(Debug, Clone)]
pub enum Value {
    Entero(i64),
    Real(f64),
    Flotante(f32),
    Cadena(String),
    Caracter(char),
    Booleano(bool),
    Vector(Vec<Value>),
    Struct(Rc<RefCell<StructInstance>>),
    Archivo(Rc<RefCell<ArchivoHandle>>),
    Nulo,
}

impl PartialEq for Value {
    fn eq(&self, other: &Self) -> bool {
        match (self, other) {
            (Value::Entero(a), Value::Entero(b)) => a == b,
            (Value::Real(a), Value::Real(b)) => a == b,
            (Value::Flotante(a), Value::Flotante(b)) => a == b,
            (Value::Cadena(a), Value::Cadena(b)) => a == b,
            (Value::Caracter(a), Value::Caracter(b)) => a == b,
            (Value::Booleano(a), Value::Booleano(b)) => a == b,
            (Value::Vector(a), Value::Vector(b)) => a == b,
            (Value::Struct(a), Value::Struct(b)) => Rc::ptr_eq(a, b),
            (Value::Archivo(a), Value::Archivo(b)) => Rc::ptr_eq(a, b),
            (Value::Nulo, Value::Nulo) => true,
            // Comparaciones numéricas mixtas
            (Value::Entero(a), Value::Real(b)) => (*a as f64) == *b,
            (Value::Real(a), Value::Entero(b)) => *a == (*b as f64),
            (Value::Entero(a), Value::Flotante(b)) => (*a as f32) == *b,
            (Value::Flotante(a), Value::Entero(b)) => *a == (*b as f32),
            (Value::Real(a), Value::Flotante(b)) => *a == (*b as f64),
            (Value::Flotante(a), Value::Real(b)) => (*a as f64) == *b,
            _ => false,
        }
    }
}

impl Value {
    pub fn is_truthy(&self) -> bool {
        match self {
            Value::Booleano(b) => *b,
            Value::Entero(n) => *n != 0,
            Value::Real(r) => *r != 0.0,
            Value::Flotante(f) => *f != 0.0,
            Value::Cadena(s) => !s.is_empty(),
            Value::Vector(v) => !v.is_empty(),
            Value::Nulo => false,
            _ => true,
        }
    }

    pub fn to_canonical_string(&self) -> String {
        let mut seen = HashSet::new();
        self.to_string_impl(&mut seen)
    }

    fn to_string_impl(&self, seen: &mut HashSet<usize>) -> String {
        match self {
            Value::Booleano(true) => "VERDADERO".to_string(),
            Value::Booleano(false) => "FALSO".to_string(),
            Value::Nulo => "NULO".to_string(),
            Value::Entero(n) => n.to_string(),
            Value::Real(r) => {
                if r.fract() == 0.0 {
                    format!("{:.1}", r)
                } else {
                    r.to_string()
                }
            }
            Value::Flotante(f) => {
                if f.fract() == 0.0 {
                    format!("{:.1}", f)
                } else {
                    let d = *f as f64;
                    d.to_string()
                }
            }
            Value::Cadena(s) => s.clone(),
            Value::Caracter(c) => c.to_string(),
            Value::Vector(v) => {
                let items: Vec<String> = v.iter().map(|item| item.to_string_impl(seen)).collect();
                format!("[{}]", items.join(", "))
            }
            Value::Struct(rc) => {
                let ptr = Rc::as_ptr(rc) as usize;
                let s = rc.borrow();
                if seen.contains(&ptr) {
                    return format!("<{} ...>", s.struct_name);
                }
                seen.insert(ptr);

                let keys: Vec<String> = if !s.field_order.is_empty() {
                    s.field_order.clone()
                } else {
                    let mut k: Vec<String> = s.fields.keys().cloned().collect();
                    k.sort();
                    k
                };

                let items: Vec<String> = keys
                    .iter()
                    .filter_map(|k| {
                        s.fields.get(k).map(|v| {
                            let val_str = match v {
                                Value::Cadena(str_val) => format!("'{}'", str_val),
                                _ => v.to_string_impl(seen),
                            };
                            format!("{}: {}", k, val_str)
                        })
                    })
                    .collect();

                format!("{}{{{}}}", s.struct_name, items.join(", "))
            }
            Value::Archivo(rc) => {
                let h = rc.borrow();
                format!("<ARCHIVO '{}' modo='{}'>", h.path, h.mode)
            }
        }
    }
}

impl fmt::Display for Value {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        write!(f, "{}", self.to_canonical_string())
    }
}
