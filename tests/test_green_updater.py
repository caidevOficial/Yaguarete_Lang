import io
import json
import os
import tempfile
import time
import unittest
import urllib.error
from email.message import Message
from unittest.mock import MagicMock, patch

from pseudocode import updater


class TestGreenUpdater(unittest.TestCase):
    def setUp(self):
        self.temp_dir = tempfile.TemporaryDirectory()
        self.env_patcher = patch.dict(
            os.environ,
            {"LOCALAPPDATA": self.temp_dir.name},
            clear=False,
        )
        self.env_patcher.start()
        os.environ.pop("YAGUARETE_NO_UPDATE_CHECK", None)
        os.environ.pop("YAGUARETE_ECO_OFFLINE", None)

    def tearDown(self):
        self.env_patcher.stop()
        self.temp_dir.cleanup()

    def _write_raw_cache(self, payload: dict) -> str:
        path = updater.get_cache_file_path(ensure_dirs=True)
        raw = json.dumps(payload, indent=2)
        with open(path, "w", encoding="utf-8") as f:
            f.write(raw)
        return raw

    def test_ttl_is_12_hours(self):
        self.assertEqual(updater.CACHE_TTL_SECS, 43200.0)
        self.assertEqual(updater.CACHE_TTL_SECONDS, 43200.0)

        # Caché de hace 6 horas (21600s < 43200s) debe seguir siendo fresca
        self._write_raw_cache({
            "latest_version": "0.2.1",
            "tag_name": "v0.2.1",
            "last_checked": time.time() - 21600,
        })
        self.assertIsNotNone(updater.read_cached_version())

        # Caché de hace 13 horas (46800s > 43200s) debe considerarse expirada
        self._write_raw_cache({
            "latest_version": "0.2.1",
            "tag_name": "v0.2.1",
            "last_checked": time.time() - 46800,
        })
        self.assertIsNone(updater.read_cached_version())

    def test_fresh_cache_when_up_to_date_makes_zero_network_calls_and_zero_writes(self):
        # Retrocompatibilidad: archivo sin campo 'etag' y usuario YA en la última versión
        raw_before = self._write_raw_cache({
            "latest_version": "0.2.1",
            "tag_name": "v0.2.1",
            "html_url": "https://github.com/caidevOficial/Yaguarete_Lang/releases/latest",
            "installer_url": "",
            "last_checked": time.time() - 3600,
        })

        with patch("urllib.request.urlopen") as mock_urlopen:
            status, info = updater.check_version_status("0.2.1", force_online=False)
            self.assertEqual(status, "UP_TO_DATE")
            self.assertIsNotNone(info)
            self.assertEqual(info["latest_version"], "0.2.1")
            mock_urlopen.assert_not_called()

        cache_path = updater.get_cache_file_path(ensure_dirs=False)
        with open(cache_path, "r", encoding="utf-8") as f:
            raw_after = f.read()
        self.assertEqual(raw_before, raw_after)

    def test_http_200_stores_etag_in_cache(self):
        body_bytes = json.dumps({
            "tag_name": "v0.2.2",
            "html_url": "https://github.com/caidevOficial/Yaguarete_Lang/releases/tag/v0.2.2",
            "assets": [
                {
                    "name": "Instalador_Yaguarete.exe",
                    "browser_download_url": "https://example.com/Instalador_Yaguarete.exe",
                }
            ],
            "body": "Release notes",
        }).encode("utf-8")

        mock_resp = MagicMock()
        mock_resp.status = 200
        mock_resp.headers = {"ETag": 'W/"etag-v022"'}
        mock_resp.read.return_value = body_bytes
        mock_resp.__enter__.return_value = mock_resp
        mock_resp.__exit__.return_value = False

        with patch("urllib.request.urlopen", return_value=mock_resp) as mock_urlopen:
            info = updater.fetch_latest_release_online(timeout=2.0)
            self.assertIsNotNone(info)
            self.assertEqual(info["latest_version"], "0.2.2")
            self.assertEqual(info["etag"], 'W/"etag-v022"')
            req = mock_urlopen.call_args[0][0]
            req_headers = {k.lower(): v for k, v in req.header_items()}
            self.assertNotIn("if-none-match", req_headers)

        cached = updater.read_cached_version()
        self.assertIsNotNone(cached)
        self.assertEqual(cached.get("etag"), 'W/"etag-v022"')

    def test_expired_cache_sends_if_none_match_and_handles_http_304(self):
        old_ts = time.time() - 50000  # > 12h (expirada)
        self._write_raw_cache({
            "latest_version": "0.2.1",
            "tag_name": "v0.2.1",
            "html_url": "https://github.com/caidevOficial/Yaguarete_Lang/releases/tag/v0.2.1",
            "installer_url": "https://example.com/Instalador_Yaguarete.exe",
            "etag": 'W/"etag-v021"',
            "last_checked": old_ts,
        })

        hdrs = Message()
        fp = MagicMock(spec=io.BytesIO)
        http_304 = urllib.error.HTTPError(
            updater.API_URL, 304, "Not Modified", hdrs, fp
        )

        with patch("urllib.request.urlopen", side_effect=http_304) as mock_urlopen:
            status, info = updater.check_version_status("0.2.1", force_online=False)
            self.assertEqual(status, "UP_TO_DATE")
            self.assertIsNotNone(info)
            self.assertEqual(info["latest_version"], "0.2.1")
            self.assertEqual(info["etag"], 'W/"etag-v021"')

            # Verificar que se envió If-None-Match y NO se descargó/leyó cuerpo
            mock_urlopen.assert_called_once()
            req = mock_urlopen.call_args[0][0]
            req_headers = {k.lower(): v for k, v in req.header_items()}
            self.assertEqual(req_headers.get("if-none-match"), 'W/"etag-v021"')
            fp.read.assert_not_called()

        # Verificar que last_checked se refrescó en disco y ahora la caché está fresca
        refreshed = updater.read_cached_version()
        self.assertIsNotNone(refreshed)
        self.assertGreater(refreshed["last_checked"], old_ts + 40000)
        self.assertEqual(refreshed["etag"], 'W/"etag-v021"')

    def test_eco_offline_and_no_update_check_skip_all_network(self):
        # Sin caché previa: ambos modos deben omitir 100% llamadas de red
        with patch.dict(os.environ, {"YAGUARETE_ECO_OFFLINE": "1"}):
            with patch("urllib.request.urlopen") as mock_urlopen:
                self.assertIsNone(updater.fetch_latest_release_online())
                status1, _ = updater.check_version_status("0.2.1", force_online=False)
                status2, _ = updater.check_version_status("0.2.1", force_online=True)
                self.assertEqual(status1, "NETWORK_ERROR")
                self.assertEqual(status2, "NETWORK_ERROR")
                self.assertIsNone(updater.check_for_update("0.2.1", allow_network=True))
                mock_urlopen.assert_not_called()

        with patch.dict(os.environ, {"YAGUARETE_NO_UPDATE_CHECK": "1"}):
            with patch("urllib.request.urlopen") as mock_urlopen:
                self.assertIsNone(updater.fetch_latest_release_online())
                status1, _ = updater.check_version_status("0.2.1", force_online=False)
                status2, _ = updater.check_version_status("0.2.1", force_online=True)
                self.assertEqual(status1, "NETWORK_ERROR")
                self.assertEqual(status2, "NETWORK_ERROR")
                self.assertIsNone(updater.check_for_update("0.2.1", allow_network=True))
                mock_urlopen.assert_not_called()


if __name__ == "__main__":
    unittest.main()
