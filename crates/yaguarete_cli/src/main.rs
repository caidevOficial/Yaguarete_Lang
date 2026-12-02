use clap::{Parser as ClapParser, Subcommand, ValueEnum};
use std::path::PathBuf;
use std::process::exit;
use std::time::Instant;
use yaguarete_core::{check_file, run_file, run_file_vm_eco, run_file_vm_fast, EcoMetrics, VERSION};

mod dap;
mod repl;
mod updater;

#[derive(ClapParser)]
#[command(
    name = "yaguarete",
    author = "Facu Falcone <a.facundo.falcone@gmail.com>",
    about = "YAGUARETÉ: Lenguaje de programación de pseudocódigo en español fuertemente tipado (v0.3.0 Native Rust Engine)",
    long_about = None,
    disable_version_flag = true
)]
struct Cli {
    #[command(subcommand)]
    command: Option<Commands>,

    /// Muestra la versión del lenguaje YAGUARETÉ
    #[arg(short = 'v', short_alias = 'V', long = "version")]
    version: bool,

    /// Archivo .yaguarete a ejecutar directamente por defecto
    file: Option<PathBuf>,

    /// Modo de medición de tiempo ('ms' o 'full')
    #[arg(long, value_enum, default_missing_value = "ms", num_args = 0..=1)]
    time: Option<TimeMode>,

    /// Muestra el tiempo de ejecución desglosado (Horas, Minutos, Segundos, Milisegundos)
    #[arg(long)]
    time_full: bool,

    /// Modo permisivo para pseudocódigo informal
    #[arg(short, long)]
    lenient: bool,

    /// Motor de ejecución ('vm' de alta velocidad o 'ast' tradicional)
    #[arg(long, value_enum, default_value = "vm")]
    engine: EngineMode,

    /// Muestra el reporte educativo de eficiencia energética y huella algorítmica (Green Software)
    #[arg(long)]
    eco: bool,
}

#[derive(Subcommand)]
enum Commands {
    /// Inicia la consola interactiva REPL de YAGUARETÉ
    Repl,

    /// Ejecuta un archivo YAGUARETÉ (.yaguarete)
    Run {
        /// Ruta al archivo .yaguarete
        file: PathBuf,

        /// Modo de medición de tiempo ('ms' o 'full')
        #[arg(long, value_enum, default_missing_value = "ms", num_args = 0..=1)]
        time: Option<TimeMode>,

        /// Muestra el tiempo de ejecución desglosado
        #[arg(long)]
        time_full: bool,

        /// Modo permisivo para pseudocódigo informal
        #[arg(short, long)]
        lenient: bool,

        /// Motor de ejecución ('vm' de alta velocidad o 'ast' tradicional)
        #[arg(long, value_enum, default_value = "vm")]
        engine: EngineMode,

        /// Muestra el reporte educativo de eficiencia energética y huella algorítmica (Green Software)
        #[arg(long)]
        eco: bool,
    },

    /// Verifica sintaxis y tipos sin ejecutar
    Check {
        /// Ruta al archivo .yaguarete
        file: PathBuf,

        /// Modo permisivo para pseudocódigo informal
        #[arg(short, long)]
        lenient: bool,
    },

    /// Comprueba actualizaciones de YAGUARETÉ
    Update {
        /// Solo comprueba si existe una versión nueva
        #[arg(short, long)]
        check: bool,
    },

    /// Alias de update
    Upgrade {
        /// Solo comprueba si existe una versión nueva
        #[arg(short, long)]
        check: bool,
    },

    /// Análisis y diagnósticos en tiempo real para Language Server / VS Code (JSON)
    #[command(name = "lsp-check")]
    LspCheck {
        /// Ruta al archivo .yaguarete (si se omite o es '-', lee desde stdin)
        file: Option<PathBuf>,

        /// Modo permisivo para pseudocódigo informal
        #[arg(short, long)]
        lenient: bool,

        /// Modo estricto
        #[arg(short, long)]
        strict: bool,

        /// Emite diagnósticos en formato JSON (habilitado por defecto)
        #[arg(long)]
        json: bool,

        /// Lee el código fuente desde la entrada estándar (stdin)
        #[arg(long)]
        stdin: bool,
    },

    /// Servidor de depuración DAP (breakpoints, paso a paso, variables) para VS Code
    Dap,
}

#[derive(Copy, Clone, PartialEq, Eq, PartialOrd, Ord, ValueEnum, Debug)]
pub enum EngineMode {
    /// Máquina virtual de bytecode optimizada de alta velocidad
    Vm,
    /// Intérprete AST clásico (compatibilidad completa)
    Ast,
}

#[derive(Copy, Clone, PartialEq, Eq, PartialOrd, Ord, ValueEnum, Debug)]
enum TimeMode {
    Ms,
    Full,
    Completo,
}

pub(crate) fn is_no_color() -> bool {
    std::env::var_os("NO_COLOR").is_some() || std::env::var_os("YAGUARETE_NO_COLOR").is_some()
}

pub(crate) fn resolve_grid_intensity() -> f64 {
    std::env::var("YAGUARETE_GRID_INTENSITY")
        .ok()
        .and_then(|v| v.trim().parse::<f64>().ok())
        .filter(|v| v.is_finite() && *v >= 0.0)
        .unwrap_or(475.0)
}

/// Calcula la estimación educativa SCI (Green Software Foundation):
/// - Energía en milijulios (`mJ`) combinando potencia activa típica de CPU portátil (~15 W = 15_000 mJ/s)
///   con un piso determinista proporcional a opcodes, reservas dinámicas y operaciones de E/S.
/// - Emisiones equivalentes en microgramos de CO2 (`µg CO2eq`).
pub(crate) fn estimate_sci_metrics(
    elapsed_secs: f64,
    metrics: &EcoMetrics,
    grid_intensity_gco2_kwh: f64,
) -> (f64, f64) {
    let algo_floor_mj = (metrics.opcodes_executed as f64) * 0.00025
        + (metrics.allocations_est as f64) * 0.0005
        + ((metrics.file_reads + metrics.file_writes) as f64) * 0.025;
    let energy_mj = if elapsed_secs < 0.0001 {
        algo_floor_mj.max(0.0001)
    } else {
        (elapsed_secs * 15_000.0).max(algo_floor_mj)
    };
    let energy_joules = energy_mj / 1_000.0;
    let carbon_ug = (energy_joules / 3_600_000.0) * grid_intensity_gco2_kwh * 1_000_000.0;
    (energy_mj, carbon_ug)
}

pub(crate) fn format_sci_value(val: f64) -> String {
    if val >= 10.0 {
        format!("{:.2}", val)
    } else if val >= 0.1 {
        format!("{:.3}", val)
    } else {
        format!("{:.4}", val)
    }
}

fn print_welcome_banner(force: bool) {
    if !force && std::env::var("YAGUARETE_HIDE_BANNER").ok().as_deref() == Some("1") {
        return;
    }
    if is_no_color() {
        println!("YAGUARETÉ (v{})", VERSION);
        println!("Hello from the YAGUARETÉ community. [Dev: Facu Falcone]");
    } else {
        // Identidad oficial YAGUARETÉ 0.1.1 (Electric Blue #0066FF y Cyan Neón #00D4FF)
        println!("\x1b[1;38;2;0;212;255mYAGUARETÉ (v{})\x1b[0m", VERSION);
        println!("\x1b[38;2;56;189;248mHello from the YAGUARETÉ community. [Dev: Facu Falcone]\x1b[0m");
    }
}

fn format_elapsed_time(elapsed_secs: f64, is_full: bool) -> String {
    if !is_full {
        let ms = elapsed_secs * 1000.0;
        format!("[Tiempo total: {:.2} ms]", ms)
    } else {
        let total_ms_f = elapsed_secs * 1000.0;
        let mut total_ms = total_ms_f.round() as u64;

        let hours = total_ms / 3_600_000;
        total_ms %= 3_600_000;

        let minutes = total_ms / 60_000;
        total_ms %= 60_000;

        let seconds = total_ms / 1_000;
        let millis = total_ms % 1_000;

        let h_str = if hours == 1 { "1 Hora" } else { &format!("{} Horas", hours) };
        let m_str = if minutes == 1 { "1 Minuto" } else { &format!("{} Minutos", minutes) };
        let s_str = if seconds == 1 { "1 Segundo" } else { &format!("{} Segundos", seconds) };
        let ms_str = if millis == 1 { "1 Milisegundo" } else { &format!("{} Milisegundos", millis) };

        format!("[Tiempo total: {}, {}, {}, {}]", h_str, m_str, s_str, ms_str)
    }
}

fn print_eco_report(elapsed_secs: f64, metrics: &EcoMetrics) {
    let no_color = is_no_color();
    let elapsed_ms = elapsed_secs * 1000.0;
    let grid_intensity = resolve_grid_intensity();
    let (energy_mj, carbon_ug) = estimate_sci_metrics(elapsed_secs, metrics, grid_intensity);

    let (semaforo_plain, semaforo_ansi) = if metrics.opcodes_executed >= 1_000_000 {
        (
            "🟠 INTENSIVO (Alta demanda de cómputo)",
            "\x1b[1;38;2;251;146;60m🟠 INTENSIVO (Alta demanda de cómputo)\x1b[0m",
        )
    } else if metrics.opcodes_executed < 50_000 && metrics.allocations_est < 5_000 {
        (
            "🟢 ÓPTIMO (Baja huella)",
            "\x1b[1;32m🟢 ÓPTIMO (Baja huella)\x1b[0m",
        )
    } else {
        (
            "🟡 MODERADO (Huella media)",
            "\x1b[1;33m🟡 MODERADO (Huella media)\x1b[0m",
        )
    };

    let mut eco_tips: Vec<&'static str> = Vec::new();
    if metrics.opcodes_executed >= 1_000_000 {
        eco_tips.push(
            "Revisa si hay bucles anidados O(N²) reemplazables por algoritmos O(N log N) o búsqueda binaria.",
        );
    }
    if metrics.allocations_est > 10_000 {
        eco_tips.push(
            "Reutiliza vectores/estructuras existentes en lugar de recrearlos o concatenar dentro de bucles.",
        );
    }
    if metrics.opcodes_executed < 50_000 {
        eco_tips.push(
            "¡Excelente trabajo! Algoritmo liviano y eficiente con muy baja huella computacional.",
        );
    }
    if eco_tips.is_empty() {
        eco_tips.push(
            "Consumo equilibrado. Considera cortes tempranos en recorridos si procesas volúmenes mayores.",
        );
    }

    let energy_str = format_sci_value(energy_mj);
    let carbon_str = format_sci_value(carbon_ug);

    println!();
    if no_color {
        println!("┌──────────────────────────────────────────────────────────────────────┐");
        println!("│ 🌱 REPORTE EDUCATIVO GREEN SOFTWARE — YAGUARETÉ ECO-PROFILER         │");
        println!("├──────────────────────────────────────────────────────────────────────┤");
        println!("│ Semáforo Ecológico: {}", semaforo_plain);
        println!("├──────────────────────────────────────────────────────────────────────┤");
        println!("│ [Métricas Reales del Algoritmo]");
        println!("│   • Tiempo de ejecución:      {:.2} ms", elapsed_ms);
        println!("│   • Pasos de máquina virtual: {} instrucciones (opcodes)", metrics.opcodes_executed);
        println!(
            "│   • Memoria pico de pila:     {} ranuras | Reservas dinámicas: {}",
            metrics.peak_stack_slots, metrics.allocations_est
        );
        println!(
            "│   • Operaciones de disco:     {} lecturas / {} escrituras (con buffer)",
            metrics.file_reads, metrics.file_writes
        );
        println!("│");
        println!("│ [Estimación Educativa SCI — Green Software Foundation]");
        println!("│   • Energía estimada:         {} mJ (~15 W TDP CPU portátil)", energy_str);
        println!(
            "│   • Huella de carbono (SCI):  {} µg CO2eq (red: {:.1} gCO2/kWh)",
            carbon_str, grid_intensity
        );
        println!("│");
        println!("│ [Consejo Educativo (Eco-Tip)]");
        for tip in eco_tips {
            println!("│   💡 {}", tip);
        }
        println!("└──────────────────────────────────────────────────────────────────────┘");
    } else {
        println!("\x1b[38;2;16;185;129m┌──────────────────────────────────────────────────────────────────────┐\x1b[0m");
        println!("\x1b[38;2;16;185;129m│\x1b[0m \x1b[1;38;2;52;211;153m🌱 REPORTE EDUCATIVO GREEN SOFTWARE — YAGUARETÉ ECO-PROFILER\x1b[0m         \x1b[38;2;16;185;129m│\x1b[0m");
        println!("\x1b[38;2;16;185;129m├──────────────────────────────────────────────────────────────────────┤\x1b[0m");
        println!("\x1b[38;2;16;185;129m│\x1b[0m \x1b[1mSemáforo Ecológico:\x1b[0m {}", semaforo_ansi);
        println!("\x1b[38;2;16;185;129m├──────────────────────────────────────────────────────────────────────┤\x1b[0m");
        println!("\x1b[38;2;16;185;129m│\x1b[0m \x1b[1;36m[Métricas Reales del Algoritmo]\x1b[0m");
        println!("\x1b[38;2;16;185;129m│\x1b[0m   • Tiempo de ejecución:      \x1b[1m{:.2} ms\x1b[0m", elapsed_ms);
        println!(
            "\x1b[38;2;16;185;129m│\x1b[0m   • Pasos de máquina virtual: \x1b[1m{}\x1b[0m instrucciones (opcodes)",
            metrics.opcodes_executed
        );
        println!(
            "\x1b[38;2;16;185;129m│\x1b[0m   • Memoria pico de pila:     \x1b[1m{}\x1b[0m ranuras | Reservas dinámicas: \x1b[1m{}\x1b[0m",
            metrics.peak_stack_slots, metrics.allocations_est
        );
        println!(
            "\x1b[38;2;16;185;129m│\x1b[0m   • Operaciones de disco:     \x1b[1m{}\x1b[0m lecturas / \x1b[1m{}\x1b[0m escrituras (con buffer)",
            metrics.file_reads, metrics.file_writes
        );
        println!("\x1b[38;2;16;185;129m│\x1b[0m");
        println!("\x1b[38;2;16;185;129m│\x1b[0m \x1b[1;36m[Estimación Educativa SCI — Green Software Foundation]\x1b[0m");
        println!(
            "\x1b[38;2;16;185;129m│\x1b[0m   • Energía estimada:         \x1b[1;32m{} mJ\x1b[0m (~15 W TDP CPU portátil)",
            energy_str
        );
        println!(
            "\x1b[38;2;16;185;129m│\x1b[0m   • Huella de carbono (SCI):  \x1b[1;32m{} µg CO2eq\x1b[0m (red: {:.1} gCO2/kWh)",
            carbon_str, grid_intensity
        );
        println!("\x1b[38;2;16;185;129m│\x1b[0m");
        println!("\x1b[38;2;16;185;129m│\x1b[0m \x1b[1;36m[Consejo Educativo (Eco-Tip)]\x1b[0m");
        for tip in eco_tips {
            println!("\x1b[38;2;16;185;129m│\x1b[0m   💡 \x1b[33m{}\x1b[0m", tip);
        }
        println!("\x1b[38;2;16;185;129m└──────────────────────────────────────────────────────────────────────┘\x1b[0m");
    }
}

fn main() {
    #[cfg(windows)]
    let _ = colored::control::set_virtual_terminal(true);

    let cli = Cli::parse();

    if cli.version {
        print_welcome_banner(true);
        return;
    }

    // LSP y DAP usan stdout como canal de protocolo: no deben imprimir banner ni avisos.
    let is_lsp = matches!(cli.command, Some(Commands::LspCheck { .. }) | Some(Commands::Dap));
    if !is_lsp {
        print_welcome_banner(false);
    }

    let is_eco_run = cli.eco || matches!(cli.command, Some(Commands::Run { eco: true, .. }));

    // Aviso de nueva versión en segundo plano (no aplica a update/upgrade, LSP ni perfilado --eco).
    let skip_notice = is_lsp
        || is_eco_run
        || matches!(
            cli.command,
            Some(Commands::Update { .. }) | Some(Commands::Upgrade { .. })
        );
    let bg_check = if skip_notice {
        None
    } else {
        Some(updater::BackgroundCheck::start(VERSION))
    };
    let is_repl = matches!(cli.command, Some(Commands::Repl))
        || (cli.command.is_none() && cli.file.is_none());
    let bg_check = if is_repl {
        // En el REPL el aviso debe verse al iniciar, no al salir.
        if let Some(b) = bg_check {
            b.finish(std::time::Duration::from_millis(1500));
        }
        None
    } else {
        bg_check
    };

    match cli.command {
        Some(Commands::Dap) => {
            exit(dap::run_dap());
        }
        Some(Commands::Repl) => {
            repl::run_repl();
        }
        Some(Commands::Run {
            file,
            time,
            time_full,
            lenient,
            engine,
            eco,
        }) => {
            execute_run(file, time, time_full, lenient, engine, eco || cli.eco);
        }
        Some(Commands::Check { file, lenient }) => {
            println!("[CHECK] Verificando archivo: {} (lenient={}) ...", file.display(), lenient);
            match check_file(&file, lenient) {
                Ok(_) => {
                    if is_no_color() {
                        println!("[OK] Sin errores de sintaxis ni tipos detectados.");
                    } else {
                        println!("\x1b[32m[OK] Sin errores de sintaxis ni tipos detectados.\x1b[0m");
                    }
                }
                Err(err) => {
                    if is_no_color() {
                        eprintln!("{}", err);
                    } else {
                        eprintln!("\x1b[31m{}\x1b[0m", err);
                    }
                    exit(1);
                }
            }
        }
        Some(Commands::LspCheck { file, lenient, strict, json: _, stdin }) => {
            let is_lenient = if strict { false } else { lenient || true };
            let source = if stdin || file.as_ref().is_none_or(|p| p.to_string_lossy() == "-") {
                use std::io::Read;
                let mut buffer = String::new();
                let _ = std::io::stdin().read_to_string(&mut buffer);
                buffer
            } else {
                let p = file.as_ref().unwrap();
                match std::fs::read_to_string(p) {
                    Ok(s) => s,
                    Err(e) => {
                        let report = yaguarete_core::DiagnosticsReport {
                            diagnostics: vec![yaguarete_core::Diagnostic {
                                line: 0,
                                character: 0,
                                length: 1,
                                message: format!("Error leyendo archivo '{}': {}", p.display(), e),
                                severity: "error".to_string(),
                                source: "yaguarete-io".to_string(),
                            }],
                        };
                        println!("{}", report.to_json());
                        return;
                    }
                }
            };

            let report = yaguarete_core::check_diagnostics(&source, is_lenient);
            println!("{}", report.to_json());
        }
        Some(Commands::Update { check }) | Some(Commands::Upgrade { check }) => {
            let code = if check {
                updater::run_check(VERSION)
            } else {
                updater::run_update(VERSION)
            };
            if code != 0 {
                exit(code);
            }
        }
        None => {
            if let Some(file) = cli.file {
                execute_run(file, cli.time, cli.time_full, cli.lenient, cli.engine, cli.eco);
            } else {
                repl::run_repl();
            }
        }
    }

    if let Some(b) = bg_check {
        b.finish(std::time::Duration::from_millis(500));
    }
}

fn execute_run(
    file: PathBuf,
    time: Option<TimeMode>,
    time_full: bool,
    lenient: bool,
    engine: EngineMode,
    eco: bool,
) {
    println!("[RUN] Ejecutando archivo: {} (lenient={}) ...", file.display(), lenient);

    if eco && engine == EngineMode::Ast {
        if is_no_color() {
            println!(
                "[ECO] Nota: Para medir métricas exactas de bytecode, --eco utiliza la Máquina Virtual optimizada (ahorra ~5.7x energía frente a AST)."
            );
        } else {
            println!(
                "\x1b[33m[ECO] Nota: Para medir métricas exactas de bytecode, --eco utiliza la Máquina Virtual optimizada (ahorra ~5.7x energía frente a AST).\x1b[0m"
            );
        }
    }

    let start = Instant::now();
    let (res, eco_metrics) = if eco {
        match run_file_vm_eco(&file, lenient) {
            Ok(m) => (Ok(()), Some(m)),
            Err(e) => (Err(e), None),
        }
    } else {
        let r = match engine {
            EngineMode::Vm => run_file_vm_fast(&file, lenient),
            EngineMode::Ast => run_file(&file, lenient).map(|_| ()),
        };
        (r, None)
    };
    let elapsed = start.elapsed().as_secs_f64();

    match res {
        Ok(()) => {
            let is_full = time_full
                || matches!(time, Some(TimeMode::Full) | Some(TimeMode::Completo));
            let show_time = time.is_some() || time_full;

            if show_time {
                println!("\n{}", format_elapsed_time(elapsed, is_full));
            }
            if let Some(metrics) = eco_metrics {
                print_eco_report(elapsed, &metrics);
            }
        }
        Err(err) => {
            if is_no_color() {
                eprintln!("{}", err);
            } else {
                eprintln!("\x1b[31m{}\x1b[0m", err);
            }
            exit(1);
        }
    }
}
