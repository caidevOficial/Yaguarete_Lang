# GNU General Public License v3.0 or later (GPL-3.0-or-later)
#
# Copyright (c) 2026 [Facu Falcone](a.facundo.falcone@gmail.com) All rights reserved.
#
# This program is free software: you can redistribute it and/or modify
# it under the terms of the GNU General Public License as published by
# the Free Software Foundation, either version 3 of the License, or
# (at your option) any later version.

"""
Módulo de verificación y actualización automática de YAGUARETÉ contra GitHub Releases.
Verifica en segundo plano si existe una versión más reciente (estilo pip) y
permite actualizar automáticamente ejecutando: yaguarete update.
"""

import os
import sys
import json
import time
import urllib.request
import urllib.error
import http.client
import socket
import ssl
import email.message
import threading
import atexit
import subprocess
import tempfile
from typing import Optional, Tuple, Dict, Any

GITHUB_REPO = "caidevOficial/Yaguarete_Lang"
API_URL = f"https://api.github.com/repos/{GITHUB_REPO}/releases/latest"
CACHE_TTL_SECS = 43200.0  # 12 horas de caché para verificaciones en segundo plano
CACHE_TTL_SECONDS = CACHE_TTL_SECS

_NEW_RELEASE_INFO: Optional[Dict[str, Any]] = None
_CHECK_STARTED = False
_BACKGROUND_THREAD: Optional[threading.Thread] = None


def is_network_disabled() -> bool:
    """Indica si el acceso a red está deshabilitado por variables de entorno Eco/Offline."""
    return (
        os.environ.get("YAGUARETE_NO_UPDATE_CHECK") == "1"
        or os.environ.get("YAGUARETE_ECO_OFFLINE") == "1"
    )


def _get_cache_ttl() -> float:
    if CACHE_TTL_SECS != 43200.0:
        return float(CACHE_TTL_SECS)
    if CACHE_TTL_SECONDS != 43200.0:
        return float(CACHE_TTL_SECONDS)
    return 43200.0


def parse_version(v_str: str) -> Tuple[int, ...]:
    """Parsea una cadena de versión semántica (ej: 'v1.5.0' o '1.5.2') a tupla de enteros."""
    clean = str(v_str).strip().lstrip("vV")
    parts = []
    for piece in clean.split("."):
        digits = "".join(ch for ch in piece if ch.isdigit())
        parts.append(int(digits) if digits else 0)
    return tuple(parts)


def get_cache_file_path(ensure_dirs: bool = True) -> str:
    """Devuelve la ruta al archivo de caché local de versiones."""
    local_app_data = os.environ.get("LOCALAPPDATA")
    if local_app_data:
        cache_dir = os.path.join(local_app_data, "Yaguarete")
    else:
        cache_dir = os.path.join(os.path.expanduser("~"), ".yaguarete")
    if ensure_dirs:
        os.makedirs(cache_dir, exist_ok=True)
    return os.path.join(cache_dir, "version_cache.json")


def _read_raw_cache() -> Optional[Dict[str, Any]]:
    """Lee el archivo de caché local sin evaluar expiración (usado también para recuperar ETag)."""
    try:
        cache_file = get_cache_file_path(ensure_dirs=False)
        if os.path.exists(cache_file):
            with open(cache_file, "r", encoding="utf-8") as f:
                data = json.load(f)
            if isinstance(data, dict):
                return data
    except Exception:
        pass
    return None


def read_cached_version() -> Optional[Dict[str, Any]]:
    """Lee la última comprobación de versión guardada en caché si no ha expirado."""
    data = _read_raw_cache()
    if not data:
        return None
    try:
        last_checked = float(data.get("last_checked", 0))
        if last_checked > 0 and (time.time() - last_checked) < _get_cache_ttl():
            return data
    except Exception:
        pass
    return None


def write_cached_version(data: Dict[str, Any]):
    """Guarda en caché local los metadatos de la última versión comprobada."""
    try:
        cache_file = get_cache_file_path(ensure_dirs=True)
        data["last_checked"] = time.time()
        with open(cache_file, "w", encoding="utf-8") as f:
            json.dump(data, f, indent=2)
    except Exception:
        pass


def fetch_latest_release_online(timeout: float = 5.0) -> Optional[Dict[str, Any]]:
    """Consulta la API pública de GitHub para obtener la última versión lanzada."""
    if is_network_disabled():
        return None

    prev_cache = _read_raw_cache()
    prev_etag = ""
    if prev_cache and prev_cache.get("latest_version"):
        raw_etag = prev_cache.get("etag")
        if isinstance(raw_etag, str):
            prev_etag = raw_etag.strip()

    headers = {
        "User-Agent": "Yaguarete-Lang-Updater",
        "Accept": "application/vnd.github.v3+json",
    }
    token = (os.environ.get("GITHUB_TOKEN") or os.environ.get("GH_TOKEN") or "").strip()
    if token:
        headers["Authorization"] = f"Bearer {token}"
    if prev_etag:
        headers["If-None-Match"] = prev_etag

    try:
        req = urllib.request.Request(API_URL, headers=headers)
        with urllib.request.urlopen(req, timeout=timeout) as response:
            status_code = getattr(response, "status", None) or response.getcode()
            if status_code == 304 and prev_cache and prev_cache.get("latest_version"):
                write_cached_version(prev_cache)
                return prev_cache
            if status_code == 200:
                resp_headers = getattr(response, "headers", None)
                etag = ""
                if resp_headers is not None:
                    etag = (resp_headers.get("ETag", "") or resp_headers.get("etag", "")).strip()

                payload = json.loads(response.read().decode("utf-8"))
                tag_name = payload.get("tag_name", "")
                latest_ver = tag_name.lstrip("vV")

                installer_url = ""
                cli_url = ""
                vsix_url = ""
                for asset in payload.get("assets", []):
                    name = asset.get("name", "")
                    dl_url = asset.get("browser_download_url", "")
                    if name.lower() in ("instalador_yaguarete.exe", "instalador_yaguarete_x64.exe"):
                        installer_url = dl_url
                    elif name.lower() == "yaguarete.exe":
                        cli_url = dl_url
                    elif name.lower().endswith(".vsix"):
                        vsix_url = dl_url

                info: Dict[str, Any] = {
                    "tag_name": tag_name,
                    "latest_version": latest_ver,
                    "html_url": payload.get("html_url", f"https://github.com/{GITHUB_REPO}/releases/latest"),
                    "installer_url": installer_url,
                    "cli_url": cli_url,
                    "vsix_url": vsix_url,
                    "body": payload.get("body", ""),
                    "etag": etag,
                }
                write_cached_version(info)
                return info
    except urllib.error.HTTPError as e:
        try:
            if e.code == 304 and prev_cache and prev_cache.get("latest_version"):
                write_cached_version(prev_cache)
                return prev_cache
        finally:
            try:
                e.close()
            except Exception:
                pass
    except Exception:
        pass
    return None


def check_version_status(
    current_version: str,
    force_online: bool = False,
    timeout: float = 5.0
) -> Tuple[str, Optional[Dict[str, Any]]]:
    """
    Verifica el estado de versión contra GitHub Releases.
    Retorna una tupla (estado, info):
      - ("UPDATE_AVAILABLE", info): hay una versión superior disponible en GitHub.
      - ("UP_TO_DATE", info): la versión actual coincide o supera la última versión publicada.
      - ("NETWORK_ERROR", None): no se pudo conectar con GitHub ni obtener información válida.
    """
    info = None
    if force_online:
        if os.environ.get("YAGUARETE_ECO_OFFLINE") == "1":
            return "NETWORK_ERROR", None
        info = fetch_latest_release_online(timeout=timeout)
    else:
        cached = read_cached_version()
        if cached and cached.get("latest_version"):
            # Caché fresca (< 12h): usar directamente sin red ni reescritura en disco,
            # incluso cuando latest_version == current_version (ya actualizado).
            info = cached
        elif is_network_disabled():
            return "NETWORK_ERROR", None
        else:
            info = fetch_latest_release_online(timeout=timeout)

    if not info or not info.get("latest_version"):
        return "NETWORK_ERROR", None

    curr_tuple = parse_version(current_version)
    latest_tuple = parse_version(info["latest_version"])

    if latest_tuple > curr_tuple:
        return "UPDATE_AVAILABLE", info
    return "UP_TO_DATE", info


def check_for_update(
    current_version: str,
    allow_network: bool = True,
    force_online: bool = False
) -> Optional[Dict[str, Any]]:
    """Verifica si existe una versión más reciente que la actual."""
    if os.environ.get("YAGUARETE_NO_UPDATE_CHECK") == "1":
        return None
    if not allow_network or os.environ.get("YAGUARETE_ECO_OFFLINE") == "1":
        if force_online:
            return None
        cached = read_cached_version()
        if cached and cached.get("latest_version"):
            if parse_version(cached["latest_version"]) > parse_version(current_version):
                return cached
        return None

    status, info = check_version_status(
        current_version,
        force_online=force_online,
        timeout=5.0 if force_online else 2.0
    )
    if status == "UPDATE_AVAILABLE":
        return info
    return None


def print_update_notice(info: Dict[str, Any], current_version: str):
    """Muestra en terminal la notificación de actualización estilo pip."""
    latest_ver = info.get("latest_version", "desconocida")
    html_url = info.get("html_url", f"https://github.com/{GITHUB_REPO}/releases/latest")

    print("\n\033[33m[AVISO] Hay una nueva versión de YAGUARETÉ disponible: "
          f"\033[1m{current_version}\033[0m\033[33m -> \033[1;32m{latest_ver}\033[0m")
    print(f"\033[33mPara actualizar automáticamente, ejecuta: \033[1;37myaguarete update\033[0m")
    print(f"\033[90mO visita: {html_url}\033[0m\n", file=sys.stderr)


def _background_check_worker(current_version: str):
    global _NEW_RELEASE_INFO
    try:
        update = check_for_update(current_version, allow_network=True)
        if update:
            _NEW_RELEASE_INFO = update
    except Exception:
        pass


def start_background_check(current_version: str):
    """Inicia la comprobación de versión en un hilo en segundo plano no bloqueante."""
    global _CHECK_STARTED, _BACKGROUND_THREAD
    if _CHECK_STARTED:
        return

    # Silenciar en entornos automáticos, modo eco/offline, tests, CI o LSP
    if (
        is_network_disabled()
        or os.environ.get("YAGUARETE_HIDE_BANNER") == "1"
        or os.environ.get("CI") == "true"
        or "GITHUB_ACTIONS" in os.environ
        or "unittest" in sys.modules
        or "pytest" in sys.modules
    ):
        return

    all_args = [str(arg).lower() for arg in list(sys.argv) + list(getattr(sys, "orig_argv", []))]
    fast_cmds = ("--version", "-v", "--help", "-h", "tokens", "lsp-check", "update", "upgrade")
    if any(arg in fast_cmds for arg in all_args):
        return

    _CHECK_STARTED = True

    # 1. Si ya tenemos en caché local reciente (< 12 horas):
    cached = read_cached_version()
    if cached and cached.get("latest_version"):
        if parse_version(cached["latest_version"]) > parse_version(current_version):
            global _NEW_RELEASE_INFO
            _NEW_RELEASE_INFO = cached
        # Si la caché está fresca (haya actualización o ya estemos al día), no consultar en red ni crear hilo
        return

    # 2. De lo contrario, consultar en segundo plano sin ralentizar la ejecución del programa
    t = threading.Thread(target=_background_check_worker, args=(current_version,), daemon=True)
    _BACKGROUND_THREAD = t
    t.start()


def _atexit_notice_hook(current_version: str):
    """Muestra la notificación al finalizar la ejecución del programa si se detectó nueva versión."""
    global _BACKGROUND_THREAD
    # No mostrar aviso duplicado si el comando ejecutado fue update/upgrade
    all_args = [str(arg).lower() for arg in list(sys.argv) + list(getattr(sys, "orig_argv", []))]
    if any(arg in ("update", "upgrade") for arg in all_args):
        return

    if _BACKGROUND_THREAD and _BACKGROUND_THREAD.is_alive():
        _BACKGROUND_THREAD.join(timeout=0.15)

    if _NEW_RELEASE_INFO:
        print_update_notice(_NEW_RELEASE_INFO, current_version)


def register_update_notice_on_exit(current_version: str):
    """Registra el hook de atexit para mostrar el aviso al terminar el comando."""
    start_background_check(current_version)
    atexit.register(_atexit_notice_hook, current_version)


def run_interactive_update(current_version: str, force: bool = False, silent: bool = False):
    """Descarga e instala la última versión de YAGUARETÉ desde GitHub Releases."""
    print("==================================================")
    print("   ACTUALIZADOR OFICIAL DEL LENGUAJE YAGUARETÉ    ")
    print("==================================================")
    print(f"Versión actual instalada: v{current_version}")
    print("Comprobando últimas versiones en GitHub Releases...")

    info = fetch_latest_release_online(timeout=5.0)
    if not info:
        print("[ERROR] No se pudo conectar con GitHub Releases. Verifica tu conexión a internet.")
        return 1

    latest_ver = info["latest_version"]
    curr_t = parse_version(current_version)
    late_t = parse_version(latest_ver)

    if late_t <= curr_t and not force:
        print(f"\n[OK] ¡Ya tienes la versión más reciente de YAGUARETÉ instalada (v{current_version})!")
        return 0

    print(f"\n[ACTUALIZACIÓN DISPONIBLE]: v{current_version} -> v{latest_ver}")
    installer_url = info.get("installer_url")
    if not installer_url:
        print(f"[ERROR] No se encontró el archivo 'Instalador_Yaguarete.exe' en el release v{latest_ver}.")
        print(f"Por favor, descarga la actualización manualmente desde:\n{info['html_url']}")
        return 1

    # Descargar el instalador en un directorio temporal
    temp_dir = tempfile.mkdtemp(prefix="yaguarete_update_")
    installer_path = os.path.join(temp_dir, "Instalador_Yaguarete.exe")

    print(f"\nDescargando instalador oficial de YAGUARETÉ v{latest_ver}...")
    print(f"Fuente: {installer_url}")

    try:
        def _reporthook(block_num, block_size, total_size):
            if total_size > 0:
                downloaded = block_num * block_size
                percent = min(100.0, (downloaded / total_size) * 100.0)
                mb_down = downloaded / (1024 * 1024)
                mb_total = total_size / (1024 * 1024)
                sys.stdout.write(f"\rProgreso: [{percent:5.1f}%] {mb_down:5.1f}MB / {mb_total:5.1f}MB")
                sys.stdout.flush()

        urllib.request.urlretrieve(installer_url, installer_path, reporthook=_reporthook)
        print("\n\n[OK] Instalador descargado exitosamente.")
    except Exception as e:
        print(f"\n[ERROR] Falló la descarga del instalador: {e}")
        return 1

    print("\nIniciando asistente de instalación...")
    try:
        cmd = [installer_path]
        if silent:
            cmd.append("--silent")

        popen_kwargs = {
            "cwd": tempfile.gettempdir(),
            "close_fds": True,
        }

        # En Windows: independizar completamente el instalador para evitar herencia de handles
        if sys.platform == "win32":
            creation_flags = 0x00000008 | 0x00000200  # DETACHED_PROCESS | CREATE_NEW_PROCESS_GROUP
            if hasattr(subprocess, "CREATE_BREAKAWAY_FROM_JOB"):
                creation_flags |= subprocess.CREATE_BREAKAWAY_FROM_JOB
            popen_kwargs["creationflags"] = creation_flags

            # Desconectar descriptores estándar para evitar heredar pipes
            popen_kwargs["stdin"] = subprocess.DEVNULL
            popen_kwargs["stdout"] = subprocess.DEVNULL
            popen_kwargs["stderr"] = subprocess.DEVNULL

        # Limpiar variables de entorno de PyInstaller para que el instalador no bloquee la carpeta _MEI...
        clean_env = os.environ.copy()
        clean_env.pop("_MEIPASS2", None)
        clean_env.pop("_MEIPASS", None)
        popen_kwargs["env"] = clean_env

        subprocess.Popen(cmd, **popen_kwargs)
        print("[ÉXITO] El asistente de instalación se ha iniciado en su equipo.")
        print("Siga las instrucciones en pantalla para completar la actualización.")
    except Exception as e:
        print(f"[ERROR] No se pudo ejecutar el instalador: {e}")
        print(f"Puedes ejecutarlo manualmente desde: {installer_path}")
        return 1

    return 0
