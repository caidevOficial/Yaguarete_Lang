/**
 * GNU General Public License v3.0 or later (GPL-3.0-or-later)
 *
 * Copyright (c) 2026 [Facu Falcone](a.facundo.falcone@gmail.com) All rights reserved.
 *
 * This program is free software: you can redistribute it and/or modify
 * it under the terms of the GNU General Public License as published by
 * the Free Software Foundation, either version 3 of the License, or
 * (at your option) any later version.
 *
 * This program is distributed in the hope that it will be useful,
 * but WITHOUT ANY WARRANTY; without even the implied warranty of
 * MERCHANTABILITY or FITNESS FOR A PARTICULAR PURPOSE.  See the
 * GNU General Public License for more details.
 *
 * You should have received a copy of the GNU General Public License
 * along with this program.  If not, see <https://www.gnu.org/licenses/>.
 */

const vscode = require('vscode');
const cp = require('child_process');
const path = require('path');
const fs = require('fs');

/**
 * Encuentra el ejecutable de Python apropiado.
 */
function getPythonPath() {
    const config = vscode.workspace.getConfiguration('yaguarete');
    const configuredPath = config.get('pythonPath');
    if (configuredPath && configuredPath.trim().length > 0) {
        return configuredPath.trim();
    }
    return process.platform === 'win32' ? 'python' : 'python3';
}

let cachedYaguareteRunner = null;
let cachedDapSupported = null;

/**
 * Invalida la caché en memoria del ejecutable de YAGUARETÉ.
 */
function invalidateYaguareteRunnerCache() {
    cachedYaguareteRunner = null;
    cachedDapSupported = null;
}

/**
 * Ejecuta un proceso síncrono de sondeo evitando levantar un intérprete de comandos
 * (`shell: false`), usando `shell: true` únicamente como fallback ante `EINVAL` (.cmd/.bat).
 */
function spawnSyncDirect(executable, args, timeoutMs) {
    let res;
    try {
        res = cp.spawnSync(executable, args, {
            shell: false,
            windowsHide: true,
            timeout: timeoutMs
        });
    } catch (err) {
        if (err && err.code === 'EINVAL') {
            return cp.spawnSync(executable, args, {
                shell: true,
                windowsHide: true,
                timeout: timeoutMs
            });
        }
        throw err;
    }
    if (res && res.error && res.error.code === 'EINVAL') {
        res = cp.spawnSync(executable, args, {
            shell: true,
            windowsHide: true,
            timeout: timeoutMs
        });
    }
    return res;
}

/**
 * Obtiene el comando o ejecutable de YAGUARETÉ a utilizar (con caché en memoria).
 * Prioridad:
 * 1. Configuración explícita `yaguarete.cliPath`
 * 2. Binario local de release/debug en el workspace actual
 * 3. `yaguarete.exe` instalado en %LOCALAPPDATA%\Programs\Yaguarete\bin\yaguarete.exe (o rutas Unix)
 * 4. `yaguarete` disponible en PATH (invocación directa sin `shell: true`)
 * 5. Fallback a Python (`yaguarete.pythonPath` o `python`/`python3`)
 */
function getYaguareteRunner() {
    if (cachedYaguareteRunner) {
        return cachedYaguareteRunner;
    }

    const config = vscode.workspace.getConfiguration('yaguarete');
    const configuredCli = config.get('cliPath');
    if (configuredCli && configuredCli.trim().length > 0 && fs.existsSync(configuredCli.trim())) {
        cachedYaguareteRunner = { isCli: true, executable: configuredCli.trim() };
        return cachedYaguareteRunner;
    }

    // 1. Binario local de release o debug en el workspace actual
    if (vscode.workspace.workspaceFolders && vscode.workspace.workspaceFolders.length > 0) {
        const root = vscode.workspace.workspaceFolders[0].uri.fsPath;
        const candidateBins = process.platform === 'win32'
            ? [
                path.join(root, 'target', 'release', 'yaguarete.exe'),
                path.join(root, 'target', 'debug', 'yaguarete.exe')
            ]
            : [
                path.join(root, 'target', 'release', 'yaguarete'),
                path.join(root, 'target', 'debug', 'yaguarete')
            ];
        for (const candidate of candidateBins) {
            if (fs.existsSync(candidate)) {
                cachedYaguareteRunner = { isCli: true, executable: candidate };
                return cachedYaguareteRunner;
            }
        }
    }

    // 2. Instalación estándar en Windows
    if (process.platform === 'win32') {
        const localAppData = process.env.LOCALAPPDATA || path.join(process.env.USERPROFILE || '', 'AppData', 'Local');
        const defaultCli = path.join(localAppData, 'Programs', 'Yaguarete', 'bin', 'yaguarete.exe');
        if (fs.existsSync(defaultCli)) {
            cachedYaguareteRunner = { isCli: true, executable: defaultCli };
            return cachedYaguareteRunner;
        }
    } else {
        // 2b. Rutas estándar en Linux y macOS
        const unixCandidates = ['/usr/local/bin/yaguarete', '/usr/bin/yaguarete', path.join(process.env.HOME || '', '.local', 'bin', 'yaguarete')];
        for (const unixBin of unixCandidates) {
            if (fs.existsSync(unixBin)) {
                cachedYaguareteRunner = { isCli: true, executable: unixBin };
                return cachedYaguareteRunner;
            }
        }
    }

    // 3. Binario en PATH (invocación directa sin shell)
    try {
        const pathBin = process.platform === 'win32' ? 'yaguarete.exe' : 'yaguarete';
        const testRes = spawnSyncDirect(pathBin, ['--help'], 1000);
        const output = (testRes.stdout ? testRes.stdout.toString() : '') + (testRes.stderr ? testRes.stderr.toString() : '');
        if (testRes.status === 0 && !output.includes('YAGUARETE Stub Test Binary')) {
            cachedYaguareteRunner = { isCli: true, executable: pathBin };
            return cachedYaguareteRunner;
        }
    } catch (e) {}

    // 4. Fallback a Python si no se encuentra el binario nativo de Rust
    cachedYaguareteRunner = { isCli: false, executable: getPythonPath() };
    return cachedYaguareteRunner;
}

/**
 * Obtiene el directorio de trabajo del espacio de trabajo actual o del archivo.
 */
function getWorkingDirectory(document) {
    if (vscode.workspace.workspaceFolders && vscode.workspace.workspaceFolders.length > 0) {
        return vscode.workspace.workspaceFolders[0].uri.fsPath;
    }
    if (document && document.uri && document.uri.fsPath) {
        return path.dirname(document.uri.fsPath);
    }
    return process.cwd();
}

/**
 * Determina si una terminal activa o el entorno actual de VS Code está ejecutando PowerShell.
 * @param {vscode.Terminal} [terminal]
 * @returns {boolean}
 */
function isPowerShellTerminal(terminal) {
    if (process.platform !== 'win32') {
        return false;
    }

    if (terminal && terminal.name) {
        const name = terminal.name.toLowerCase();
        if (name.includes('pwsh') || name.includes('powershell')) {
            return true;
        }
        if (name.includes('cmd') || name.includes('command') || name.includes('bash') || name.includes('zsh') || name.includes('git')) {
            return false;
        }
    }

    if (terminal && terminal.creationOptions) {
        const shell = (terminal.creationOptions.shellPath || '').toLowerCase();
        if (shell.includes('pwsh') || shell.includes('powershell')) {
            return true;
        }
        if (shell.includes('cmd.exe') || shell.includes('bash') || shell.includes('zsh')) {
            return false;
        }
    }

    const envShell = (vscode.env.shell || '').toLowerCase();
    if (envShell.includes('pwsh') || envShell.includes('powershell')) {
        return true;
    }
    if (envShell.includes('cmd.exe') || envShell.includes('bash') || envShell.includes('zsh')) {
        return false;
    }

    // En Windows el terminal integrado predeterminado de VS Code es PowerShell
    return true;
}

/**
 * Genera la cadena de comando lista para enviarse a la terminal de VS Code,
 * asegurando compatibilidad con PowerShell (operador de invocación &) y CMD/Bash.
 *
 * @param {vscode.Terminal} terminal
 * @param {string} executable Ruta o nombre del ejecutable
 * @param {string[]} args Argumentos del comando
 * @returns {string}
 */
function buildTerminalCommand(terminal, executable, args) {
    const isPs = isPowerShellTerminal(terminal);
    const isWin = process.platform === 'win32';

    // En PowerShell o Windows, si el ejecutable contiene espacios o es ruta absoluta, se entrecomilla
    const needsQuotes = executable.includes(' ') || isWin;
    const exeFormatted = needsQuotes ? `"${executable}"` : executable;
    const prefix = isPs ? '& ' : '';

    const formattedArgs = args.map(arg => {
        if (arg.includes(' ') || arg.includes('\t') || arg.includes('\\') || arg.includes('/')) {
            return `"${arg}"`;
        }
        return arg;
    }).join(' ');

    return `${prefix}${exeFormatted} ${formattedArgs}`;
}

/**
 * @param {vscode.ExtensionContext} context
 */
function activate(context) {
    console.log('YAGUARETÉ Pseudocode Language Extension activada.');

    const diagnosticCollection = vscode.languages.createDiagnosticCollection('yaguarete');
    context.subscriptions.push(diagnosticCollection);

    const checkTimeouts = new Map();
    const activeCheckProcesses = new Map();
    const lastCheckedText = new Map();

    context.subscriptions.push({
        dispose() {
            for (const timer of checkTimeouts.values()) {
                clearTimeout(timer);
            }
            checkTimeouts.clear();
            for (const entry of activeCheckProcesses.values()) {
                entry.cancelled = true;
                try {
                    entry.proc.kill();
                } catch (_) {}
            }
            activeCheckProcesses.clear();
            lastCheckedText.clear();
        }
    });

    /**
     * Ejecuta lsp_check sobre el documento y publica diagnósticos.
     * Cancela procesos previos en vuelo para el mismo URI, evita relanzar si el texto
     * no cambió respecto al último chequeo exitoso e invoca el binario directamente (`shell: false`).
     */
    function updateDiagnostics(document) {
        if (!document || document.isClosed || (document.languageId !== 'yaguarete' && !document.fileName.endsWith('.yaguarete'))) {
            return;
        }

        const uriKey = document.uri.toString();
        const sourceText = document.getText();

        // Si ya hay un proceso lsp-check en vuelo para este URI:
        // - Si verifica exactamente el mismo texto, dejarlo terminar sin duplicar trabajo.
        // - Si el texto cambió, terminar el proceso anterior antes de lanzar el nuevo.
        const prevEntry = activeCheckProcesses.get(uriKey);
        if (prevEntry) {
            if (prevEntry.text === sourceText) {
                return;
            }
            prevEntry.cancelled = true;
            activeCheckProcesses.delete(uriKey);
            try {
                prevEntry.proc.kill();
            } catch (_) {}
        }

        // Deduplicación: si el contenido ya fue verificado con éxito, no lanzar otro subproceso
        if (lastCheckedText.get(uriKey) === sourceText) {
            return;
        }

        const runner = getYaguareteRunner();
        const workingDir = getWorkingDirectory(document);

        const env = Object.assign({}, process.env);
        // Asegurar que el directorio de trabajo esté en PYTHONPATH para importar pseudocode en modo fallback
        if (env.PYTHONPATH) {
            env.PYTHONPATH = workingDir + path.delimiter + env.PYTHONPATH;
        } else {
            env.PYTHONPATH = workingDir;
        }

        const args = runner.isCli ? ['lsp-check', '--lenient', '--stdin'] : ['-m', 'pseudocode.lsp_check', '--lenient'];

        function launchCheckProcess(useShell) {
            let proc;
            try {
                proc = cp.spawn(runner.executable, args, {
                    cwd: workingDir,
                    env: env,
                    shell: useShell,
                    windowsHide: true
                });
            } catch (syncErr) {
                if (!useShell && syncErr && syncErr.code === 'EINVAL') {
                    launchCheckProcess(true);
                    return;
                }
                invalidateYaguareteRunnerCache();
                console.warn('No se pudo invocar el verificador de YAGUARETÉ:', syncErr.message);
                return;
            }

            const entry = { proc, text: sourceText, cancelled: false };
            activeCheckProcesses.set(uriKey, entry);

            let stdoutData = '';
            let stderrData = '';

            proc.stdout.on('data', (data) => {
                if (!entry.cancelled) {
                    stdoutData += data.toString('utf-8');
                }
            });

            proc.stderr.on('data', (data) => {
                if (!entry.cancelled) {
                    stderrData += data.toString('utf-8');
                }
            });

            proc.on('close', () => {
                if (activeCheckProcesses.get(uriKey) === entry) {
                    activeCheckProcesses.delete(uriKey);
                }
                if (entry.cancelled || document.isClosed) {
                    return;
                }

                if (!stdoutData.trim()) {
                    if (stderrData.trim()) {
                        console.error('YAGUARETÉ linter stderr:', stderrData);
                    }
                    return;
                }

                try {
                    const parsed = JSON.parse(stdoutData);
                    const items = parsed.diagnostics || [];
                    const diagnostics = [];

                    for (const item of items) {
                        const line = Math.max(0, Math.min(item.line, Math.max(0, document.lineCount - 1)));
                        const lineText = line < document.lineCount ? document.lineAt(line).text : '';
                        let char = Math.max(0, item.character || 0);
                        if (char >= lineText.length && lineText.length > 0) {
                            char = Math.max(0, lineText.length - 1);
                        }

                        const length = Math.max(1, item.length || (lineText.length > char ? lineText.length - char : 1));
                        const endChar = Math.min(char + length, Math.max(char + 1, lineText.length));

                        const range = new vscode.Range(line, char, line, endChar);

                        let severity = vscode.DiagnosticSeverity.Error;
                        if (item.severity === 'warning') {
                            severity = vscode.DiagnosticSeverity.Warning;
                        } else if (item.severity === 'info') {
                            severity = vscode.DiagnosticSeverity.Information;
                        } else if (item.severity === 'hint') {
                            severity = vscode.DiagnosticSeverity.Hint;
                        }

                        const diag = new vscode.Diagnostic(range, item.message, severity);
                        diag.source = 'YAGUARETÉ (' + (item.source || 'linter') + ')';
                        diagnostics.push(diag);
                    }

                    diagnosticCollection.set(document.uri, diagnostics);
                    lastCheckedText.set(uriKey, sourceText);
                } catch (err) {
                    console.error('Error parseando JSON de YAGUARETÉ diagnostics:', err, stdoutData);
                }
            });

            proc.on('error', (err) => {
                if (activeCheckProcesses.get(uriKey) === entry) {
                    activeCheckProcesses.delete(uriKey);
                }
                if (entry.cancelled) {
                    return;
                }
                if (!useShell && err && err.code === 'EINVAL') {
                    entry.cancelled = true;
                    launchCheckProcess(true);
                    return;
                }
                invalidateYaguareteRunnerCache();
                console.warn('No se pudo invocar el verificador de YAGUARETÉ:', err.message);
            });

            // Enviar contenido actual del editor vía stdin
            try {
                if (proc.stdin) {
                    proc.stdin.on('error', () => {
                        // Ignorar errores de pipe roto si el proceso fue cancelado o terminó rápido
                    });
                    proc.stdin.write(sourceText, 'utf-8');
                    proc.stdin.end();
                }
            } catch (e) {
                // Ignorar errores de pipe roto si el proceso terminó rápido
            }
        }

        launchCheckProcess(false);
    }

    // Invalidación automática de caché cuando cambia la configuración o las carpetas del workspace
    context.subscriptions.push(
        vscode.workspace.onDidChangeConfiguration((event) => {
            if (event.affectsConfiguration('yaguarete')) {
                invalidateYaguareteRunnerCache();
                lastCheckedText.clear();
                vscode.window.visibleTextEditors.forEach((editor) => {
                    if (editor && editor.document) {
                        updateDiagnostics(editor.document);
                    }
                });
            }
        })
    );

    context.subscriptions.push(
        vscode.workspace.onDidChangeWorkspaceFolders(() => {
            invalidateYaguareteRunnerCache();
        })
    );

    // Suscripciones de eventos para diagnósticos en tiempo real
    context.subscriptions.push(
        vscode.workspace.onDidChangeTextDocument((event) => {
            if (event.document.languageId === 'yaguarete' || event.document.fileName.endsWith('.yaguarete')) {
                const uriKey = event.document.uri.toString();
                const prevTimer = checkTimeouts.get(uriKey);
                if (prevTimer) {
                    clearTimeout(prevTimer);
                }
                const timer = setTimeout(() => {
                    checkTimeouts.delete(uriKey);
                    updateDiagnostics(event.document);
                }, 250);
                checkTimeouts.set(uriKey, timer);
            }
        })
    );

    function ensureYaguareteLanguage(doc) {
        if (doc && doc.fileName && doc.fileName.endsWith('.yaguarete') && doc.languageId !== 'yaguarete') {
            try {
                vscode.languages.setTextDocumentLanguage(doc, 'yaguarete').then(() => {}, () => {});
            } catch (e) {}
        }
    }

    context.subscriptions.push(
        vscode.workspace.onDidOpenTextDocument((doc) => {
            ensureYaguareteLanguage(doc);
            updateDiagnostics(doc);
        })
    );

    context.subscriptions.push(
        vscode.window.onDidChangeActiveTextEditor((editor) => {
            if (editor && editor.document) {
                ensureYaguareteLanguage(editor.document);
            }
        })
    );

    context.subscriptions.push(
        vscode.workspace.onDidSaveTextDocument((doc) => {
            ensureYaguareteLanguage(doc);
            const uriKey = doc.uri.toString();
            const pendingTimer = checkTimeouts.get(uriKey);
            if (pendingTimer) {
                clearTimeout(pendingTimer);
                checkTimeouts.delete(uriKey);
            }
            updateDiagnostics(doc);
        })
    );

    context.subscriptions.push(
        vscode.workspace.onDidCloseTextDocument((doc) => {
            const uriKey = doc.uri.toString();
            const pendingTimer = checkTimeouts.get(uriKey);
            if (pendingTimer) {
                clearTimeout(pendingTimer);
                checkTimeouts.delete(uriKey);
            }
            const activeEntry = activeCheckProcesses.get(uriKey);
            if (activeEntry) {
                activeEntry.cancelled = true;
                activeCheckProcesses.delete(uriKey);
                try {
                    activeEntry.proc.kill();
                } catch (_) {}
            }
            lastCheckedText.delete(uriKey);
            diagnosticCollection.delete(doc.uri);
        })
    );

    // Revisar documentos visibles al iniciar
    vscode.window.visibleTextEditors.forEach((editor) => {
        if (editor && editor.document) {
            ensureYaguareteLanguage(editor.document);
            updateDiagnostics(editor.document);
        }
    });

    const YAGUARETE_SELECTOR = [
        { language: 'yaguarete' },
        { pattern: '**/*.yaguarete' },
        { scheme: 'file', language: 'yaguarete' },
        { scheme: 'file', pattern: '**/*.yaguarete' },
        { scheme: 'untitled', language: 'yaguarete' }
    ];

    // -------------------------------------------------------------
    // Utilidades de Análisis de Símbolos, Estructuras y Alcance
    // -------------------------------------------------------------
    const TYPE_KEYWORDS = 'ENTERO|FLOTANTE|REAL|CADENA|CARACTER|BOOLEANO|ARCHIVO|NULO';
    const FN_HEADER_RE = /^\s*(FUNCION|PROCEDIMIENTO)\s+([A-Za-z_][A-Za-z0-9_]*)\s*\(([^)]*)\)\s*(?::\s*([A-Za-z_][A-Za-z0-9_]*(?:\s*\[\s*\])*))?/i;
    const FN_END_RE = /^\s*FIN\s+(?:FUNCION|PROCEDIMIENTO)\b/i;
    const STRUCT_HEADER_RE = /^\s*Estructura\s+([A-Za-z_][A-Za-z0-9_]*)\s*:?/i;
    const STRUCT_END_RE = /^\s*FIN\s*(?:_|\s+)?(?:ESTRUCTURA|STRUCT)\b/i;

    function escapeRegex(string) {
        return string.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
    }

    /** Devuelve los comentarios `//` contiguos que preceden a una línea (documentación). */
    function getLeadingComment(doc, lineNo) {
        const lines = [];
        for (let i = lineNo - 1; i >= 0; i--) {
            const m = doc.lineAt(i).text.match(/^\s*\/\/\s?(.*)$/);
            if (!m) break;
            lines.unshift(m[1]);
        }
        return lines.join('\n');
    }

    /**
     * Parsea una línea de declaración de campo dentro de una ESTRUCTURA.
     * Soporta:
     *   CADENA nombre
     *   ENTERO edad = 0
     *   Nodo proximo_nodo
     *   REAL notas[10] // comentario
     */
    function parseStructFieldLine(lineText) {
        if (!lineText || /^\s*\/\//.test(lineText)) return null;
        const m = lineText.match(/^\s*([A-Za-z_][A-Za-z0-9_]*((?:\s*\[[^\]]*\])*))\s+([A-Za-z_][A-Za-z0-9_]*)((?:\s*\[[^\]]*\])*)\s*(?:=\s*[^/]+)?(?:\s*\/\/\s*(.*))?$/);
        if (!m) return null;
        const baseType = m[1].replace(/\[[^\]]*\]/g, '').trim();
        const dims = (m[1].match(/\[/g) || []).length + (m[4].match(/\[/g) || []).length;
        return {
            type: baseType + '[]'.repeat(dims),
            baseType: baseType,
            name: m[3],
            dims: dims,
            doc: m[5] ? m[5].trim() : '',
            raw: lineText.trim()
        };
    }

    /** Busca la definición de una Estructura por nombre en un documento. */
    function findStructInDocument(doc, name) {
        if (!doc || !name) return null;
        const nameLower = name.toLowerCase();
        for (let i = 0; i < doc.lineCount; i++) {
            const m = doc.lineAt(i).text.match(STRUCT_HEADER_RE);
            if (m && m[1].toLowerCase() === nameLower) {
                const fields = [];
                const parsedFields = [];
                for (let j = i + 1; j < doc.lineCount; j++) {
                    const lineText = doc.lineAt(j).text.trim();
                    if (STRUCT_END_RE.test(lineText)) break;
                    if (lineText && !lineText.startsWith('//')) {
                        fields.push(lineText);
                        const pf = parseStructFieldLine(lineText);
                        if (pf) parsedFields.push(pf);
                    }
                }
                return {
                    doc,
                    line: i,
                    name: m[1],
                    fields,
                    parsedFields,
                    comment: getLeadingComment(doc, i)
                };
            }
        }
        return null;
    }

    /** Busca una estructura en el documento actual o en los documentos abiertos del workspace. */
    function findStructAnywhere(doc, name) {
        if (!name) return null;
        let s = findStructInDocument(doc, name);
        if (s) return s;
        if (vscode.workspace && vscode.workspace.textDocuments) {
            for (const otherDoc of vscode.workspace.textDocuments) {
                if (otherDoc !== doc && (otherDoc.languageId === 'yaguarete' || (otherDoc.fileName && otherDoc.fileName.endsWith('.yaguarete')))) {
                    s = findStructInDocument(otherDoc, name);
                    if (s) return s;
                }
            }
        }
        return null;
    }

    /** Recolecta todas las estructuras definidas en el documento. */
    function getAllStructs(doc) {
        const structs = new Map();
        if (!doc) return structs;
        for (let i = 0; i < doc.lineCount; i++) {
            const m = doc.lineAt(i).text.match(STRUCT_HEADER_RE);
            if (m) {
                const s = findStructInDocument(doc, m[1]);
                if (s) structs.set(s.name.toLowerCase(), s);
            }
        }
        return structs;
    }

    /**
     * Indica si la posición está dentro de un comentario o de una cadena de texto,
     * recorriendo el documento desde el inicio (soporta """...""", slash-asterisco, // y "..." / '...').
     */
    function isInCommentOrString(document, position) {
        const text = document.getText();
        const target = document.offsetAt(position);
        let i = 0;
        while (i < target) {
            const two = text.substr(i, 2);
            const three = text.substr(i, 3);
            if (three === '"""') {
                const end = text.indexOf('"""', i + 3);
                if (end === -1 || end + 3 > target) return true;
                i = end + 3;
            } else if (two === '/*') {
                const end = text.indexOf('*/', i + 2);
                if (end === -1 || end + 2 > target) return true;
                i = end + 2;
            } else if (two === '//') {
                let end = text.indexOf('\n', i);
                if (end === -1) end = text.length;
                if (end > target) return true;
                i = end;
            } else if (text[i] === '#') {
                let end = text.indexOf('\n', i);
                if (end === -1) end = text.length;
                if (end > target) return true;
                i = end;
            } else if (text[i] === '"' || text[i] === "'") {
                const quote = text[i];
                let j = i + 1;
                while (j < text.length && text[j] !== quote && text[j] !== '\n') {
                    if (text[j] === '\\') j++;
                    j++;
                }
                if (j >= target) return true;
                i = j + 1;
            } else {
                i++;
            }
        }
        return false;
    }

    /** Busca la definición de una FUNCION/PROCEDIMIENTO por nombre en un documento. */
    function findFunctionInDocument(doc, name) {
        if (!doc || !name) return null;
        const nameLower = name.toLowerCase();
        for (let i = 0; i < doc.lineCount; i++) {
            const m = doc.lineAt(i).text.match(FN_HEADER_RE);
            if (m && m[2].toLowerCase() === nameLower) {
                return {
                    doc,
                    line: i,
                    kind: m[1].toUpperCase(),
                    name: m[2],
                    params: m[3].trim(),
                    returnType: (m[4] || '').replace(/\s+/g, ''),
                    comment: getLeadingComment(doc, i)
                };
            }
        }
        return null;
    }

    /** Recolecta todas las funciones y procedimientos definidos en un documento. */
    function getAllFunctionsInDocument(doc) {
        const list = [];
        if (!doc) return list;
        for (let i = 0; i < doc.lineCount; i++) {
            const lineText = doc.lineAt(i).text;
            const m = lineText.match(FN_HEADER_RE);
            if (m) {
                list.push({
                    doc,
                    line: i,
                    kind: m[1].toUpperCase(),
                    name: m[2],
                    params: m[3].trim(),
                    returnType: (m[4] || '').replace(/\s+/g, ''),
                    comment: getLeadingComment(doc, i)
                });
            }
        }
        return list;
    }

    /** Recolecta funciones y procedimientos tanto del documento actual como de los documentos abiertos en el workspace. */
    function getAllWorkspaceFunctions(currentDoc) {
        const fnMap = new Map();
        if (vscode.workspace && vscode.workspace.textDocuments) {
            for (const doc of vscode.workspace.textDocuments) {
                if (doc !== currentDoc && (doc.languageId === 'yaguarete' || (doc.fileName && doc.fileName.endsWith('.yaguarete')))) {
                    const fns = getAllFunctionsInDocument(doc);
                    for (const fn of fns) {
                        fnMap.set(fn.name.toLowerCase(), fn);
                    }
                }
            }
        }
        if (currentDoc) {
            const currentFns = getAllFunctionsInDocument(currentDoc);
            for (const fn of currentFns) {
                fnMap.set(fn.name.toLowerCase(), fn);
            }
        }
        return Array.from(fnMap.values());
    }

    /** Recolecta variables y parámetros visibles en el ámbito actual hasta la línea especificada. */
    function getVariablesInScope(doc, fromLine) {
        const vars = new Map();
        if (!doc) return [];

        const structNames = [];
        for (let k = 0; k < doc.lineCount; k++) {
            const sm = doc.lineAt(k).text.match(STRUCT_HEADER_RE);
            if (sm) structNames.push(escapeRegex(sm[1]));
        }
        const allTypes = structNames.length > 0 ? `${TYPE_KEYWORDS}|${structNames.join('|')}` : `${TYPE_KEYWORDS}|[A-Za-z_][A-Za-z0-9_]*`;

        const varDeclRegex = new RegExp(`^\\s*(${allTypes})\\s+([A-Za-z_][A-Za-z0-9_]*((?:\\s*\\[[^\\]]*\\])*))\\s*(?:=.*)?$`, 'i');

        let depth = 0;
        const safeFrom = Math.min(Math.max(0, fromLine), Math.max(0, doc.lineCount - 1));
        for (let i = safeFrom; i >= 0; i--) {
            const text = doc.lineAt(i).text;
            if (/^\s*\/\//.test(text)) continue;

            if (i !== fromLine && FN_END_RE.test(text)) {
                depth++;
                continue;
            }

            const header = text.match(FN_HEADER_RE);
            if (header) {
                if (depth > 0) {
                    depth--;
                    continue;
                }
                const rawParams = header[3];
                const pList = rawParams.split(',');
                for (const p of pList) {
                    const pTrim = p.trim();
                    const m1 = pTrim.match(/^([A-Za-z_][A-Za-z0-9_]*)((?:\s*\[[^\\]]*\\])*)\s*:\s*([A-Za-z_][A-Za-z0-9_]*)$/);
                    if (m1) {
                        const pName = m1[1];
                        const pDims = (m1[2].match(/\[/g) || []).length;
                        const pType = m1[3] + '[]'.repeat(pDims);
                        if (!vars.has(pName.toLowerCase())) {
                            vars.set(pName.toLowerCase(), { kind: 'parámetro', name: pName, type: pType, line: i });
                        }
                    } else {
                        const m2 = pTrim.match(/^([A-Za-z_][A-Za-z0-9_]*)\s+([A-Za-z_][A-Za-z0-9_]*)((?:\s*\[[^\\]]*\\])*)$/);
                        if (m2) {
                            const pType = m2[1];
                            const pName = m2[2];
                            const pDims = (m2[3].match(/\[/g) || []).length;
                            if (!vars.has(pName.toLowerCase())) {
                                vars.set(pName.toLowerCase(), { kind: 'parámetro', name: pName, type: pType + '[]'.repeat(pDims), line: i });
                            }
                        }
                    }
                }
                continue;
            }

            if (depth > 0) continue;

            const paraMatch = text.match(/PARA\s*\(\s*([A-Za-z_][A-Za-z0-9_]*)\s+([A-Za-z_][A-Za-z0-9_]*)\s*=/i);
            if (paraMatch) {
                const vType = paraMatch[1];
                const vName = paraMatch[2];
                if (!vars.has(vName.toLowerCase())) {
                    vars.set(vName.toLowerCase(), { kind: 'variable', name: vName, type: vType, line: i });
                }
            }

            const vm = text.match(varDeclRegex);
            if (vm) {
                const vType = vm[1];
                const vName = vm[2].replace(/\[[^\]]*\]/g, '').trim();
                const vDims = (vm[2].match(/\[/g) || []).length;
                if (!vars.has(vName.toLowerCase())) {
                    vars.set(vName.toLowerCase(), { kind: 'variable', name: vName, type: vType + '[]'.repeat(vDims), line: i });
                }
            }
        }
        return Array.from(vars.values());
    }

    /**
     * Busca la declaración de una variable o parámetro respetando el alcance:
     * hacia arriba desde la línea actual, saltando cuerpos de otras funciones.
     */
    function findVariableDeclaration(doc, name, fromLine) {
        if (!doc || !name) return null;
        const esc = escapeRegex(name);

        const structNames = [];
        for (let k = 0; k < doc.lineCount; k++) {
            const sm = doc.lineAt(k).text.match(STRUCT_HEADER_RE);
            if (sm) structNames.push(escapeRegex(sm[1]));
        }
        const allTypes = structNames.length > 0 ? `${TYPE_KEYWORDS}|${structNames.join('|')}` : `${TYPE_KEYWORDS}|[A-Za-z_][A-Za-z0-9_]*`;

        const varRe = new RegExp(`\\b(${allTypes})\\s+${esc}\\b((?:\\s*\\[[^\\]]*\\])*)`, 'i');
        const paramRe = new RegExp(`^${esc}((?:\\s*\\[[^\\]]*\\])*)\\s*:\\s*([A-Za-z_][A-Za-z0-9_]*)$`, 'i');
        const paramReAlt = new RegExp(`^([A-Za-z_][A-Za-z0-9_]*)\\s+${esc}((?:\\s*\\[[^\\]]*\\])*)$`, 'i');
        let depth = 0;

        for (let i = fromLine; i >= 0; i--) {
            const text = doc.lineAt(i).text;
            if (/^\s*\/\//.test(text)) continue;

            if (i !== fromLine && FN_END_RE.test(text)) {
                depth++;
                continue;
            }

            const header = text.match(FN_HEADER_RE);
            if (header) {
                if (depth > 0) {
                    depth--;
                    continue;
                }
                const params = header[3].split(',');
                for (const p of params) {
                    const pTrim = p.trim();
                    const pm = pTrim.match(paramRe);
                    if (pm) {
                        const dims = (pm[1].match(/\[/g) || []).length;
                        return { kind: 'parámetro', type: pm[2] + '[]'.repeat(dims), name, line: i };
                    }
                    const pm2 = pTrim.match(paramReAlt);
                    if (pm2) {
                        const dims = (pm2[1].match(/\[/g) || []).length;
                        return { kind: 'parámetro', type: pm2[1] + '[]'.repeat(dims), name, line: i };
                    }
                }
                continue;
            }

            if (depth > 0) continue;

            const vm = text.match(varRe);
            if (vm) {
                const dims = (vm[2].match(/\[/g) || []).length;
                return { kind: 'variable', type: vm[1] + '[]'.repeat(dims), name, line: i };
            }
        }
        return null;
    }

    /**
     * Resuelve el tipo de dato de una expresión (soporta accesos encadenados e indexación,
     * ej: "pepe", "file", "actual.proximo_nodo", "estante[0]").
     */
    function resolveExpressionType(doc, exprString, fromLine) {
        if (!exprString || typeof exprString !== 'string') return null;
        const segments = exprString.split('.');
        if (segments.length === 0) return null;

        const firstSegment = segments[0].trim();
        const firstBase = firstSegment.replace(/\[[^\]]*\]/g, '').trim();
        const firstDims = (firstSegment.match(/\[/g) || []).length;

        let decl = findVariableDeclaration(doc, firstBase, fromLine);
        let currType = null;

        if (decl && decl.type) {
            currType = decl.type;
        } else {
            const directStruct = findStructAnywhere(doc, firstBase);
            if (directStruct) {
                currType = directStruct.name;
            } else if (/^file\b/i.test(firstBase) || /^archivo\b/i.test(firstBase)) {
                currType = 'ARCHIVO';
            }
        }

        if (!currType) return null;

        for (let d = 0; d < firstDims; d++) {
            if (currType.endsWith('[]')) {
                currType = currType.slice(0, -2);
            }
        }

        for (let i = 1; i < segments.length; i++) {
            const seg = segments[i].trim();
            const memberName = seg.replace(/\[[^\]]*\]/g, '').trim();
            const memberDims = (seg.match(/\[/g) || []).length;

            const st = findStructAnywhere(doc, currType);
            if (!st || !st.parsedFields) return null;

            const field = st.parsedFields.find(f => f.name.toLowerCase() === memberName.toLowerCase());
            if (!field) return null;

            currType = field.type;
            for (let d = 0; d < memberDims; d++) {
                if (currType.endsWith('[]')) {
                    currType = currType.slice(0, -2);
                }
            }
        }

        return currType;
    }

    // -------------------------------------------------------------
    // Autocompletado Inteligente (CompletionItemProvider)
    // -------------------------------------------------------------
    const completionProvider = vscode.languages.registerCompletionItemProvider(YAGUARETE_SELECTOR, {
        provideCompletionItems(document, position, token, context) {
            try {
                if (isInCommentOrString(document, position)) {
                    return null;
                }

            const linePrefix = document.lineAt(position).text.substr(0, position.character);

            // Verificar si el usuario está accediendo a un miembro mediante un punto (ej: pepe., file., actual.proximo_nodo.)
            const memberMatch = linePrefix.match(/([A-Za-z_][A-Za-z0-9_]*(?:\[[^\]]*\])?(?:\.[A-Za-z_][A-Za-z0-9_]*(?:\[[^\]]*\])?)*)\s*\.\s*([A-Za-z0-9_]*)$/);

            if (memberMatch) {
                const targetExpr = memberMatch[1].trim();
                const resolvedType = resolveExpressionType(document, targetExpr, position.line);
                const allStructs = getAllStructs(document);
                const memberItems = [];

                // Caso 1: El objeto es de tipo ARCHIVO (o variable de archivo)
                if (resolvedType && resolvedType.toUpperCase() === 'ARCHIVO') {
                    // LEER_LINEA()
                    const leerItem = new vscode.CompletionItem('LEER_LINEA', vscode.CompletionItemKind.Method);
                    leerItem.insertText = new vscode.SnippetString('LEER_LINEA()');
                    leerItem.detail = '(método) LEER_LINEA(): CADENA';
                    leerItem.documentation = new vscode.MarkdownString('Lee y retorna la siguiente línea de texto del archivo.');
                    leerItem.sortText = '0_LEER_LINEA';
                    memberItems.push(leerItem);

                    // ESCRIBIR_LINEA(texto)
                    const escribirItem = new vscode.CompletionItem('ESCRIBIR_LINEA', vscode.CompletionItemKind.Method);
                    escribirItem.insertText = new vscode.SnippetString('ESCRIBIR_LINEA(${1:texto})');
                    escribirItem.detail = '(método) ESCRIBIR_LINEA(texto: CADENA)';
                    escribirItem.documentation = new vscode.MarkdownString('Escribe una línea de texto en el archivo.');
                    escribirItem.sortText = '1_ESCRIBIR_LINEA';
                    memberItems.push(escribirItem);

                    // CERRAR_ARCHIVO()
                    const cerrarItem = new vscode.CompletionItem('CERRAR_ARCHIVO', vscode.CompletionItemKind.Method);
                    cerrarItem.insertText = new vscode.SnippetString('CERRAR_ARCHIVO()');
                    cerrarItem.detail = '(método) CERRAR_ARCHIVO()';
                    cerrarItem.documentation = new vscode.MarkdownString('Cierra el archivo liberando su descriptor en el sistema operativo.');
                    cerrarItem.sortText = '2_CERRAR_ARCHIVO';
                    memberItems.push(cerrarItem);

                    // findearchivo
                    const finItem = new vscode.CompletionItem('findearchivo', vscode.CompletionItemKind.Property);
                    finItem.detail = '(propiedad) findearchivo: BOOLEANO';
                    finItem.documentation = new vscode.MarkdownString('Retorna `VERDADERO` si se alcanzó el fin del archivo.');
                    finItem.sortText = '3_findearchivo';
                    memberItems.push(finItem);

                    return memberItems;
                }

                // Caso 2: El tipo resuelto es una ESTRUCTURA definida por el usuario
                const structObj = resolvedType ? findStructAnywhere(document, resolvedType) : null;
                if (structObj && structObj.parsedFields && structObj.parsedFields.length > 0) {
                    structObj.parsedFields.forEach(f => {
                        const fItem = new vscode.CompletionItem(f.name, vscode.CompletionItemKind.Field);
                        fItem.detail = `(campo) ${f.type} ${structObj.name}.${f.name}`;
                        let docMd = `### Campo de Estructura \`${structObj.name}\`\n\n- **Nombre:** \`${f.name}\`\n- **Tipo:** \`${f.type}\``;
                        if (f.doc) {
                            docMd += `\n- **Descripción:** ${f.doc}`;
                        }
                        fItem.documentation = new vscode.MarkdownString(docMd);
                        fItem.sortText = '0_' + f.name;
                        memberItems.push(fItem);
                    });
                    return memberItems;
                }

                // Caso 3: Es un vector, matriz o CADENA -> propiedad .largo
                if (resolvedType && (resolvedType.includes('[]') || resolvedType.toUpperCase() === 'CADENA')) {
                    const largoItem = new vscode.CompletionItem('largo', vscode.CompletionItemKind.Property);
                    largoItem.detail = '(propiedad) largo: ENTERO';
                    largoItem.documentation = new vscode.MarkdownString('Retorna la cantidad de elementos del vector, filas de la matriz o longitud de la cadena.');
                    largoItem.sortText = '0_largo';
                    memberItems.push(largoItem);
                    return memberItems;
                }

                // Caso 4: Tipo no determinado con certeza (fallback inteligente)
                // Ofrecemos los atributos de las estructuras definidas en el documento
                allStructs.forEach(st => {
                    if (st.parsedFields) {
                        st.parsedFields.forEach(f => {
                            const fItem = new vscode.CompletionItem(f.name, vscode.CompletionItemKind.Field);
                            fItem.detail = `(campo) ${f.type} ${st.name}.${f.name}`;
                            fItem.documentation = new vscode.MarkdownString(`### Campo de Estructura \`${st.name}\`\n\n- **Tipo:** \`${f.type}\``);
                            fItem.sortText = '1_' + st.name + '_' + f.name;
                            memberItems.push(fItem);
                        });
                    }
                });

                // Métodos de archivo como fallback
                const fallbackLeer = new vscode.CompletionItem('LEER_LINEA', vscode.CompletionItemKind.Method);
                fallbackLeer.insertText = new vscode.SnippetString('LEER_LINEA()');
                fallbackLeer.detail = '(método) LEER_LINEA(): CADENA (ARCHIVO)';
                fallbackLeer.sortText = '2_LEER_LINEA';
                memberItems.push(fallbackLeer);

                const fallbackEscribir = new vscode.CompletionItem('ESCRIBIR_LINEA', vscode.CompletionItemKind.Method);
                fallbackEscribir.insertText = new vscode.SnippetString('ESCRIBIR_LINEA(${1:texto})');
                fallbackEscribir.detail = '(método) ESCRIBIR_LINEA(texto) (ARCHIVO)';
                fallbackEscribir.sortText = '2_ESCRIBIR_LINEA';
                memberItems.push(fallbackEscribir);

                const fallbackCerrar = new vscode.CompletionItem('CERRAR_ARCHIVO', vscode.CompletionItemKind.Method);
                fallbackCerrar.insertText = new vscode.SnippetString('CERRAR_ARCHIVO()');
                fallbackCerrar.detail = '(método) CERRAR_ARCHIVO() (ARCHIVO)';
                fallbackCerrar.sortText = '2_CERRAR_ARCHIVO';
                memberItems.push(fallbackCerrar);

                const fallbackFin = new vscode.CompletionItem('findearchivo', vscode.CompletionItemKind.Property);
                fallbackFin.detail = '(propiedad) findearchivo: BOOLEANO (ARCHIVO)';
                fallbackFin.sortText = '2_findearchivo';
                memberItems.push(fallbackFin);

                const fallbackLargo = new vscode.CompletionItem('largo', vscode.CompletionItemKind.Property);
                fallbackLargo.detail = '(propiedad) largo: ENTERO (Vector / Matriz / Cadena)';
                fallbackLargo.sortText = '3_largo';
                memberItems.push(fallbackLargo);

                return memberItems;
            }

            const items = [];

            // 1. Funciones y procedimientos definidos por el usuario (Prioridad máxima '0_')
            const allFunctions = getAllWorkspaceFunctions(document);
            allFunctions.forEach(fn => {
                const fnItem = new vscode.CompletionItem(fn.name, fn.kind === 'PROCEDIMIENTO' ? vscode.CompletionItemKind.Method : vscode.CompletionItemKind.Function);
                fnItem.insertText = fn.name;
                fnItem.filterText = fn.name;
                const retSuffix = fn.returnType ? `: ${fn.returnType}` : '';
                fnItem.detail = `(${fn.params})${retSuffix}`;
                let docMd = `\`\`\`yaguarete\n${fn.kind} ${fn.name}(${fn.params})${retSuffix}\n\`\`\``;
                docMd += `\n\n*${fn.kind === 'FUNCION' ? 'Función' : 'Procedimiento'}* definida en la línea ${fn.line + 1}`;
                if (fn.doc && fn.doc !== document && fn.doc.fileName) {
                    docMd += ` de \`${path.basename(fn.doc.fileName)}\``;
                }
                if (fn.comment) {
                    docMd += `\n\n${fn.comment}`;
                }
                fnItem.documentation = new vscode.MarkdownString(docMd);
                fnItem.sortText = '0_' + fn.name;
                items.push(fnItem);
            });

            // 2. Variables y parámetros visibles en ámbito ('1_')
            const inScopeVars = getVariablesInScope(document, position.line);
            inScopeVars.forEach(v => {
                const varItem = new vscode.CompletionItem(v.name, vscode.CompletionItemKind.Variable);
                varItem.insertText = v.name;
                varItem.filterText = v.name;
                varItem.detail = `(${v.kind}) ${v.type} ${v.name}`;
                varItem.documentation = new vscode.MarkdownString(`\`\`\`yaguarete\n(${v.kind}) ${v.type} ${v.name}\n\`\`\`\n\nDeclarado en la línea ${v.line + 1}`);
                varItem.sortText = '1_' + v.name;
                items.push(varItem);
            });

            // 3. Estructuras definidas en el documento como tipos sugeridos ('2_')
            const docStructs = getAllStructs(document);
            docStructs.forEach(st => {
                const item = new vscode.CompletionItem(st.name, vscode.CompletionItemKind.Struct);
                item.detail = `Estructura personalizada '${st.name}'`;
                item.documentation = new vscode.MarkdownString(`### Estructura \`${st.name}\`\n\n${st.fields.map(f => `- \`${f}\``).join('\n')}`);
                item.sortText = '2_' + st.name;
                items.push(item);
            });

            // Snippet de Estructura
            const structSnippet = new vscode.CompletionItem('ESTRUCTURA', vscode.CompletionItemKind.Struct);
            structSnippet.insertText = new vscode.SnippetString('ESTRUCTURA ${1:Nombre}:\n    ${2:CADENA campo1}\nFIN ESTRUCTURA');
            structSnippet.detail = 'Definición de Estructura';
            structSnippet.documentation = new vscode.MarkdownString('Define una estructura de datos personalizada con campos fuertemente tipados.');
            structSnippet.sortText = '2_ESTRUCTURA_SNIPPET';
            items.push(structSnippet);

            // 4. Funciones incorporadas (Built-ins, '3_')
            const builtins = [
                {
                    name: 'MOSTRAR',
                    kind: vscode.CompletionItemKind.Function,
                    snippet: 'MOSTRAR ${1:expresion}',
                    detail: 'MOSTRAR ...',
                    doc: 'Imprime una o más expresiones por consola.'
                },
                {
                    name: 'IMPRIMIR',
                    kind: vscode.CompletionItemKind.Function,
                    snippet: 'IMPRIMIR(${1:expresion})',
                    detail: 'IMPRIMIR(expresion)',
                    doc: 'Imprime una o más expresiones por consola.'
                },
                {
                    name: "LEER",
                    kind: vscode.CompletionItemKind.Function,
                    snippet: "LEER(${1:mensaje})",
                    detail: "LEER(mensaje?: CADENA): BOOLEANO | ENTERO | REAL | CADENA",
                    doc: "Lee una línea del teclado y la autoparsea: `BOOLEANO` si es VERDADERO/FALSO/TRUE/FALSE, `ENTERO` si es entero, `REAL` si es decimal, si no `CADENA`. El mensaje opcional se imprime sin salto de línea. No disponible en el depurador DAP."
                },
                {
                    name: "MAYUSCULAS",
                    kind: vscode.CompletionItemKind.Function,
                    snippet: "MAYUSCULAS(${1:texto})",
                    detail: "MAYUSCULAS(texto: CADENA): CADENA",
                    doc: "Convierte el texto a mayúsculas."
                },
                {
                    name: "MINUSCULAS",
                    kind: vscode.CompletionItemKind.Function,
                    snippet: "MINUSCULAS(${1:texto})",
                    detail: "MINUSCULAS(texto: CADENA): CADENA",
                    doc: "Convierte el texto a minúsculas."
                },
                {
                    name: "RECORTAR",
                    kind: vscode.CompletionItemKind.Function,
                    snippet: "RECORTAR(${1:texto})",
                    detail: "RECORTAR(texto: CADENA): CADENA",
                    doc: "Quita los espacios al inicio y al final del texto."
                },
                {
                    name: "DIVIDIR_CADENA",
                    kind: vscode.CompletionItemKind.Function,
                    snippet: "DIVIDIR_CADENA(${1:texto}, ${2:separador})",
                    detail: "DIVIDIR_CADENA(texto: CADENA, separador: CADENA): CADENA[]",
                    doc: "Divide el texto por el separador (no vacío) y devuelve un vector de cadenas. Ej: `CADENA partes[] = DIVIDIR_CADENA(\"a,b,c\", \",\")`."
                },
                {
                    name: "A_ENTERO",
                    kind: vscode.CompletionItemKind.Function,
                    snippet: "A_ENTERO(${1:valor})",
                    detail: "A_ENTERO(valor): ENTERO",
                    doc: "Convierte a `ENTERO`: trunca decimales y parsea cadenas."
                },
                {
                    name: "A_REAL",
                    kind: vscode.CompletionItemKind.Function,
                    snippet: "A_REAL(${1:valor})",
                    detail: "A_REAL(valor): REAL",
                    doc: "Convierte a `REAL`."
                },
                {
                    name: "A_FLOTANTE",
                    kind: vscode.CompletionItemKind.Function,
                    snippet: "A_FLOTANTE(${1:valor})",
                    detail: "A_FLOTANTE(valor): FLOTANTE",
                    doc: "Convierte a `FLOTANTE`."
                },
                {
                    name: "A_CADENA",
                    kind: vscode.CompletionItemKind.Function,
                    snippet: "A_CADENA(${1:valor})",
                    detail: "A_CADENA(valor): CADENA",
                    doc: "Convierte cualquier valor a `CADENA`."
                },
                {
                    name: "A_BOOLEANO",
                    kind: vscode.CompletionItemKind.Function,
                    snippet: "A_BOOLEANO(${1:valor})",
                    detail: "A_BOOLEANO(valor): BOOLEANO",
                    doc: "Convierte a `BOOLEANO`: acepta VERDADERO/FALSO/TRUE/FALSE o números (`!= 0` es verdadero)."
                },
                {
                    name: "MIN",
                    kind: vscode.CompletionItemKind.Function,
                    snippet: "MIN(${1:a}, ${2:b})",
                    detail: "MIN(a, b): ENTERO | REAL",
                    doc: "Devuelve el menor de dos números: `ENTERO` si ambos son `ENTERO`, si no `REAL`."
                },
                {
                    name: "MAX",
                    kind: vscode.CompletionItemKind.Function,
                    snippet: "MAX(${1:a}, ${2:b})",
                    detail: "MAX(a, b): ENTERO | REAL",
                    doc: "Devuelve el mayor de dos números: `ENTERO` si ambos son `ENTERO`, si no `REAL`."
                },
                {
                    name: "REDONDEAR",
                    kind: vscode.CompletionItemKind.Function,
                    snippet: "REDONDEAR(${1:numero})",
                    detail: "REDONDEAR(numero): ENTERO  |  REDONDEAR(numero, decimales: ENTERO): REAL",
                    doc: "Redondea half-away-from-zero (2.5 → 3, -2.5 → -3). Con un argumento devuelve `ENTERO`; con `decimales` devuelve `REAL`."
                },
                {
                    name: 'ESPAR',
                    kind: vscode.CompletionItemKind.Function,
                    snippet: 'ESPAR(${1:numero})',
                    detail: 'ESPAR(num: ENTERO): BOOLEANO',
                    doc: 'Devuelve VERDADERO si el número es par.'
                },
                {
                    name: 'ESIMPAR',
                    kind: vscode.CompletionItemKind.Function,
                    snippet: 'ESIMPAR(${1:numero})',
                    detail: 'ESIMPAR(num: ENTERO): BOOLEANO',
                    doc: 'Devuelve VERDADERO si el número es impar.'
                },
                {
                    name: 'RAIZCUADRADA',
                    kind: vscode.CompletionItemKind.Function,
                    snippet: 'RAIZCUADRADA(${1:numero})',
                    detail: 'RAIZCUADRADA(numero: ENTERO | REAL): REAL',
                    doc: 'Calcula y devuelve la raíz cuadrada de un número como REAL.'
                },
                {
                    name: 'ABS',
                    kind: vscode.CompletionItemKind.Function,
                    snippet: 'ABS(${1:numero})',
                    detail: 'ABS(numero: ENTERO | REAL): ENTERO | REAL',
                    doc: 'Devuelve el valor absoluto de un número.'
                },
                {
                    name: 'POTENCIA',
                    kind: vscode.CompletionItemKind.Function,
                    snippet: 'POTENCIA(${1:base}, ${2:exponente})',
                    detail: 'POTENCIA(base: REAL, exponente: REAL): REAL',
                    doc: 'Eleva \'base\' a la potencia \'exponente\' y devuelve el resultado como REAL.'
                },
                {
                    name: 'ALEATORIO',
                    kind: vscode.CompletionItemKind.Function,
                    snippet: 'ALEATORIO(${1:min}, ${2:max})',
                    detail: 'ALEATORIO(min: ENTERO, max: ENTERO): ENTERO',
                    doc: 'Devuelve un número entero pseudoaleatorio entre \'min\' y \'max\' (ambos inclusive).'
                },
                {
                    name: 'MOD',
                    kind: vscode.CompletionItemKind.Function,
                    snippet: 'MOD(${1:dividendo}, ${2:divisor})',
                    detail: 'MOD(dividendo: ENTERO, divisor: ENTERO): ENTERO',
                    doc: 'Devuelve el resto de la división entera.'
                },
                {
                    name: 'PI',
                    kind: vscode.CompletionItemKind.Constant,
                    snippet: 'PI',
                    detail: '(constante) PI: REAL = 3.141592653589793',
                    doc: 'Constante matemática π (pi), relación entre la circunferencia de un círculo y su diámetro.'
                },
                {
                    name: 'ABRIR_ARCHIVO',
                    kind: vscode.CompletionItemKind.Function,
                    snippet: 'ABRIR_ARCHIVO(\"${1:ruta}\", \"${2|lectura,escritura,anexo|}\")',
                    detail: 'ABRIR_ARCHIVO(ruta, modo): ARCHIVO',
                    doc: 'Abre un archivo y devuelve su manejador.'
                },
                {
                    name: 'LEER_LINEA',
                    kind: vscode.CompletionItemKind.Function,
                    snippet: 'LEER_LINEA(${1:handle})',
                    detail: 'LEER_LINEA(handle): CADENA',
                    doc: 'Lee la siguiente línea de un archivo abierto.'
                },
                {
                    name: 'ESCRIBIR_LINEA',
                    kind: vscode.CompletionItemKind.Function,
                    snippet: 'ESCRIBIR_LINEA(${1:handle}, ${2:texto})',
                    detail: 'ESCRIBIR_LINEA(handle, texto)',
                    doc: 'Escribe una línea de texto en el archivo abierto.'
                },
                {
                    name: 'CERRAR_ARCHIVO',
                    kind: vscode.CompletionItemKind.Function,
                    snippet: 'CERRAR_ARCHIVO(${1:handle})',
                    detail: 'CERRAR_ARCHIVO(handle)',
                    doc: 'Cierra el archivo abierto liberando su descriptor.'
                }
            ];

            builtins.forEach(b => {
                const item = new vscode.CompletionItem(b.name, b.kind);
                item.insertText = new vscode.SnippetString(b.snippet);
                item.detail = b.detail;
                item.documentation = new vscode.MarkdownString(b.doc);
                item.sortText = '3_' + b.name;
                items.push(item);
            });

            // 5. Palabras clave ('4_')
            const keywords = [
                'ALGORITMO', 'INICIO', 'FIN',
                'ESTRUCTURA', 'FIN ESTRUCTURA',
                'FUNCION', 'FIN FUNCION',
                'PROCEDIMIENTO', 'FIN PROCEDIMIENTO',
                'RETORNAR',
                'SI', 'ENTONCES', 'SINO', 'SINO SI', 'FIN SI',
                'MIENTRAS', 'FIN MIENTRAS',
                'PARA', 'HASTA', 'PASO', 'HACER', 'FIN PARA',
                'VERDADERO', 'FALSO',
                'NULO', 'NULL', 'NONE',
                'MOD', 'Y', 'O', 'NO'
            ];

            keywords.forEach(kw => {
                const item = new vscode.CompletionItem(kw, vscode.CompletionItemKind.Keyword);
                item.sortText = '4_' + kw;
                items.push(item);
            });

            // 6. Tipos de datos ('5_')
            const tipos = [
                { name: 'ENTERO', desc: 'Tipo numérico entero de 32 bits (-2^31 a 2^31-1)' },
                { name: 'FLOTANTE', desc: 'Tipo de coma flotante de precisión simple IEEE-754 (32 bits)' },
                { name: 'REAL', desc: 'Tipo de coma flotante de doble precisión IEEE-754 (64 bits)' },
                { name: 'CADENA', desc: 'Cadena de caracteres alfanumérica' },
                { name: 'CARACTER', desc: 'Un solo caracter alfanumérico' },
                { name: 'BOOLEANO', desc: 'Valor lógico: VERDADERO o FALSO' },
                { name: 'ARCHIVO', desc: 'Descriptor para manejo de archivos' },
                { name: 'NULO', desc: 'Tipo y valor nulo o referencia vacía (equivalente a null o None)' }
            ];

            tipos.forEach(t => {
                const item = new vscode.CompletionItem(t.name, vscode.CompletionItemKind.TypeParameter);
                item.detail = 'Tipo de dato YAGUARETÉ';
                item.documentation = new vscode.MarkdownString(t.desc);
                item.sortText = '5_' + t.name;
                items.push(item);
            });

            return items;
            } catch (err) {
                console.error('YAGUARETÉ provideCompletionItems error:', err);
                return null;
            }
        }
    }, '.', ' ');

    context.subscriptions.push(completionProvider);

    // -------------------------------------------------------------
    // Ayuda de Parámetros y Firmas (SignatureHelpProvider)
    // -------------------------------------------------------------
    // Tabla de firmas de funciones built-in (consultada si no hay función de usuario)
    const builtinSignatures = {
        "LEER": { label: "LEER(mensaje?: CADENA): BOOLEANO | ENTERO | REAL | CADENA", doc: "Lee una línea del teclado y la autoparsea: `BOOLEANO` si es VERDADERO/FALSO/TRUE/FALSE, `ENTERO` si es entero, `REAL` si es decimal, si no `CADENA`. El mensaje opcional se imprime sin salto de línea. No disponible en el depurador DAP.", params: [["mensaje: CADENA", "Mensaje opcional a mostrar antes de leer (sin salto de línea)."]] },
        "MAYUSCULAS": { label: "MAYUSCULAS(texto: CADENA): CADENA", doc: "Convierte el texto a mayúsculas.", params: [["texto: CADENA", "Texto a convertir."]] },
        "MINUSCULAS": { label: "MINUSCULAS(texto: CADENA): CADENA", doc: "Convierte el texto a minúsculas.", params: [["texto: CADENA", "Texto a convertir."]] },
        "RECORTAR": { label: "RECORTAR(texto: CADENA): CADENA", doc: "Quita los espacios al inicio y al final del texto.", params: [["texto: CADENA", "Texto a recortar."]] },
        "DIVIDIR_CADENA": { label: "DIVIDIR_CADENA(texto: CADENA, separador: CADENA): CADENA[]", doc: "Divide el texto por el separador (no vacío) y devuelve un vector de cadenas. Ej: `CADENA partes[] = DIVIDIR_CADENA(\"a,b,c\", \",\")`.", params: [["texto: CADENA", "Texto a dividir."], ["separador: CADENA", "Separador (no puede ser vacío)."]] },
        "A_ENTERO": { label: "A_ENTERO(valor): ENTERO", doc: "Convierte a `ENTERO`: trunca decimales y parsea cadenas.", params: [["valor", "Número o cadena a convertir."]] },
        "A_REAL": { label: "A_REAL(valor): REAL", doc: "Convierte a `REAL`.", params: [["valor", "Número o cadena a convertir."]] },
        "A_FLOTANTE": { label: "A_FLOTANTE(valor): FLOTANTE", doc: "Convierte a `FLOTANTE`.", params: [["valor", "Número o cadena a convertir."]] },
        "A_CADENA": { label: "A_CADENA(valor): CADENA", doc: "Convierte cualquier valor a `CADENA`.", params: [["valor", "Valor a convertir."]] },
        "A_BOOLEANO": { label: "A_BOOLEANO(valor): BOOLEANO", doc: "Convierte a `BOOLEANO`: acepta VERDADERO/FALSO/TRUE/FALSE o números (`!= 0` es verdadero).", params: [["valor", "Cadena booleana o número."]] },
        "MIN": { label: "MIN(a, b): ENTERO | REAL", doc: "Devuelve el menor de dos números: `ENTERO` si ambos son `ENTERO`, si no `REAL`.", params: [["a", "Primer número."], ["b", "Segundo número."]] },
        "MAX": { label: "MAX(a, b): ENTERO | REAL", doc: "Devuelve el mayor de dos números: `ENTERO` si ambos son `ENTERO`, si no `REAL`.", params: [["a", "Primer número."], ["b", "Segundo número."]] },
        "REDONDEAR": { label: "REDONDEAR(numero): ENTERO  |  REDONDEAR(numero, decimales: ENTERO): REAL", doc: "Redondea half-away-from-zero (2.5 → 3, -2.5 → -3). Con un argumento devuelve `ENTERO`; con `decimales` devuelve `REAL`.", params: [["numero", "Número a redondear."], ["decimales: ENTERO", "Cantidad de decimales (opcional)."]] },
        "RAIZCUADRADA": { label: "RAIZCUADRADA(numero: ENTERO | REAL): REAL", doc: "Raíz cuadrada de un número no negativo.", params: [["numero: ENTERO | REAL", "Número no negativo."]] },
        "ABS": { label: "ABS(numero: ENTERO | REAL): ENTERO | REAL", doc: "Valor absoluto preservando el tipo.", params: [["numero: ENTERO | REAL", "Número."]] },
        "POTENCIA": { label: "POTENCIA(base: ENTERO | REAL, exponente: ENTERO | REAL): REAL", doc: "Eleva base a exponente (equivale a `base ^ exponente`).", params: [["base: ENTERO | REAL", "Base."], ["exponente: ENTERO | REAL", "Exponente."]] },
        "ALEATORIO": { label: "ALEATORIO(min: ENTERO, max: ENTERO): ENTERO", doc: "Entero pseudoaleatorio entre min y max (inclusive).", params: [["min: ENTERO", "Límite inferior."], ["max: ENTERO", "Límite superior."]] },
        "MOD": { label: "MOD(dividendo, divisor): ENTERO", doc: "Resto de la división entera.", params: [["dividendo", "Dividendo."], ["divisor", "Divisor."]] },
        "ESPAR": { label: "ESPAR(numero): BOOLEANO", doc: "VERDADERO si el número es par.", params: [["numero: ENTERO", "Número a evaluar."]] },
        "ESIMPAR": { label: "ESIMPAR(numero): BOOLEANO", doc: "VERDADERO si el número es impar.", params: [["numero: ENTERO", "Número a evaluar."]] },
        "ABRIR_ARCHIVO": { label: "ABRIR_ARCHIVO(ruta: CADENA, modo: CADENA): ARCHIVO", doc: "Abre un archivo y devuelve su manejador.", params: [["ruta: CADENA", "Ruta del archivo."], ["modo: CADENA", "\"lectura\", \"escritura\" o \"anexo\"."]] },
    };

    const signatureHelpProvider = vscode.languages.registerSignatureHelpProvider(YAGUARETE_SELECTOR, {
        provideSignatureHelp(document, position, token, context) {
            if (isInCommentOrString(document, position)) return null;

            const lineText = document.lineAt(position.line).text.substring(0, position.character);
            let openParenIndex = -1;
            let parenDepth = 0;
            let paramIndex = 0;

            for (let i = lineText.length - 1; i >= 0; i--) {
                const ch = lineText[i];
                if (ch === ')') {
                    parenDepth++;
                } else if (ch === '(') {
                    if (parenDepth === 0) {
                        openParenIndex = i;
                        break;
                    } else {
                        parenDepth--;
                    }
                } else if (ch === ',' && parenDepth === 0) {
                    paramIndex++;
                }
            }

            if (openParenIndex === -1) return null;

            const beforeParen = lineText.substring(0, openParenIndex).trim();
            const fnMatch = beforeParen.match(/([A-Za-z_][A-Za-z0-9_]*)$/);
            if (!fnMatch) return null;
            const fnName = fnMatch[1];

            // Buscar función de usuario
            let fn = findFunctionInDocument(document, fnName);
            if (!fn && vscode.workspace && vscode.workspace.textDocuments) {
                for (const doc of vscode.workspace.textDocuments) {
                    if (doc !== document && (doc.languageId === 'yaguarete' || (doc.fileName && doc.fileName.endsWith('.yaguarete')))) {
                        fn = findFunctionInDocument(doc, fnName);
                        if (fn) break;
                    }
                }
            }

            if (fn) {
                const retSuffix = fn.returnType ? `: ${fn.returnType}` : '';
                const sigLabel = `${fn.kind} ${fn.name}(${fn.params})${retSuffix}`;
                const signatureInfo = new vscode.SignatureInformation(sigLabel, fn.comment || undefined);

                if (fn.params && fn.params.trim().length > 0) {
                    const paramsList = fn.params.split(',');
                    signatureInfo.parameters = paramsList.map(p => new vscode.ParameterInformation(p.trim()));
                } else {
                    signatureInfo.parameters = [];
                }

                const sigHelp = new vscode.SignatureHelp();
                sigHelp.signatures = [signatureInfo];
                sigHelp.activeSignature = 0;
                sigHelp.activeParameter = Math.min(paramIndex, Math.max(0, (signatureInfo.parameters.length || 1) - 1));

                return sigHelp;
            }

            // Función built-in
            const bi = builtinSignatures[fnName.toUpperCase()];
            if (bi) {
                const signatureInfo = new vscode.SignatureInformation(bi.label, new vscode.MarkdownString(bi.doc));
                signatureInfo.parameters = bi.params.map(([pl, pd]) => new vscode.ParameterInformation(pl, new vscode.MarkdownString(pd)));
                const sigHelp = new vscode.SignatureHelp();
                sigHelp.signatures = [signatureInfo];
                sigHelp.activeSignature = 0;
                sigHelp.activeParameter = Math.min(paramIndex, Math.max(0, signatureInfo.parameters.length - 1));
                return sigHelp;
            }

            return null;
        }
    }, '(', ',');

    context.subscriptions.push(signatureHelpProvider);

    // -------------------------------------------------------------
    // Información sobre el Cursor (HoverProvider)
    // -------------------------------------------------------------
    // Documentación de palabras reservadas, tipos, built-ins (clave en MAYÚSCULAS).
    const hoverDocs = {
        'ENTERO': '```yaguarete\nENTERO variable = 0\n```\nTipo numérico entero con signo (64 bits).',
        'FLOTANTE': '```yaguarete\nFLOTANTE variable = 0.0\n```\nTipo coma flotante de 32 bits (IEEE-754 Single Precision).',
        'REAL': '```yaguarete\nREAL variable = 0.0\n```\nTipo coma flotante de 64 bits (IEEE-754 Double Precision).',
        'CADENA': '```yaguarete\nCADENA texto = "Hola"\n```\nTipo de texto / cadena de caracteres.',
        'CARACTER': '```yaguarete\nCARACTER letra = \'A\'\n```\nTipo para un único carácter alfanumérico.',
        'BOOLEANO': '```yaguarete\nBOOLEANO flag = VERDADERO\n```\nTipo lógico booleano (`VERDADERO` o `FALSO`).',
        'ARCHIVO': '```yaguarete\nARCHIVO f = ABRIR_ARCHIVO("datos.txt", "lectura")\n```\nManejador de archivos para lectura o escritura.',
        'RETORNAR': '```yaguarete\nRETORNAR valor\n```\nDevuelve un valor desde una función o finaliza la ejecución de un procedimiento.',
        'FUNCION': '```yaguarete\nFUNCION nombre(p1: tipo): tipo_retorno\n    RETORNAR valor\nFIN FUNCION\n```\nDefine una función que devuelve un valor.',
        'PROCEDIMIENTO': '```yaguarete\nPROCEDIMIENTO nombre(p1: tipo)\n    // bloque\nFIN PROCEDIMIENTO\n```\nDefine un procedimiento (sin valor de retorno).',
        'MOSTRAR': '```yaguarete\nMOSTRAR "Mensaje", variable\n```\nImprime valores en la consola de salida estándar.',
        'IMPRIMIR': '```yaguarete\nIMPRIMIR("Mensaje" + variable)\n```\nImprime valores en la consola de salida estándar.',
        "LEER": "```yaguarete\nLEER(mensaje?: CADENA): BOOLEANO | ENTERO | REAL | CADENA\n```\nLee una línea del teclado y la autoparsea: `BOOLEANO` si es VERDADERO/FALSO/TRUE/FALSE, `ENTERO` si es entero, `REAL` si es decimal, si no `CADENA`. El mensaje opcional se imprime sin salto de línea. No disponible en el depurador DAP.",
        "MAYUSCULAS": "```yaguarete\nMAYUSCULAS(texto: CADENA): CADENA\n```\nConvierte el texto a mayúsculas.",
        "MINUSCULAS": "```yaguarete\nMINUSCULAS(texto: CADENA): CADENA\n```\nConvierte el texto a minúsculas.",
        "RECORTAR": "```yaguarete\nRECORTAR(texto: CADENA): CADENA\n```\nQuita los espacios al inicio y al final del texto.",
        "DIVIDIR_CADENA": "```yaguarete\nDIVIDIR_CADENA(texto: CADENA, separador: CADENA): CADENA[]\n```\nDivide el texto por el separador (no vacío) y devuelve un vector de cadenas. Ej: `CADENA partes[] = DIVIDIR_CADENA(\"a,b,c\", \",\")`.",
        "A_ENTERO": "```yaguarete\nA_ENTERO(valor): ENTERO\n```\nConvierte a `ENTERO`: trunca decimales y parsea cadenas.",
        "A_REAL": "```yaguarete\nA_REAL(valor): REAL\n```\nConvierte a `REAL`.",
        "A_FLOTANTE": "```yaguarete\nA_FLOTANTE(valor): FLOTANTE\n```\nConvierte a `FLOTANTE`.",
        "A_CADENA": "```yaguarete\nA_CADENA(valor): CADENA\n```\nConvierte cualquier valor a `CADENA`.",
        "A_BOOLEANO": "```yaguarete\nA_BOOLEANO(valor): BOOLEANO\n```\nConvierte a `BOOLEANO`: acepta VERDADERO/FALSO/TRUE/FALSE o números (`!= 0` es verdadero).",
        "MIN": "```yaguarete\nMIN(a, b): ENTERO | REAL\n```\nDevuelve el menor de dos números: `ENTERO` si ambos son `ENTERO`, si no `REAL`.",
        "MAX": "```yaguarete\nMAX(a, b): ENTERO | REAL\n```\nDevuelve el mayor de dos números: `ENTERO` si ambos son `ENTERO`, si no `REAL`.",
        "REDONDEAR": "```yaguarete\nREDONDEAR(numero): ENTERO\nREDONDEAR(numero, decimales: ENTERO): REAL\n```\nRedondea half-away-from-zero (2.5 → 3, -2.5 → -3). Con un argumento devuelve `ENTERO`; con `decimales` devuelve `REAL`.",
        'MOD': '```yaguarete\nresultado = a MOD b\n```\nCalcula el resto de la división entera entre dos números.',
        'ESPAR': '```yaguarete\nESPAR(numero): BOOLEANO\n```\nRetorna `VERDADERO` si el argumento entero es par, `FALSO` si no.',
        'ESIMPAR': '```yaguarete\nESIMPAR(numero): BOOLEANO\n```\nRetorna `VERDADERO` si el argumento entero es impar, `FALSO` si no.',
        'RAIZCUADRADA': '```yaguarete\nRAIZCUADRADA(numero: ENTERO | REAL): REAL\n```\nCalcula y devuelve la raíz cuadrada de un número no negativo como `REAL`.',
        'ABS': '```yaguarete\nABS(numero: ENTERO | REAL): ENTERO | REAL\n```\nDevuelve el valor absoluto de un número preservando su tipo (`ENTERO` o `REAL`).',
        'POTENCIA': '```yaguarete\nPOTENCIA(base: ENTERO | REAL, exponente: ENTERO | REAL): REAL\n```\nEleva `base` a la potencia `exponente` (equivalente a `base ^ exponente`) y devuelve el resultado como `REAL`.',
        'ALEATORIO': '```yaguarete\nALEATORIO(min: ENTERO, max: ENTERO): ENTERO\n```\nDevuelve un número entero pseudoaleatorio entre `min` y `max` (ambos inclusive).',
        'PI': '```yaguarete\n(constante) REAL PI = 3.141592653589793\n```\nConstante matemática π (pi), relación entre la circunferencia de un círculo y su diámetro.',
        'ABRIR_ARCHIVO': '```yaguarete\nABRIR_ARCHIVO(ruta: CADENA, modo: CADENA): ARCHIVO\n```\nAbre un archivo y devuelve su manejador.',
        'ESTRUCTURA': '```yaguarete\nESTRUCTURA Nombre:\n    CADENA campo1\n    ENTERO campo2\nFIN ESTRUCTURA\n```\nDefine una estructura de datos personalizada con campos fuertemente tipados.',
        'INICIO': 'Marca el comienzo del programa principal.',
        'FIN': 'Cierra un bloque (`FIN SI`, `FIN PARA`, `FIN MIENTRAS`, `FIN FUNCION`, `FIN PROCEDIMIENTO`, `FIN ESTRUCTURA`) o el programa.',
        'SI': '```yaguarete\nSI (condicion)\n    // bloque\nSINO\n    // bloque\nFIN SI\n```\nEstructura condicional.',
        'SINO': 'Rama alternativa de una estructura condicional `SI`.',
        'MIENTRAS': '```yaguarete\nMIENTRAS (condicion)\n    // bloque\nFIN MIENTRAS\n```\nRepite el bloque mientras la condición sea verdadera.',
        'PARA': '```yaguarete\nPARA(ENTERO i = 0; i < 10; i++)\n    // bloque\nFIN PARA\n```\nBucle con contador.',
        'HACER': 'Inicio de un bucle `HACER ... MIENTRAS`.',
        'VERDADERO': 'Constante lógica verdadera (`BOOLEANO`).',
        'FALSO': 'Constante lógica falsa (`BOOLEANO`).',
        'NULO': '```yaguarete\nNodo nodo_actual = NULO\nSI (nodo_actual == NULO)\n```\nValor nulo o referencia vacía (equivalente a `null` en C/Java/JS o `None` en Python).',
        'NULL': '```yaguarete\nNodo nodo_actual = NULL\n```\nAlias de `NULO` (referencia nula vacía).',
        'NONE': '```yaguarete\nNodo nodo_actual = NONE\n```\nAlias de `NULO` (referencia nula vacía).',
        'Y': 'Operador lógico AND.',
        'O': 'Operador lógico OR.',
        'NO': 'Operador lógico NOT.'
    };

    // Propiedades / métodos accedidos con punto (clave en minúsculas).
    const propertyDocs = {
        'largo': '(propiedad) `ENTERO`\n\nCantidad de elementos de un vector, filas de una matriz o caracteres de una cadena.\n\n```yaguarete\nENTERO n = vector.largo\nENTERO columnas = matriz[0].largo\n```',
        'findearchivo': '(propiedad) `BOOLEANO`\n\nDevuelve `VERDADERO` si se alcanzó el fin del archivo.\n\n```yaguarete\nMIENTRAS NO file.findearchivo\n```',
        'leer_linea': '(método) `LEER_LINEA(): CADENA`\n\nLee la siguiente línea de un archivo abierto.',
        'escribir_linea': '(método) `ESCRIBIR_LINEA(texto: CADENA)`\n\nEscribe una línea de texto en el archivo abierto.',
        'cerrar_archivo': '(método) `CERRAR_ARCHIVO()`\n\nCierra el archivo abierto liberando su descriptor.'
    };

    function makeHover(markdown, range) {
        const md = new vscode.MarkdownString(markdown);
        md.isTrusted = false;
        return new vscode.Hover(md, range);
    }

    const hoverProvider = vscode.languages.registerHoverProvider(YAGUARETE_SELECTOR, {
        async provideHover(document, position, token) {
            const wordRange = document.getWordRangeAtPosition(position, /[A-Za-z_][A-Za-z0-9_]*/);
            if (!wordRange) return null;
            if (isInCommentOrString(document, position)) return null;

            const word = document.getText(wordRange);
            const lineText = document.lineAt(position.line).text;
            const isProperty = wordRange.start.character > 0 &&
                /\.\s*$/.test(lineText.substring(0, wordRange.start.character));

            // 1. Propiedades y métodos con punto (vector.largo, archivo.findearchivo, struct.campo, ...)
            if (isProperty) {
                const prop = propertyDocs[word.toLowerCase()];
                if (prop) return makeHover(prop, wordRange);

                // Si es un acceso a propiedad de una estructura (ej: pepe.nombre)
                const preLine = lineText.substring(0, wordRange.start.character);
                const dotMatch = preLine.match(/([A-Za-z_][A-Za-z0-9_]*(?:\[[^\]]*\])?(?:\.[A-Za-z_][A-Za-z0-9_]*(?:\[[^\]]*\])?)*)\s*\.\s*$/);
                if (dotMatch) {
                    const targetExpr = dotMatch[1].trim();
                    const targetType = resolveExpressionType(document, targetExpr, position.line);
                    if (targetType) {
                        const st = findStructAnywhere(document, targetType);
                        if (st && st.parsedFields) {
                            const f = st.parsedFields.find(x => x.name.toLowerCase() === word.toLowerCase());
                            if (f) {
                                let md = '```yaguarete\n(campo) ' + f.type + ' ' + st.name + '.' + f.name + '\n```';
                                md += `\n\n*Campo de la estructura* \`${st.name}\``;
                                if (f.doc) md += '\n\n' + f.doc;
                                return makeHover(md, wordRange);
                            }
                        }
                    }
                }
                return null;
            }

            // 2. Palabras reservadas, tipos y funciones incorporadas
            const isReserved = Object.prototype.hasOwnProperty.call(hoverDocs, word.toUpperCase());
            if (isReserved) {
                return makeHover(hoverDocs[word.toUpperCase()], wordRange);
            }

            // 3. Funciones / procedimientos definidos por el usuario
            let fn = findFunctionInDocument(document, word);
            if (!fn) {
                try {
                    const files = await vscode.workspace.findFiles('**/*.yaguarete', '**/node_modules/**');
                    for (const fileUri of files) {
                        if (fileUri.toString() === document.uri.toString()) continue;
                        const other = await vscode.workspace.openTextDocument(fileUri);
                        fn = findFunctionInDocument(other, word);
                        if (fn) break;
                    }
                } catch (e) {
                    // Ignorar errores de búsqueda en el workspace
                }
            }
            if (fn) {
                const signature = `${fn.kind} ${fn.name}(${fn.params})${fn.returnType ? ': ' + fn.returnType : ''}`;
                let md = '```yaguarete\n' + signature + '\n```';
                md += `\n\n*${fn.kind === 'FUNCION' ? 'Función' : 'Procedimiento'}* definido en línea ${fn.line + 1}`;
                if (fn.doc !== document) {
                    md += ` de \`${path.basename(fn.doc.fileName)}\``;
                }
                if (fn.comment) md += '\n\n' + fn.comment;
                return makeHover(md, wordRange);
            }

            // 4. Estructuras definidas por el usuario
            let st = findStructInDocument(document, word);
            if (!st) {
                try {
                    const files = await vscode.workspace.findFiles('**/*.yaguarete', '**/node_modules/**');
                    for (const fileUri of files) {
                        if (fileUri.toString() === document.uri.toString()) continue;
                        const other = await vscode.workspace.openTextDocument(fileUri);
                        st = findStructInDocument(other, word);
                        if (st) break;
                    }
                } catch (e) {
                    // Ignorar errores de búsqueda
                }
            }
            if (st) {
                const fieldsStr = st.fields.length > 0 ? '\n    ' + st.fields.join('\n    ') : '';
                let md = '```yaguarete\nEstructura ' + st.name + ':' + fieldsStr + '\nFin Estructura\n```';
                md += `\n\n*Estructura* definida en línea ${st.line + 1}`;
                if (st.doc !== document) {
                    md += ` de \`${path.basename(st.doc.fileName)}\``;
                }
                if (st.comment) md += '\n\n' + st.comment;
                return makeHover(md, wordRange);
            }

            // 5. Variables y parámetros declarados
            const decl = findVariableDeclaration(document, word, position.line);
            if (decl) {
                const md = '```yaguarete\n(' + decl.kind + ') ' + decl.type + ' ' + decl.name + '\n```' +
                    `\n\nDeclarado en línea ${decl.line + 1}`;
                return makeHover(md, wordRange);
            }

            return null;
        }
    });

    context.subscriptions.push(hoverProvider);

    // -------------------------------------------------------------
    // Navegación a Definición (DefinitionProvider: Ctrl + Clic / F12)
    // -------------------------------------------------------------
    const definitionProvider = vscode.languages.registerDefinitionProvider(YAGUARETE_SELECTOR, {
        async provideDefinition(document, position, token) {
            const wordRange = document.getWordRangeAtPosition(position);
            if (!wordRange) return null;
            const word = document.getText(wordRange);

            if (!word || !/^[A-Za-z_][A-Za-z0-9_]*$/.test(word)) {
                return null;
            }

            // Ignorar palabras reservadas estándar
            const ignoredKeywords = new Set([
                'INICIO', 'FIN', 'SI', 'ENTONCES', 'SINO', 'MIENTRAS', 'PARA', 'HASTA', 'PASO', 'HACER',
                'VERDADERO', 'FALSO', 'MOD', 'Y', 'O', 'NO', 'RETORNAR', 'ALGORITMO',
                'ENTERO', 'FLOTANTE', 'REAL', 'CADENA', 'CARACTER', 'BOOLEANO', 'ARCHIVO', 'VOID',
                'RAIZCUADRADA', 'ABS', 'POTENCIA', 'ALEATORIO', 'PI',
                'LEER', 'MAYUSCULAS', 'MINUSCULAS', 'RECORTAR', 'DIVIDIR_CADENA',
                'A_ENTERO', 'A_REAL', 'A_FLOTANTE', 'A_CADENA', 'A_BOOLEANO',
                'MIN', 'MAX', 'REDONDEAR'
            ]);
            if (ignoredKeywords.has(word.toUpperCase())) {
                return null;
            }

            // 1. Buscar definición de ESTRUCTURA en el documento actual
            const structDefRegex = new RegExp(`^\\s*Estructura\\s+(${escapeRegex(word)})\\s*:?`, 'i');
            for (let i = 0; i < document.lineCount; i++) {
                const line = document.lineAt(i);
                const match = line.text.match(structDefRegex);
                if (match) {
                    const col = line.text.indexOf(match[1]);
                    const targetRange = new vscode.Range(i, col, i, col + match[1].length);
                    return new vscode.Location(document.uri, targetRange);
                }
            }

            // 2. Buscar definición de FUNCION o PROCEDIMIENTO en el documento actual
            const fnDefRegex = new RegExp(`^\\s*(?:FUNCION|PROCEDIMIENTO)\\s+(${escapeRegex(word)})\\b`, 'i');

            for (let i = 0; i < document.lineCount; i++) {
                const line = document.lineAt(i);
                const match = line.text.match(fnDefRegex);
                if (match) {
                    const col = line.text.indexOf(match[1]);
                    const targetRange = new vscode.Range(i, col, i, col + match[1].length);
                    return new vscode.Location(document.uri, targetRange);
                }
            }

            // 3. Buscar declaración de variable o parámetro en el documento actual
            const typeKeywords = 'ENTERO|FLOTANTE|REAL|CADENA|CARACTER|BOOLEANO|ARCHIVO';
            const varDeclRegex = new RegExp(`(?:\\b(?:${typeKeywords})\\s+(?:\\[[^\\]]*\\]\\s*)*|\\b)(${escapeRegex(word)})\\s*(?::\\s*(?:${typeKeywords})|(?:\\[[^\\]]*\\])?\\s*=)`, 'i');

            // Búsqueda hacia atrás (alcance local más cercano)
            for (let i = position.line - 1; i >= 0; i--) {
                const line = document.lineAt(i);
                const match = line.text.match(varDeclRegex);
                if (match) {
                    const varName = match[1];
                    const col = line.text.indexOf(varName);
                    if (col !== -1) {
                        return new vscode.Location(document.uri, new vscode.Range(i, col, i, col + varName.length));
                    }
                }
                // Si llegamos a la cabecera de la función, revisar sus parámetros
                if (/^\s*(?:FUNCION|PROCEDIMIENTO)\b/i.test(line.text)) {
                    const paramRegex = new RegExp(`\\b(${escapeRegex(word)})\\s*(?:\\[[^\\]]*\\])*\\s*:`, 'i');
                    const paramMatch = line.text.match(paramRegex);
                    if (paramMatch) {
                        const col = line.text.indexOf(paramMatch[1]);
                        return new vscode.Location(document.uri, new vscode.Range(i, col, i, col + paramMatch[1].length));
                    }
                    break;
                }
            }

            // 3. Buscar función en otros archivos .yaguarete del workspace
            try {
                const files = await vscode.workspace.findFiles('**/*.yaguarete', '**/node_modules/**');
                for (const fileUri of files) {
                    if (fileUri.toString() === document.uri.toString()) continue;
                    const otherDoc = await vscode.workspace.openTextDocument(fileUri);
                    for (let i = 0; i < otherDoc.lineCount; i++) {
                        const line = otherDoc.lineAt(i);
                        const match = line.text.match(fnDefRegex);
                        if (match) {
                            const col = line.text.indexOf(match[1]);
                            return new vscode.Location(fileUri, new vscode.Range(i, col, i, col + match[1].length));
                        }
                    }
                }
            } catch (e) {
                // Continuar si la búsqueda en workspace falla
            }

            return null;
        }
    });

    context.subscriptions.push(definitionProvider);

    // -------------------------------------------------------------
    // Referencias / Usos (ReferenceProvider: Shift + F12)
    // -------------------------------------------------------------
    const referenceProvider = vscode.languages.registerReferenceProvider(YAGUARETE_SELECTOR, {
        provideReferences(document, position, refContext, token) {
            const wordRange = document.getWordRangeAtPosition(position);
            if (!wordRange) return null;
            const word = document.getText(wordRange);

            if (!word || !/^[A-Za-z_][A-Za-z0-9_]*$/.test(word)) return null;

            const results = [];
            const wordRegex = new RegExp(`\\b${escapeRegex(word)}\\b`, 'g');

            for (let i = 0; i < document.lineCount; i++) {
                const line = document.lineAt(i);
                let match;
                while ((match = wordRegex.exec(line.text)) !== null) {
                    const isDecl = /^\s*(?:FUNCION|PROCEDIMIENTO)\s+/i.test(line.text) && line.text.indexOf(word) === match.index;
                    if (!refContext.includeDeclaration && isDecl) {
                        continue;
                    }
                    const range = new vscode.Range(i, match.index, i, match.index + word.length);
                    results.push(new vscode.Location(document.uri, range));
                }
            }

            return results;
        }
    });

    context.subscriptions.push(referenceProvider);

    // -------------------------------------------------------------
    // Vista de Estructura / Símbolos (DocumentSymbolProvider: Outline y Ctrl + Shift + O)
    // -------------------------------------------------------------
    const symbolProvider = vscode.languages.registerDocumentSymbolProvider(YAGUARETE_SELECTOR, {
        provideDocumentSymbols(document, token) {
            const symbols = [];
            const fnHeaderRegex = /^\s*(FUNCION|PROCEDIMIENTO)\s+([A-Za-z_][A-Za-z0-9_]*)\s*(?:\((.*?)\))?(?:\s*:\s*([A-Za-z0-9_\[\]]+))?/i;
            const endFnRegex = /^\s*FIN\s+(?:FUNCION|PROCEDIMIENTO)\b/i;
            const structHeaderRegex = /^\s*Estructura\s+([A-Za-z_][A-Za-z0-9_]*)\s*:?/i;
            const structEndRegex = /^\s*FIN\s+ESTRUCTURA\b/i;

            for (let i = 0; i < document.lineCount; i++) {
                const line = document.lineAt(i);

                // Estructuras
                const structMatch = line.text.match(structHeaderRegex);
                if (structMatch) {
                    const structName = structMatch[1];
                    const nameCol = line.text.indexOf(structName);
                    const selectionRange = new vscode.Range(i, nameCol, i, nameCol + structName.length);

                    let endLine = i;
                    const fieldSymbols = [];
                    for (let j = i + 1; j < document.lineCount; j++) {
                        const l = document.lineAt(j).text;
                        if (structEndRegex.test(l)) {
                            endLine = j;
                            break;
                        }
                        const fieldMatch = l.match(/^\s*([A-Za-z_][A-Za-z0-9_]*)\s+([A-Za-z_][A-Za-z0-9_]*)/);
                        if (fieldMatch) {
                            const fieldType = fieldMatch[1];
                            const fieldName = fieldMatch[2];
                            const fCol = l.indexOf(fieldName);
                            const fSelRange = new vscode.Range(j, fCol, j, fCol + fieldName.length);
                            const fFullRange = new vscode.Range(j, 0, j, l.length);
                            fieldSymbols.push(new vscode.DocumentSymbol(fieldName, fieldType, vscode.SymbolKind.Field, fFullRange, fSelRange));
                        }
                    }

                    const fullRange = new vscode.Range(i, 0, endLine, document.lineAt(endLine).text.length);
                    const structSymbol = new vscode.DocumentSymbol(structName, 'Estructura', vscode.SymbolKind.Struct, fullRange, selectionRange);
                    structSymbol.children = fieldSymbols;
                    symbols.push(structSymbol);
                    continue;
                }

                // Funciones y Procedimientos
                const match = line.text.match(fnHeaderRegex);
                if (match) {
                    const keyword = match[1].toUpperCase();
                    const fnName = match[2];
                    const params = match[3] || '';
                    const returnType = match[4] || (keyword === 'PROCEDIMIENTO' ? 'VOID' : '');
                    const kind = keyword === 'PROCEDIMIENTO' ? vscode.SymbolKind.Method : vscode.SymbolKind.Function;

                    const nameCol = line.text.indexOf(fnName);
                    const selectionRange = new vscode.Range(i, nameCol, i, nameCol + fnName.length);

                    let endLine = i;
                    for (let j = i + 1; j < document.lineCount; j++) {
                        const l = document.lineAt(j).text;
                        if (endFnRegex.test(l)) {
                            endLine = j;
                            break;
                        }
                        if (fnHeaderRegex.test(l) || structHeaderRegex.test(l)) {
                            endLine = j - 1;
                            break;
                        }
                    }

                    const fullRange = new vscode.Range(i, 0, endLine, document.lineAt(endLine).text.length);
                    const detail = `(${params})${returnType ? ': ' + returnType : ''}`;

                    symbols.push(new vscode.DocumentSymbol(fnName, detail, kind, fullRange, selectionRange));
                }
            }
            return symbols;
        }
    });

    context.subscriptions.push(symbolProvider);

    // -------------------------------------------------------------
    // Comandos de Ejecución y Chequeo
    // -------------------------------------------------------------
    context.subscriptions.push(
        vscode.commands.registerCommand('yaguarete.runFile', () => {
            const editor = vscode.window.activeTextEditor;
            if (!editor) {
                vscode.window.showErrorMessage('No hay ningún archivo .yaguarete activo.');
                return;
            }
            const filePath = editor.document.fileName;
            if (!filePath.endsWith('.yaguarete')) {
                vscode.window.showErrorMessage('Solo se pueden ejecutar archivos con extensión .yaguarete');
                return;
            }

            editor.document.save().then(() => {
                const terminal = vscode.window.activeTerminal || vscode.window.createTerminal('YAGUARETÉ');
                terminal.show();
                const runner = getYaguareteRunner();
                const args = runner.isCli ? ['run', filePath] : ['-m', 'pseudocode', 'run', filePath];
                terminal.sendText(buildTerminalCommand(terminal, runner.executable, args));
            });
        })
    );

    context.subscriptions.push(
        vscode.commands.registerCommand('yaguarete.checkFile', () => {
            const editor = vscode.window.activeTextEditor;
            if (!editor) {
                vscode.window.showErrorMessage('No hay ningún archivo .yaguarete activo.');
                return;
            }
            const filePath = editor.document.fileName;
            if (!filePath.endsWith('.yaguarete')) {
                vscode.window.showErrorMessage('Solo se pueden verificar archivos con extensión .yaguarete');
                return;
            }

            editor.document.save().then(() => {
                const terminal = vscode.window.activeTerminal || vscode.window.createTerminal('YAGUARETÉ');
                terminal.show();
                const runner = getYaguareteRunner();
                const args = runner.isCli ? ['check', filePath] : ['-m', 'pseudocode', 'check', filePath];
                terminal.sendText(buildTerminalCommand(terminal, runner.executable, args));
            });
        })
    );

    context.subscriptions.push(
        vscode.commands.registerCommand('yaguarete.startRepl', () => {
            const terminal = vscode.window.activeTerminal || vscode.window.createTerminal('YAGUARETÉ REPL');
            terminal.show();
            const runner = getYaguareteRunner();
            const args = runner.isCli ? ['repl'] : ['-m', 'pseudocode', 'repl'];
            terminal.sendText(buildTerminalCommand(terminal, runner.executable, args));
        })
    );

    context.subscriptions.push(
        vscode.commands.registerCommand('yaguarete.activateIcons', () => {
            vscode.workspace.getConfiguration('workbench').update('iconTheme', 'yaguarete-icons', vscode.ConfigurationTarget.Global).then(() => {
                vscode.window.showInformationMessage('¡Tema de iconos oficial de YAGUARETÉ activado exitosamente!');
            }, (err) => {
                vscode.window.showErrorMessage(`No se pudo activar el tema de iconos: ${err}`);
            });
        })
    );

    // -------------------------------------------------------------
    // Depurador (DAP): breakpoints, paso a paso, pila y variables
    // -------------------------------------------------------------
    context.subscriptions.push(
        vscode.debug.registerDebugConfigurationProvider('yaguarete', {
            async resolveDebugConfiguration(_folder, config) {
                const editor = vscode.window.activeTextEditor;

                // F5 sin launch.json: depurar el archivo .yaguarete activo
                if (!config.type && !config.request && !config.name) {
                    if (!editor || !editor.document.fileName.endsWith('.yaguarete')) {
                        vscode.window.showErrorMessage('Abre un archivo .yaguarete para depurarlo.');
                        return undefined;
                    }
                    config.type = 'yaguarete';
                    config.name = 'YAGUARETÉ: Depurar archivo actual';
                    config.request = 'launch';
                }

                if (!config.program) {
                    if (!editor || !editor.document.fileName.endsWith('.yaguarete')) {
                        vscode.window.showErrorMessage('Falta "program" en la configuración de depuración y no hay un .yaguarete activo.');
                        return undefined;
                    }
                    config.program = editor.document.fileName;
                }

                // Los breakpoints se mapean por número de línea: guardar para que coincida con el disco
                if (editor && editor.document.isDirty && path.resolve(editor.document.fileName) === path.resolve(config.program)) {
                    await editor.document.save();
                }

                if (config.stopOnEntry === undefined) {
                    config.stopOnEntry = false;
                }
                if (!config.cwd) {
                    config.cwd = getWorkingDirectory(editor ? editor.document : undefined);
                }
                return config;
            }
        })
    );

    context.subscriptions.push(
        vscode.debug.registerDebugAdapterDescriptorFactory('yaguarete', {
            createDebugAdapterDescriptor() {
                const runner = getYaguareteRunner();
                if (!runner.isCli) {
                    throw new Error('El depurador de YAGUARETÉ requiere el CLI nativo (yaguarete.exe). Instálalo o configura "yaguarete.cliPath".');
                }
                // Las versiones anteriores del CLI no tienen el subcomando `dap`
                if (cachedDapSupported === null) {
                    const probe = spawnSyncDirect(runner.executable, ['--help'], 3000);
                    const helpText = (probe.stdout ? probe.stdout.toString() : '');
                    cachedDapSupported = /\bdap\b/.test(helpText);
                }
                if (!cachedDapSupported) {
                    invalidateYaguareteRunnerCache();
                    throw new Error('El yaguarete instalado no incluye el depurador. Actualiza con: yaguarete update');
                }
                return new vscode.DebugAdapterExecutable(runner.executable, ['dap']);
            }
        })
    );

    context.subscriptions.push(
        vscode.commands.registerCommand('yaguarete.debugFile', async () => {
            const editor = vscode.window.activeTextEditor;
            if (!editor || !editor.document.fileName.endsWith('.yaguarete')) {
                vscode.window.showErrorMessage('Abre un archivo .yaguarete para depurarlo.');
                return;
            }
            await vscode.debug.startDebugging(undefined, {
                type: 'yaguarete',
                request: 'launch',
                name: 'YAGUARETÉ: Depurar archivo actual',
                program: editor.document.fileName,
                stopOnEntry: false
            });
        })
    );

    // Sugerencia para activar tema de iconos oficial si el usuario aún no lo tiene configurado
    try {
        const currentIconTheme = vscode.workspace.getConfiguration('workbench').get('iconTheme');
        if (currentIconTheme !== 'yaguarete-icons') {
            const hasPrompted = context.globalState.get('yaguareteIconPromptShown', false);
            if (!hasPrompted) {
                vscode.workspace.findFiles('**/*.yaguarete', null, 1).then((files) => {
                    if (files && files.length > 0) {
                        context.globalState.update('yaguareteIconPromptShown', true);
                        vscode.window.showInformationMessage(
                            'YAGUARETÉ: ¿Deseas activar el tema de iconos oficial para distinguir tus módulos .yaguarete?',
                            'Activar Iconos',
                            'No mostrar más'
                        ).then((sel) => {
                            if (sel === 'Activar Iconos') {
                                vscode.commands.executeCommand('yaguarete.activateIcons');
                            }
                        });
                    }
                });
            }
        }
    } catch (e) {
        console.warn('Error comprobando tema de iconos:', e);
    }
}

function deactivate() {
    invalidateYaguareteRunnerCache();
}

module.exports = {
    activate,
    deactivate
};
