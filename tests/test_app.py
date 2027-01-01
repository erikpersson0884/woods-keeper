import hashlib
import hmac
import json
import os
import subprocess
import sys
import tempfile
import unittest
import base64
import urllib.error
from pathlib import Path
from unittest.mock import patch

import app
import storage


class WoodsKeeperTestCase(unittest.TestCase):
    def setUp(self):
        mock_data = patch.object(app, "MOCK_DATA", False)
        mock_data.start()
        self.addCleanup(mock_data.stop)
        self.temp_dir = tempfile.TemporaryDirectory()
        storage.STATUS_FILE = str(Path(self.temp_dir.name) / "status.json")
        storage.SCHEDULE_FILE = str(Path(self.temp_dir.name) / "schedule.json")
        storage.save_status({"last_run": "Never", "status": "Idle", "logs": []})
        app.GITHUB_WEBHOOK_SECRET = "test-secret"
        app.ADMIN_USERNAME = "admin"
        app.ADMIN_PASSWORD = "password"
        app.is_running = False
        with app.update_lock:
            app.active_stack_ids.clear()
            app.stack_actions.clear()
            app.pending_stack_ids.clear()
            app.pending_stack_id_set.clear()
        with app.webhook_dedup_lock:
            app.recent_webhooks.clear()
        self.client = app.app.test_client()

    def tearDown(self):
        app.is_running = False
        with app.update_lock:
            app.active_stack_ids.clear()
            app.stack_actions.clear()
            app.pending_stack_ids.clear()
            app.pending_stack_id_set.clear()
        self.temp_dir.cleanup()

    def signed_webhook(self, payload, event="package"):
        body = json.dumps(payload).encode()
        signature = hmac.new(
            app.GITHUB_WEBHOOK_SECRET.encode(),
            body,
            hashlib.sha256,
        ).hexdigest()
        response = self.client.post(
            "/api/webhooks/github",
            data=body,
            headers={
                "Content-Type": "application/json",
                "X-GitHub-Event": event,
                "X-Hub-Signature-256": f"sha256={signature}",
            },
        )
        return response

    def package_payload(self, repository="owner/repository", action="published"):
        return {
            "action": action,
            "repository": {"full_name": repository},
            "package": {
                "name": "example",
                "package_type": "container",
                "package_version": {
                    "container_metadata": {"tag": "latest"},
                },
            },
        }

    def github_package_payload(self):
        payload = self.package_payload()
        payload["package"]["package_type"] = "CONTAINER"
        payload["package"]["package_version"]["container_metadata"]["tag"] = {
            "name": "latest",
            "digest": "sha256:abc123",
        }
        return payload

    def admin_headers(self):
        credentials = base64.b64encode(b"admin:password").decode()
        return {"Authorization": f"Basic {credentials}"}

    def authenticated_client(self):
        with self.client.session_transaction() as session:
            session["authenticated"] = True
            session["csrf_token"] = "csrf-token"
        return self.client

    def test_templates_reload_only_in_mock_mode(self):
        script = """
import os
import tempfile
from pathlib import Path
from jinja2 import FileSystemLoader
import app

with tempfile.TemporaryDirectory() as directory:
    path = Path(directory) / "example.html"
    path.write_text("before")
    app.app.jinja_loader = FileSystemLoader(directory)
    print(app.app.jinja_env.get_template("example.html").render())
    old_mtime = path.stat().st_mtime
    path.write_text("after")
    os.utime(path, (old_mtime + 10, old_mtime + 10))
    print(app.app.jinja_env.get_template("example.html").render())
"""
        for mode, expected in (("true", ["before", "after"]), ("false", ["before", "before"])):
            with self.subTest(mock_mode=mode):
                result = subprocess.run(
                    [sys.executable, "-c", script],
                    env={**os.environ, "MOCK_DATA": mode},
                    capture_output=True,
                    text=True,
                    check=True,
                )
                self.assertEqual(result.stdout.splitlines(), expected)

    def test_mock_dashboard_uses_example_stacks_without_portainer(self):
        with (
            patch.object(app, "MOCK_DATA", True),
            patch("urllib.request.urlopen") as urlopen,
        ):
            response = self.client.get("/api/data", headers=self.admin_headers())

        data = response.get_json()
        self.assertEqual(response.status_code, 200)
        self.assertTrue(data["mock_mode"])
        self.assertTrue(data["portainer_connected"])
        self.assertEqual({stack["status"] for stack in data["stacks"]}, {"Active", "Inactive"})
        self.assertEqual(data["stacks"][0]["webhook_repositories"], ["example/web-app"])
        urlopen.assert_not_called()

    def test_mock_update_is_simulated_without_running_updater(self):
        with (
            patch.object(app, "MOCK_DATA", True),
            patch("subprocess.Popen") as popen,
        ):
            app.run_update_process("1")

        status = storage.load_status()
        self.assertEqual(status["status"], "Simulated")
        self.assertTrue(any("simulated" in line for line in status["logs"]))
        popen.assert_not_called()

    def test_mock_global_update_respects_exclusions_without_portainer(self):
        storage.save_schedule({
            "enabled": False,
            "interval": "1h",
            "excluded_stack_ids": ["2"],
        })
        with (
            patch.object(app, "MOCK_DATA", True),
            patch.object(app, "queue_stack_update") as queue_update,
            patch("urllib.request.urlopen") as urlopen,
        ):
            app.queue_global_updates()

        self.assertEqual(
            [call.args[0] for call in queue_update.call_args_list], [1, 3, 4]
        )
        urlopen.assert_not_called()

    def test_stack_controls_require_authentication_and_csrf(self):
        response = self.client.post("/api/stacks/1/stop")
        self.assertEqual(response.status_code, 401)
        response = self.authenticated_client().post("/api/stacks/1/stop")
        self.assertEqual(response.status_code, 403)

    def test_mock_stack_controls_change_state_without_portainer(self):
        mock_stacks = [stack.copy() for stack in app.MOCK_STACKS]
        with (
            patch.object(app, "MOCK_DATA", True),
            patch.object(app, "MOCK_STACKS", mock_stacks),
            patch("urllib.request.urlopen") as urlopen,
        ):
            stop = self.client.post("/api/stacks/1/stop", headers=self.admin_headers())
            stopped = self.client.get("/api/data", headers=self.admin_headers()).get_json()
            start = self.client.post("/api/stacks/1/start", headers=self.admin_headers())
            started = self.client.get("/api/data", headers=self.admin_headers()).get_json()

        self.assertEqual(stop.status_code, 200)
        self.assertEqual(start.status_code, 200)
        self.assertEqual(stopped["stacks"][0]["status"], "Inactive")
        self.assertEqual(started["stacks"][0]["status"], "Active")
        urlopen.assert_not_called()

    def test_stack_controls_call_portainer_with_stack_environment(self):
        for action, status in (("start", 2), ("stop", 1)):
            with (
                self.subTest(action=action),
                patch.object(app, "get_portainer_stacks", return_value=(
                    [{"Id": 7, "EndpointId": 12, "Status": status}], None
                )),
                patch("urllib.request.urlopen") as urlopen,
            ):
                response = self.client.post(f"/api/stacks/7/{action}", headers=self.admin_headers())

            self.assertEqual(response.status_code, 200)
            request = urlopen.call_args.args[0]
            self.assertEqual(request.method, "POST")
            self.assertEqual(request.full_url, f"{app.PORTAINER_URL}/api/stacks/7/{action}?endpointId=12")
            self.assertEqual(request.get_header("X-api-key"), app.API_KEY)

    def test_stack_controls_report_portainer_error_and_release_stack(self):
        with (
            patch.object(app, "get_portainer_stacks", return_value=(
                [{"Id": 7, "EndpointId": 12, "Status": 1}], None
            )),
            patch("urllib.request.urlopen", side_effect=urllib.error.URLError("offline")),
        ):
            response = self.client.post("/api/stacks/7/stop", headers=self.admin_headers())

        self.assertEqual(response.status_code, 502)
        self.assertIn("offline", response.get_json()["error"])
        self.assertNotIn("7", app.active_stack_ids)
        self.assertNotIn("7", app.stack_actions)
        self.assertFalse(app.is_running)

    def test_stack_controls_reject_conflicts_and_invalid_stacks(self):
        app.active_stack_ids.add("7")
        with patch.object(app, "get_portainer_stacks") as get_stacks:
            response = self.client.post("/api/stacks/7/stop", headers=self.admin_headers())
        self.assertEqual(response.status_code, 409)
        get_stacks.assert_not_called()
        app.active_stack_ids.clear()

        with patch.object(app, "get_portainer_stacks", return_value=(
            [{"Id": 7, "EndpointId": 12, "Status": 3}], None
        )), patch("urllib.request.urlopen") as urlopen:
            self.assertEqual(self.client.post("/api/stacks/7/start", headers=self.admin_headers()).status_code, 409)
            self.assertEqual(self.client.post("/api/stacks/8/start", headers=self.admin_headers()).status_code, 404)
            urlopen.assert_not_called()

    def test_queued_update_waits_for_active_stack_operation(self):
        app.active_stack_ids.add("7")
        app.pending_stack_ids.extend(["7", "8"])
        app.pending_stack_id_set.update(["7", "8"])
        with patch("app.threading.Thread") as thread:
            app._start_pending_updates()
            self.assertEqual(list(app.pending_stack_ids), ["7"])
            self.assertEqual(thread.call_args.kwargs["args"], ("8",))
            app.active_stack_ids.remove("7")
            app._start_pending_updates()
            self.assertEqual(list(app.pending_stack_ids), [])
            self.assertEqual(thread.call_args.kwargs["args"], ("7",))

    def test_stack_controls_do_not_report_a_global_update(self):
        app.active_stack_ids.add("7")
        app.stack_actions["7"] = "stop"
        app._set_running_state()
        self.assertFalse(app.is_running)

    def test_valid_package_webhook_deploys_detected_stack(self):
        with (
            patch.object(app, "get_portainer_stacks", return_value=([{"Id": 7}], None)),
            patch.object(app, "_stack_repositories", return_value={"owner/repository"}),
            patch.object(app, "queue_stack_update", return_value="started") as update,
        ):
            response = self.signed_webhook(self.package_payload())

        self.assertEqual(response.status_code, 202)
        self.assertEqual(response.get_json()["stack_id"], "7")
        update.assert_called_once_with("7", priority=True)

    def test_github_container_package_payload_deploys_stack(self):
        with (
            patch.object(app, "get_portainer_stacks", return_value=([{"Id": 7}], None)),
            patch.object(app, "_stack_repositories", return_value={"owner/repository"}),
            patch.object(app, "queue_stack_update", return_value="started") as update,
        ):
            response = self.signed_webhook(self.github_package_payload())

        self.assertEqual(response.status_code, 202)
        self.assertEqual(response.get_json()["tag"], "latest")
        update.assert_called_once_with("7", priority=True)

    def test_nested_github_package_deploys_stack_with_matching_image_path(self):
        payload = self.github_package_payload()
        payload["repository"]["full_name"] = "erikpersson0884/overtime"
        payload["package"]["name"] = "overtime/app"
        with (
            patch.object(app, "get_portainer_stacks", return_value=([{"Id": 97}], None)),
            patch.object(
                app,
                "_stack_repositories",
                return_value={"erikpersson0884/overtime/app"},
            ),
            patch.object(app, "queue_stack_update", return_value="started") as update,
        ):
            response = self.signed_webhook(payload)

        self.assertEqual(response.status_code, 202)
        self.assertEqual(response.get_json()["stack_id"], "97")
        update.assert_called_once_with("97", priority=True)

    def test_duplicate_package_publication_does_not_redeploy(self):
        with (
            patch.object(app, "get_portainer_stacks", return_value=([{"Id": 7}], None)),
            patch.object(app, "_stack_repositories", return_value={"owner/repository"}),
            patch.object(app, "queue_stack_update", return_value="started") as update,
        ):
            first_response = self.signed_webhook(self.github_package_payload())
            duplicate_response = self.signed_webhook(self.github_package_payload())

        self.assertEqual(first_response.status_code, 202)
        self.assertEqual(duplicate_response.status_code, 202)
        self.assertEqual(
            duplicate_response.get_json()["message"],
            "Duplicate package publication ignored",
        )
        update.assert_called_once_with("7", priority=True)

    def test_different_package_tag_is_not_deduplicated(self):
        first_payload = self.github_package_payload()
        second_payload = self.github_package_payload()
        second_payload["package"]["package_version"]["container_metadata"]["tag"] = {
            "name": "stable",
            "digest": "sha256:def456",
        }
        with (
            patch.object(app, "get_portainer_stacks", return_value=([{"Id": 7}], None)),
            patch.object(app, "_stack_repositories", return_value={"owner/repository"}),
            patch.object(app, "queue_stack_update", return_value="started") as update,
        ):
            self.signed_webhook(first_payload)
            self.signed_webhook(second_payload)

        self.assertEqual(update.call_count, 2)

    def test_invalid_signature_is_rejected_and_logged(self):
        response = self.client.post(
            "/api/webhooks/github",
            data=json.dumps(self.package_payload()),
            headers={
                "Content-Type": "application/json",
                "X-GitHub-Event": "package",
                "X-Hub-Signature-256": "sha256=invalid",
            },
        )

        self.assertEqual(response.status_code, 401)
        self.assertTrue(
            any(
                line.endswith("GitHub webhook rejected: invalid signature")
                for line in storage.load_status()["logs"]
            )
        )

    def test_non_container_package_is_ignored(self):
        payload = self.package_payload()
        payload["package"]["package_type"] = "npm"

        with patch.object(app, "run_update_process") as update:
            response = self.signed_webhook(payload)

        self.assertEqual(response.status_code, 202)
        update.assert_not_called()
        self.assertTrue(
            any(
                line.endswith(
                    "GitHub webhook ignored: event was not a container package publication"
                )
                for line in storage.load_status()["logs"]
            )
        )

    def test_ambiguous_repository_does_not_deploy(self):
        with (
            patch.object(
                app,
                "get_portainer_stacks",
                return_value=([{"Id": 1}, {"Id": 2}], None),
            ),
            patch.object(
                app,
                "_stack_repositories",
                side_effect=[{"owner/repository"}, {"owner/repository"}],
            ),
            patch.object(app, "run_update_process") as update,
        ):
            response = self.signed_webhook(self.package_payload())

        self.assertEqual(response.status_code, 202)
        update.assert_not_called()
        self.assertEqual(
            response.get_json()["message"],
            "Repository is not mapped to a stack",
        )

    def test_stack_repositories_extracts_ghcr_images(self):
        compose = """
        services:
          app:
            image: ghcr.io/owner/repository:latest
          worker:
            image: "ghcr.io/owner/worker@sha256:abc123"
          database:
            image: postgres:16
        """

        class Response:
            def __enter__(self):
                return self

            def __exit__(self, *args):
                return False

            def read(self):
                return json.dumps({"StackFileContent": compose}).encode()

        with patch("app.urllib.request.urlopen", return_value=Response()):
            repositories = app._stack_repositories("7")

        self.assertEqual(
            repositories,
            {"owner/repository", "owner/worker"},
        )

    def test_authentication_is_required_for_dashboard_api(self):
        response = self.client.get("/api/data")

        self.assertEqual(response.status_code, 401)
        self.assertEqual(response.get_json()["error"], "Authentication required")

    def test_invalid_basic_auth_is_rejected(self):
        response = self.client.get(
            "/api/data", headers={"Authorization": "Basic not-base64"}
        )

        self.assertEqual(response.status_code, 401)

    def test_authentication_fails_closed_when_admin_credentials_are_unset(self):
        empty_credentials = base64.b64encode(b":").decode()
        headers = {"Authorization": f"Basic {empty_credentials}"}

        with (
            patch.object(app, "ADMIN_USERNAME", ""),
            patch.object(app, "ADMIN_PASSWORD", ""),
        ):
            response = self.client.get("/api/data", headers=headers)
            self.assertEqual(response.status_code, 401)

            self.authenticated_client()
            response = self.client.get("/api/data")
            self.assertEqual(response.status_code, 401)

            response = self.client.get("/")
            self.assertIn(b"Sign in to manage your Portainer stacks.", response.data)

            response = self.client.post(
                "/login",
                data={
                    "username": "",
                    "password": "",
                    "csrf_token": "csrf-token",
                },
            )
            self.assertEqual(response.status_code, 401)

    def test_index_renders_login_and_dashboard(self):
        self.assertEqual(self.client.get("/").status_code, 200)
        self.authenticated_client()
        self.assertEqual(self.client.get("/").status_code, 200)

    def test_favicon_is_served(self):
        response = self.client.get("/favicon.ico")
        try:
            self.assertEqual(response.status_code, 200)
            self.assertEqual(response.mimetype, "image/svg+xml")
            icon_path = Path(app.app.static_folder) / "woods_keeper_icon.svg"
            self.assertEqual(response.data, icon_path.read_bytes())
        finally:
            response.close()

    def test_basic_auth_allows_dashboard_api(self):
        stacks = [{
            "Id": 7,
            "Name": "demo",
            "EndpointId": 1,
            "Status": 1,
        }]
        with (
            patch.object(app, "get_portainer_stacks", return_value=(stacks, None)),
            patch.object(app, "_stack_repositories", return_value={"owner/demo"}),
        ):
            response = self.client.get("/api/data", headers=self.admin_headers())

        self.assertEqual(response.status_code, 200)
        self.assertEqual(response.get_json()["stacks"][0]["webhook_repositories"], ["owner/demo"])

    def test_api_data_reports_portainer_error(self):
        with patch.object(
            app, "get_portainer_stacks", return_value=([], "connection failed")
        ):
            response = self.client.get("/api/data", headers=self.admin_headers())

        self.assertFalse(response.get_json()["portainer_connected"])
        self.assertEqual(response.get_json()["portainer_error"], "connection failed")

    def test_csrf_is_required_for_update(self):
        client = self.authenticated_client()

        response = client.post("/api/update", json={})

        self.assertEqual(response.status_code, 403)
        self.assertEqual(response.get_json()["error"], "CSRF validation failed")

    def test_update_route_starts_global_update(self):
        client = self.authenticated_client()
        with (
            patch.object(app, "queue_global_updates") as update,
            patch.object(app.threading.Thread, "start") as start,
        ):
            response = client.post(
                "/api/update",
                json={},
                headers={"X-CSRF-Token": "csrf-token"},
            )

        self.assertEqual(response.status_code, 200)
        start.assert_called_once()

    def test_schedule_route_rejects_invalid_values(self):
        client = self.authenticated_client()

        response = client.post(
            "/api/schedule",
            json={"enabled": "yes", "interval": "never"},
            headers={"X-CSRF-Token": "csrf-token"},
        )

        self.assertEqual(response.status_code, 400)

    def test_schedule_route_saves_valid_values(self):
        client = self.authenticated_client()

        response = client.post(
            "/api/schedule",
            json={"enabled": True, "interval": "15m"},
            headers={"X-CSRF-Token": "csrf-token"},
        )

        self.assertEqual(response.status_code, 200)
        self.assertEqual(response.get_json()["interval"], "15m")
        self.assertTrue(storage.load_schedule()["enabled"])

    def test_stack_settings_updates_exclusions(self):
        client = self.authenticated_client()

        response = client.post(
            "/api/stack-settings",
            json={"stack_id": 7, "excluded": True},
            headers={"X-CSRF-Token": "csrf-token"},
        )

        self.assertEqual(response.status_code, 200)
        self.assertEqual(storage.load_schedule()["excluded_stack_ids"], ["7"])

        response = client.post(
            "/api/stack-settings",
            json={"stack_id": 7, "excluded": False},
            headers={"X-CSRF-Token": "csrf-token"},
        )
        self.assertEqual(response.status_code, 200)
        self.assertEqual(storage.load_schedule()["excluded_stack_ids"], [])

    def test_stack_settings_rejects_invalid_values(self):
        client = self.authenticated_client()
        response = client.post(
            "/api/stack-settings",
            json={"stack_id": None, "excluded": "yes"},
            headers={"X-CSRF-Token": "csrf-token"},
        )

        self.assertEqual(response.status_code, 400)

    def test_clear_logs_persists_empty_log_list(self):
        storage.save_status({
            "last_run": "now",
            "status": "Success",
            "logs": ["old log"],
        })
        client = self.authenticated_client()

        response = client.delete(
            "/api/logs",
            headers={"X-CSRF-Token": "csrf-token"},
        )

        self.assertEqual(response.status_code, 200)
        self.assertEqual(storage.load_status()["logs"], [])

    def test_clear_logs_requires_csrf(self):
        client = self.authenticated_client()

        response = client.delete("/api/logs")

        self.assertEqual(response.status_code, 403)

    def test_portainer_errors_are_reported(self):
        with patch(
            "app.urllib.request.urlopen",
            side_effect=urllib.error.HTTPError(
                "url", 503, "unavailable", {}, None
            ),
        ):
            stacks, error = app.get_portainer_stacks()

        self.assertEqual(stacks, [])
        self.assertEqual(error, "Portainer returned HTTP 503")

    def test_invalid_stack_file_returns_no_repositories(self):
        with patch(
            "app.urllib.request.urlopen",
            side_effect=urllib.error.URLError("offline"),
        ):
            self.assertEqual(app._stack_repositories("7"), set())

    def test_unsupported_github_event_is_ignored(self):
        response = self.signed_webhook(self.package_payload(), event="ping")

        self.assertEqual(response.status_code, 202)
        self.assertEqual(response.get_json()["message"], "Event ignored")

    def test_invalid_json_webhook_is_rejected(self):
        body = b"{invalid"
        signature = hmac.new(
            app.GITHUB_WEBHOOK_SECRET.encode(), body, hashlib.sha256
        ).hexdigest()
        response = self.client.post(
            "/api/webhooks/github",
            data=body,
            headers={
                "X-GitHub-Event": "package",
                "X-Hub-Signature-256": f"sha256={signature}",
            },
        )

        self.assertEqual(response.status_code, 400)

    def test_webhook_is_queued_while_same_stack_is_running(self):
        with app.update_lock:
            app.active_stack_ids.add("7")
        with (
            patch.object(app, "get_portainer_stacks", return_value=([{"Id": 7}], None)),
            patch.object(app, "_stack_repositories", return_value={"owner/repository"}),
        ):
            response = self.signed_webhook(self.package_payload())

        self.assertEqual(response.status_code, 202)
        self.assertEqual(response.get_json()["message"], "Stack deployment queued")

    def test_updated_package_event_is_supported(self):
        with (
            patch.object(app, "get_portainer_stacks", return_value=([{"Id": 7}], None)),
            patch.object(app, "_stack_repositories", return_value={"owner/repository"}),
            patch.object(app, "queue_stack_update", return_value="started") as update,
        ):
            response = self.signed_webhook(
                self.package_payload(action="updated")
            )

        self.assertEqual(response.status_code, 202)
        update.assert_called_once_with("7", priority=True)

    def test_signature_validation_rejects_missing_secret_and_bad_prefix(self):
        self.assertFalse(app._valid_github_signature(b"payload", ""))
        with patch.object(app, "GITHUB_WEBHOOK_SECRET", ""):
            self.assertFalse(
                app._valid_github_signature(b"payload", "sha256=anything")
            )

    def test_github_mapping_ignores_unmapped_and_conflicting_stacks(self):
        with patch.object(
            app,
            "_stack_repositories",
            side_effect=[{"owner/one"}, {"owner/one"}, {"owner/two"}],
        ):
            mapping = app._github_stack_mapping(
                [{"Id": 1}, {"Id": 2}, {"Name": "missing"}]
            )

        self.assertEqual(mapping, {})

    def test_update_failure_is_recorded(self):
        class Process:
            returncode = 1

            def communicate(self):
                return "failed\n", None

        with patch("app.subprocess.Popen", return_value=Process()):
            app.run_update_process("7")

        self.assertEqual(storage.load_status()["status"], "Failed")
        self.assertIn("failed", storage.load_status()["logs"])

    def test_same_stack_update_is_queued(self):
        with app.update_lock:
            app.active_stack_ids.add("7")

        with patch.object(app, "run_update_process") as update:
            result = app.queue_stack_update("7")

        self.assertEqual(result, "queued")
        update.assert_not_called()

    def test_update_process_records_execution_errors(self):
        with patch("app.subprocess.Popen", side_effect=OSError("cannot execute")):
            app.run_update_process("7")

        status = storage.load_status()
        self.assertTrue(status["status"].startswith("Error:"))
        self.assertIn("Execution Error: cannot execute", status["logs"])

    def test_login_and_logout(self):
        with self.client.session_transaction() as session:
            session["csrf_token"] = "csrf-token"
        response = self.client.post(
            "/login",
            data={
                "username": "admin",
                "password": "password",
                "csrf_token": "csrf-token",
            },
        )
        self.assertEqual(response.status_code, 302)

        with self.client.session_transaction() as session:
            self.assertTrue(session["authenticated"])
        response = self.client.post(
            "/logout", headers={"X-CSRF-Token": "csrf-token"}
        )
        self.assertEqual(response.status_code, 302)

    def test_invalid_login_is_rejected(self):
        response = self.client.post(
            "/login",
            data={"username": "wrong", "password": "wrong"},
        )

        self.assertEqual(response.status_code, 401)

    def test_update_process_preserves_existing_logs(self):
        class Process:
            returncode = 0

            def communicate(self):
                return "new line one\nnew line two\n", None

        storage.save_status(
            {
                "last_run": "old",
                "status": "Success",
                "logs": ["previous line"],
            }
        )
        with patch("app.subprocess.Popen", return_value=Process()):
            app.run_update_process("7")

        logs = storage.load_status()["logs"]
        self.assertIn("previous line", logs)
        self.assertIn("new line one", logs)
        self.assertIn("new line two", logs)


if __name__ == "__main__":
    unittest.main()
