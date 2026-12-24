import io
import os
import struct
import sys
import unittest
import wave
from unittest.mock import patch

from fastapi.testclient import TestClient

sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
import app as pyapp
import tools
from tts_utils import prepare_tts_text, split_tts_sentences


def make_wav_bytes(samples_float, sample_rate=16000, channels=1):
    buf = io.BytesIO()
    with wave.open(buf, "wb") as wf:
        wf.setnchannels(channels)
        wf.setsampwidth(2)
        wf.setframerate(sample_rate)
        pcm = bytearray()
        for s in samples_float:
            clamped = max(-1.0, min(1.0, float(s)))
            val = int(round(clamped * 32767))
            pcm.extend(struct.pack("<h", val))
        wf.writeframes(bytes(pcm))
    return buf.getvalue()


class TestPythonVoiceAgent(unittest.TestCase):
    @classmethod
    def setUpClass(cls):
        cls.client = TestClient(pyapp.app)
        cls.secret_headers = (
            {"X-Internal-Secret": pyapp.settings.internal_secret}
            if pyapp.settings.internal_secret
            else {}
        )

    def test_tool_argument_validation_rejects_invalid_inputs(self):
        ui, confs = [], []
        # Negative quantity rejected
        res = tools.execute_tool(
            "propose_adjust_stock",
            {"product_name": "Clothing P0001", "adjustment_type": "increase", "quantity": -5},
            "store_ak_s_mart_r2k0",
            "owner",
            ui,
            confs,
        )
        self.assertIn("error", res)
        self.assertEqual(len(confs), 0)

        # Unknown extra field rejected
        res2 = tools.execute_tool(
            "search_products",
            {"query": "P0001", "storeDbName": "other_db"},
            "store_ak_s_mart_r2k0",
            "owner",
            ui,
            confs,
        )
        self.assertIn("error", res2)

        # Invalid section enum rejected
        res3 = tools.execute_tool(
            "ui_navigate",
            {"section": "eval(alert(1))"},
            "store_ak_s_mart_r2k0",
            "owner",
            ui,
            confs,
        )
        self.assertIn("error", res3)

        # Staff role blocked from stock adjustment & delete
        res4 = tools.execute_tool(
            "propose_adjust_stock",
            {"product_name": "Clothing P0001", "adjustment_type": "increase", "quantity": 5},
            "store_ak_s_mart_r2k0",
            "staff",
            ui,
            confs,
        )
        self.assertIn("Permission denied", res4["error"])
        self.assertEqual(len(confs), 0)

    def test_invalid_store_db_name_rejected(self):
        with self.assertRaises(ValueError):
            tools.get_store_db("bad db; drop()")

    def test_tts_sanitization_and_chunking(self):
        raw = (
            "Here is **bold** `code` and ID 6b27782e11442adf1c929f15. "
            "Total revenue is ₹1,250.50 with 18% margin. "
            '{"secret":"ignored_json_blob"} '
            "```js\nconsole.log('hi');\n``` "
            "Check [link](https://example.com)."
        )
        clean = prepare_tts_text(raw)
        self.assertNotIn("**", clean)
        self.assertNotIn("6b27782e11442adf1c929f15", clean)
        self.assertNotIn("ignored_json_blob", clean)
        self.assertNotIn("console.log", clean)
        self.assertIn("1250.50 rupees", clean)
        self.assertIn("18 percent", clean)
        self.assertIn("Check link.", clean)

        chunks = split_tts_sentences("First sentence here. Second sentence follows. Third sentence ends.", max_chunk_chars=30)
        self.assertEqual(chunks, ["First sentence here.", "Second sentence follows.", "Third sentence ends."])

    def test_audio_validation_rejects_malformed_and_oversized(self):
        # Empty / tiny payload -> 400
        r1 = self.client.post("/transcribe", files={"audio": ("bad.wav", b"123", "audio/wav")}, headers=self.secret_headers)
        self.assertEqual(r1.status_code, 400)

        # Malformed RIFF WAVE header -> 400
        bad_wav = b"RIFF" + b"\x00" * 4 + b"WAVE" + b"\x00" * 600
        r2 = self.client.post("/transcribe", files={"audio": ("bad.wav", bad_wav, "audio/wav")}, headers=self.secret_headers)
        self.assertEqual(r2.status_code, 400)

    def test_gemini_loop_protection_and_error_handling(self):
        # Missing API key returns needsApiKey cleanly without crashing
        r = self.client.post(
            "/chat",
            json={
                "message": "Check low stock",
                "storeDbName": "store_ak_s_mart_r2k0",
                "storeName": "Ak's Mart",
                "userRole": "owner",
                "geminiApiKey": "",
            },
            headers=self.secret_headers,
        )
        self.assertEqual(r.status_code, 200)
        self.assertTrue(r.json()["needsApiKey"])

        # Repeated identical Gemini tool calls are stopped cleanly
        repeated_resp = {
            "candidates": [{
                "content": {
                    "role": "model",
                    "parts": [{"functionCall": {"name": "get_low_stock_products", "args": {"limit": 5}}}],
                }
            }]
        }
        with patch.object(pyapp, "_call_gemini", return_value=(repeated_resp, "gemini-3.5-flash-lite")) as mocked:
            r2 = self.client.post(
                "/chat",
                json={
                    "message": "Check low stock",
                    "storeDbName": "store_ak_s_mart_r2k0",
                    "storeName": "Ak's Mart",
                    "userRole": "owner",
                    "geminiApiKey": "fake-key-for-mock",
                },
                headers=self.secret_headers,
            )
            self.assertEqual(r2.status_code, 200)
            self.assertEqual(mocked.call_count, 2)  # Stopped on second identical loop call

    def test_readiness_and_metrics_endpoints(self):
        live = self.client.get("/health/live")
        self.assertEqual(live.status_code, 200)
        m = self.client.get("/metrics", headers=self.secret_headers)
        self.assertEqual(m.status_code, 200)
        self.assertIn("transcription", m.json())

    def test_speech_corpus_tts_to_whisper_entities(self):
        corpus = [
            ("Hey InveXa, show low stock products", ["low", "stock"]),
            ("Increase Clothing P0001 stock by 10", ["clothing", "10"]),
            ("Record sale of 5 units of Groceries P0004", ["sale", "5", "groceries"]),
            ("What is our total inventory value?", ["inventory", "value"]),
            ("Confirm", ["confirm"]),
            ("Cancel", ["cancel"]),
        ]
        for spoken, expected_keywords in corpus:
            tts = self.client.post("/tts", json={"text": spoken}, headers=self.secret_headers)
            self.assertEqual(tts.status_code, 200)
            stt = self.client.post(
                "/transcribe",
                files={"audio": ("corpus.mp3", tts.content, "audio/mpeg")},
                headers=self.secret_headers,
            )
            self.assertEqual(stt.status_code, 200)
            data = stt.json()
            text_lower = (data.get("text") or "").lower()
            self.assertGreater(data.get("processingMs", 0), 0)
            for kw in expected_keywords:
                self.assertIn(kw, text_lower, f"Missing '{kw}' in STT output: {text_lower!r}")

    def test_stt_silent_mic_quiet_gain_and_streamed_wav(self):
        # 1. Near-silent mic input exits immediately with silent_mic warning
        silent_wav = make_wav_bytes([0.0005] * 16000, sample_rate=16000)
        res_silent = self.client.post(
            "/transcribe",
            files={"audio": ("silent.wav", silent_wav, "audio/wav")},
            headers=self.secret_headers,
        )
        self.assertEqual(res_silent.status_code, 200)
        silent_json = res_silent.json()
        self.assertEqual(silent_json.get("audioWarning"), "silent_mic")
        self.assertEqual(silent_json.get("text"), "")

        # 2. Streamed WAV with placeholder nframes=0x7fffffff decodes cleanly instead of false >30s rejection
        streamed_base = bytearray(make_wav_bytes([0.0005] * 16000, sample_rate=16000))
        data_pos = streamed_base.find(b"data")
        self.assertNotEqual(data_pos, -1)
        streamed_base[data_pos + 4:data_pos + 8] = struct.pack("<I", 0x7FFFFFFF)
        res_streamed = self.client.post(
            "/transcribe",
            files={"audio": ("streamed.wav", bytes(streamed_base), "audio/wav")},
            headers=self.secret_headers,
        )
        self.assertEqual(res_streamed.status_code, 200)
        self.assertEqual(res_streamed.json().get("audioWarning"), "silent_mic")

        # 3. Quiet laptop mic recording (peak ~ 0.025) still transcribes accurately via auto-gain normalization
        tts = self.client.post("/tts", json={"text": "Hey InveXa, confirm"}, headers=self.secret_headers)
        self.assertEqual(tts.status_code, 200)
        pcm_samples, _ = pyapp.decode_and_validate_audio(tts.content, "quiet.mp3")
        peak = float(max(abs(pcm_samples.min()), abs(pcm_samples.max())))
        self.assertGreater(peak, 0.0)
        quiet_samples = pcm_samples * (0.025 / peak)
        quiet_wav = make_wav_bytes(quiet_samples.tolist(), sample_rate=16000)
        res_quiet = self.client.post(
            "/transcribe",
            files={"audio": ("quiet.wav", quiet_wav, "audio/wav")},
            headers=self.secret_headers,
        )
        self.assertEqual(res_quiet.status_code, 200)
        quiet_json = res_quiet.json()
        self.assertIsNone(quiet_json.get("audioWarning"))
        self.assertIn("confirm", (quiet_json.get("text") or "").lower())

    def test_direct_ui_navigation_routing_and_permissions(self):
        # Typos / natural navigation phrasings route directly to the requested section
        nav_cases = [
            ("open prediction window", "prediction", "Prediction Window"),
            ("open predection window for me", "prediction", "Prediction Window"),
            ("go to sales and profit tab", "salesprofit", "Sales & Profit"),
            ("switch to inventory valuation", "valuation", "Inventory Valuation"),
            ("open intelligence", "intelligence", "Intelligence"),
            ("take me to real-time stock", "products", "Real-time Stock"),
        ]
        for msg, expected_sec, expected_label in nav_cases:
            res = self.client.post(
                "/chat",
                json={
                    "message": msg,
                    "storeDbName": "store_ak_s_mart_r2k0",
                    "storeName": "Ak's Mart",
                    "userRole": "owner",
                    "geminiApiKey": "",
                },
                headers=self.secret_headers,
            )
            self.assertEqual(res.status_code, 200)
            data = res.json()
            self.assertEqual(data.get("uiActions"), [{"type": "navigate", "section": expected_sec}])
            self.assertIn(expected_label, data.get("reply", ""))
            self.assertEqual(data.get("toolsUsed"), ["ui_navigate"])

        # Staff role is blocked from opening Prediction Window
        denied = self.client.post(
            "/chat",
            json={
                "message": "open prediction window",
                "storeDbName": "store_ak_s_mart_r2k0",
                "storeName": "Ak's Mart",
                "userRole": "staff",
                "geminiApiKey": "",
            },
            headers=self.secret_headers,
        )
        self.assertEqual(denied.status_code, 200)
        denied_data = denied.json()
        self.assertEqual(denied_data.get("uiActions"), [])
        self.assertIn("Permission denied", denied_data.get("reply", ""))

        # Data/compound requests are NOT hijacked by direct navigation shortcut
        self.assertIsNone(pyapp._match_direct_navigation("open prediction window and run forecast"))
        self.assertIsNone(pyapp._match_direct_navigation("show low stock products"))

    def test_card_number_order_parser_and_verified_resolution(self):
        # Natural & spoken-number phrasings parse accurately
        c1 = pyapp._match_direct_card_order("order card 1 in autoreordering tab", "dashboard")
        self.assertEqual(c1, {"card_number": 1, "card_section": "reorder", "call_supplier": False, "quantity": None})

        c2 = pyapp._match_direct_card_order("call and order card two in low stock alerts for 40 units", "dashboard")
        self.assertEqual(c2, {"card_number": 2, "card_section": "alerts", "call_supplier": True, "quantity": 40})

        c3 = pyapp._match_direct_card_order("reorder 3rd card", "alerts")
        self.assertEqual(c3, {"card_number": 3, "card_section": "alerts", "call_supplier": False, "quantity": None})

        # Unrelated actions like mark received or logs do not falsely trigger reorder
        self.assertIsNone(pyapp._match_direct_card_order("mark card 1 received", "reorder"))
        self.assertIsNone(pyapp._match_direct_card_order("show card 1 logs", "reorder"))

        # Deterministic FakeDB test for Card #N lookup + confirmation payload + spotlight UI action
        from bson import ObjectId

        pid1 = ObjectId("6b27782e11442adf1c929f01")
        pid2 = ObjectId("6b27782e11442adf1c929f02")
        fake_products = [
            {
                "_id": pid1, "name": "Groceries P0001", "category": "Groceries",
                "currentStock": 4, "minimumStock": 15, "maxStock": 80,
                "salesVelocity": 3.0, "costPrice": 20.0, "sellingPrice": 35.0,
                "supplier": "FreshFarms Supply", "location": "A1",
            },
            {
                "_id": pid2, "name": "Clothing P0002", "category": "Clothing",
                "currentStock": 2, "minimumStock": 10, "maxStock": 60,
                "salesVelocity": 1.0, "costPrice": 100.0, "sellingPrice": 180.0,
                "supplier": "FreshFarms Supply", "location": "B2",
            },
        ]
        fake_suppliers = [{"name": "FreshFarms Supply", "email": "orders@freshfarms.test", "phone": "+919999999999", "avgLeadTime": 3}]

        class FakeCursor:
            def __init__(self, rows):
                self._rows = list(rows)
            def __iter__(self):
                return iter(self._rows)

        class FakeCol:
            def __init__(self, rows):
                self._rows = rows
            def find(self, query=None, projection=None):
                return FakeCursor(self._rows)
            def find_one(self, query=None, projection=None):
                q = query or {}
                for r in self._rows:
                    if "_id" in q and r.get("_id") == q["_id"]:
                        return r
                    if "name" in q and r.get("name") == q["name"]:
                        return r
                return None

        fake_db = {"products": FakeCol(fake_products), "suppliers": FakeCol(fake_suppliers)}

        with patch.object(tools, "get_store_db", return_value=fake_db):
            # 1) With uiContext (exact match to rendered Card #2 on Low Stock Alerts)
            res = self.client.post(
                "/chat",
                json={
                    "message": "order card 2 in low stock alerts",
                    "storeDbName": "store_ak_s_mart_r2k0",
                    "storeName": "Ak's Mart",
                    "userRole": "owner",
                    "geminiApiKey": "",
                    "uiContext": {
                        "activeSection": "alerts",
                        "alerts": [
                            {"cardNumber": 1, "productId": str(pid1), "productName": "Groceries P0001", "suggestedQuantity": 22},
                            {"cardNumber": 2, "productId": str(pid2), "productName": "Clothing P0002", "suggestedQuantity": 16},
                        ],
                        "reorder": [],
                    },
                },
                headers=self.secret_headers,
            )
            self.assertEqual(res.status_code, 200)
            data = res.json()
            self.assertEqual(data["uiActions"][0]["type"], "spotlight_card")
            self.assertEqual(data["uiActions"][0]["section"], "alerts")
            self.assertEqual(data["uiActions"][0]["cardNumber"], 2)
            self.assertIsNotNone(data["pendingConfirmation"])
            self.assertEqual(data["pendingConfirmation"]["payload"]["productName"], "Clothing P0002")
            self.assertEqual(data["pendingConfirmation"]["payload"]["quantity"], 16)
            self.assertEqual(data["pendingConfirmation"]["details"][0], ["Verified Card", "#2 in Low Stock Alerts"])

            # 2) Fallback without uiContext resolves Card #1 in Auto Reordering from MongoDB
            res_fb = self.client.post(
                "/chat",
                json={
                    "message": "order card 1 in auto reordering tab",
                    "storeDbName": "store_ak_s_mart_r2k0",
                    "storeName": "Ak's Mart",
                    "userRole": "manager",
                    "geminiApiKey": "",
                },
                headers=self.secret_headers,
            )
            self.assertEqual(res_fb.status_code, 200)
            fb_data = res_fb.json()
            self.assertEqual(fb_data["uiActions"][0]["section"], "reorder")
            self.assertEqual(fb_data["uiActions"][0]["cardNumber"], 1)
            self.assertEqual(fb_data["pendingConfirmation"]["payload"]["productName"], "Groceries P0001")

            # 3) Out-of-bounds card number returns helpful error instead of ordering wrong item
            res_oob = self.client.post(
                "/chat",
                json={
                    "message": "order card 99 in auto reordering",
                    "storeDbName": "store_ak_s_mart_r2k0",
                    "storeName": "Ak's Mart",
                    "userRole": "owner",
                    "geminiApiKey": "",
                },
                headers=self.secret_headers,
            )
            self.assertEqual(res_oob.status_code, 200)
            oob_data = res_oob.json()
            self.assertIn("Card #99 was not found", oob_data["reply"])
            self.assertIsNone(oob_data["pendingConfirmation"])

            # 4) Staff cannot reorder by card number
            res_staff = self.client.post(
                "/chat",
                json={
                    "message": "order card 1 in auto reordering",
                    "storeDbName": "store_ak_s_mart_r2k0",
                    "storeName": "Ak's Mart",
                    "userRole": "staff",
                    "geminiApiKey": "",
                },
                headers=self.secret_headers,
            )
            self.assertEqual(res_staff.status_code, 200)
            self.assertIn("Permission denied", res_staff.json()["reply"])
            self.assertIsNone(res_staff.json()["pendingConfirmation"])

    def test_prediction_subtabs_models_and_business_plan_routing(self):
        # 1) Sub-tab navigation inside Prediction Window
        subtab_cases = [
            ("open anomalies tab", "anomalies"),
            ("in prediction window open procurement", "procurement"),
            ("go to business strategy", "strategy"),
            ("open seasonal analysis", "seasonal"),
        ]
        for msg, expected_sub in subtab_cases:
            r = self.client.post(
                "/chat",
                json={
                    "message": msg,
                    "storeDbName": "store_ak_s_mart_r2k0",
                    "storeName": "Ak's Mart",
                    "userRole": "owner",
                    "geminiApiKey": "",
                },
                headers=self.secret_headers,
            )
            self.assertEqual(r.status_code, 200)
            data = r.json()
            self.assertEqual(data["uiActions"], [{"type": "navigate", "section": "prediction", "subTab": expected_sub}])
            self.assertEqual(data["toolsUsed"], ["ui_navigate"])

        # 2) Change model, period, aggregation, and run analytics
        r_model = self.client.post(
            "/chat",
            json={
                "message": "change forecast model to linear regression for 90 days with daily aggregation",
                "storeDbName": "store_ak_s_mart_r2k0",
                "storeName": "Ak's Mart",
                "userRole": "owner",
                "geminiApiKey": "",
            },
            headers=self.secret_headers,
        )
        self.assertEqual(r_model.status_code, 200)
        d_model = r_model.json()
        self.assertEqual(d_model["toolsUsed"], ["ui_run_forecast"])
        self.assertEqual(d_model["uiActions"][0]["model"], "linear")
        self.assertEqual(d_model["uiActions"][0]["period"], 90)
        self.assertEqual(d_model["uiActions"][0]["aggregation"], "daily")

        # 3) Change model to LightGBM + generate AI business plan
        r_plan = self.client.post(
            "/chat",
            json={
                "message": "switch to lightgbm and generate business plan",
                "storeDbName": "store_ak_s_mart_r2k0",
                "storeName": "Ak's Mart",
                "userRole": "manager",
                "geminiApiKey": "",
            },
            headers=self.secret_headers,
        )
        self.assertEqual(r_plan.status_code, 200)
        d_plan = r_plan.json()
        self.assertEqual(d_plan["toolsUsed"], ["ui_run_forecast"])
        self.assertEqual(d_plan["uiActions"][0]["model"], "lightgbm")
        self.assertEqual(d_plan["uiActions"][0]["subTab"], "strategy")
        self.assertTrue(d_plan["uiActions"][0]["generateBusinessPlan"])

        # 3b) Legacy "exponential smoothing" phrase remaps cleanly to promoted SARIMA v2
        r_exp = self.client.post(
            "/chat",
            json={
                "message": "switch to exponential smoothing",
                "storeDbName": "store_ak_s_mart_r2k0",
                "storeName": "Ak's Mart",
                "userRole": "manager",
                "geminiApiKey": "",
            },
            headers=self.secret_headers,
        )
        self.assertEqual(r_exp.status_code, 200)
        self.assertEqual(r_exp.json()["uiActions"][0]["model"], "sarima")

        # 4) Staff denied Prediction Window sub-tabs & business plan
        r_denied = self.client.post(
            "/chat",
            json={
                "message": "generate business plan",
                "storeDbName": "store_ak_s_mart_r2k0",
                "storeName": "Ak's Mart",
                "userRole": "staff",
                "geminiApiKey": "",
            },
            headers=self.secret_headers,
        )
        self.assertEqual(r_denied.status_code, 200)
        self.assertIn("Permission denied", r_denied.json()["reply"])
        self.assertEqual(r_denied.json()["uiActions"], [])

        # 5) Pure questions are not hijacked as UI commands
        self.assertIsNone(pyapp._match_direct_prediction_command("what is lightgbm", "prediction"))

    def test_lightgbm_forecast_endpoint_cold_start_and_trained(self):
        # 1) Cold-start fallback when fewer than 21 days of history exist
        sparse_series = [
            {"date": f"2026-11-{d + 1:02d}", "totalSales": 1000.0 + d * 25.0}
            for d in range(10)
        ]
        r_cold = self.client.post(
            "/forecast/lightgbm",
            json={"storeDbName": "store_ak_s_mart_r2k0", "periods": 7, "dailySeries": sparse_series},
            headers=self.secret_headers,
        )
        self.assertEqual(r_cold.status_code, 200)
        d_cold = r_cold.json()
        self.assertEqual(d_cold["modelUsed"], "lightgbm_cold_start_fallback")
        self.assertEqual(len(d_cold["point"]), 7)
        self.assertEqual(len(d_cold["low"]), 7)
        self.assertEqual(len(d_cold["high"]), 7)
        for lo, pt, hi in zip(d_cold["low"], d_cold["point"], d_cold["high"]):
            self.assertLessEqual(lo, pt)
            self.assertLessEqual(pt, hi)

        # 2) Trained LightGBM forecaster with 90 days of seasonal daily history
        from datetime import date, timedelta

        start = date(2026, 9, 1)
        trained_series = []
        for i in range(90):
            cur = start + timedelta(days=i)
            weekend = 1.25 if cur.weekday() >= 5 else 1.0
            rev = round((2500.0 + i * 12.0) * weekend + ((i % 5) - 2) * 40.0, 2)
            trained_series.append({"date": cur.isoformat(), "totalSales": rev})
        r_lgbm = self.client.post(
            "/forecast/lightgbm",
            json={"storeDbName": "store_ak_s_mart_r2k0", "periods": 14, "dailySeries": trained_series},
            headers=self.secret_headers,
        )
        self.assertEqual(r_lgbm.status_code, 200)
        d_lgbm = r_lgbm.json()
        self.assertEqual(d_lgbm["modelUsed"], "lightgbm")
        self.assertEqual(d_lgbm["trainingSamples"], 76)
        self.assertEqual(len(d_lgbm["point"]), 14)
        self.assertEqual(len(d_lgbm["dates"]), 14)
        self.assertTrue(len(d_lgbm.get("topFeatures", [])) > 0)
        for lo, pt, hi in zip(d_lgbm["low"], d_lgbm["point"], d_lgbm["high"]):
            self.assertGreaterEqual(lo, 0)
            self.assertLessEqual(lo, pt)
            self.assertLessEqual(pt, hi)

    def test_tts_cache_hit_and_gemini_session_pool(self):
        self.assertTrue(hasattr(pyapp, "_gemini_session"))
        pyapp._tts_cache.clear()

        first = self.client.post("/tts", json={"text": "Opened Prediction Window."}, headers=self.secret_headers)
        self.assertEqual(first.status_code, 200)
        self.assertEqual(first.headers.get("X-TTS-Cache"), "MISS")

        second = self.client.post("/tts", json={"text": "Opened Prediction Window."}, headers=self.secret_headers)
        self.assertEqual(second.status_code, 200)
        self.assertEqual(second.headers.get("X-TTS-Cache"), "HIT")
        self.assertEqual(first.content, second.content)




if __name__ == "__main__":
    unittest.main()
