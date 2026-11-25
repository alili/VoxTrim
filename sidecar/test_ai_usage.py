import io
import json
import os
import sys
import tempfile
import unittest
from unittest.mock import patch

SIDECAR_DIR = os.path.dirname(os.path.abspath(__file__))
if SIDECAR_DIR not in sys.path:
    sys.path.insert(0, SIDECAR_DIR)

import podcraft_ai


class _FakeHttpResp:
    def __init__(self, payload: dict):
        self._raw = json.dumps(payload).encode("utf-8")

    def read(self) -> bytes:
        return self._raw

    def __enter__(self):
        return self

    def __exit__(self, exc_type, exc, tb):
        return False


class AiUsageRecordingTests(unittest.TestCase):
    def test_estimate_text_tokens(self):
        self.assertEqual(podcraft_ai.estimate_text_tokens(""), 0)
        self.assertGreater(podcraft_ai.estimate_text_tokens("你好世界，这是一段测试文本"), 5)
        self.assertGreater(podcraft_ai.estimate_text_tokens("Hello world test"), 2)

    def test_call_cloud_llm_records_openai_and_gemini_usage(self):
        with tempfile.TemporaryDirectory() as tmpdir:
            usage_file = os.path.join(tmpdir, "ai_usage.jsonl")
            with patch.dict(os.environ, {"TAPWAVE_AI_USAGE_PATH": usage_file}):
                # 1) OpenAI/DeepSeek usage
                openai_resp = _FakeHttpResp(
                    {
                        "choices": [{"message": {"content": '{"ok": true}'}}],
                        "usage": {
                            "prompt_tokens": 120,
                            "completion_tokens": 35,
                            "total_tokens": 155,
                        },
                    }
                )
                with patch("urllib.request.urlopen", return_value=openai_resp):
                    out = podcraft_ai.call_cloud_llm(
                        "测试提示词",
                        {"provider": "deepseek", "apiKey": "sk-test", "model": "deepseek-chat"},
                        feature="shownotes_generate",
                    )
                self.assertEqual(out, '{"ok": true}')

                # 2) Gemini usageMetadata
                gemini_resp = _FakeHttpResp(
                    {
                        "candidates": [{"content": {"parts": [{"text": '{"summary": "ok"}'}]}}],
                        "usageMetadata": {
                            "promptTokenCount": 200,
                            "candidatesTokenCount": 80,
                            "totalTokenCount": 280,
                        },
                    }
                )
                with patch("urllib.request.urlopen", return_value=gemini_resp):
                    out2 = podcraft_ai.call_cloud_llm(
                        "测试 Gemini",
                        {"provider": "gemini", "apiKey": "gm-test", "model": "gemini-2.5-flash"},
                        feature="transcript_analysis",
                    )
                self.assertEqual(out2, '{"summary": "ok"}')

                # 3) Error recording
                with patch("urllib.request.urlopen", side_effect=RuntimeError("network down")):
                    with self.assertRaises(RuntimeError):
                        podcraft_ai.call_cloud_llm(
                            "失败调用",
                            {"provider": "openai", "apiKey": "oa-test", "model": "gpt-4o-mini"},
                            feature="live_insight",
                        )

            with open(usage_file, "r", encoding="utf-8") as fh:
                lines = [json.loads(line) for line in fh if line.strip()]

            self.assertEqual(len(lines), 3)
            self.assertEqual(lines[0]["feature"], "shownotes_generate")
            self.assertEqual(lines[0]["provider"], "deepseek")
            self.assertEqual(lines[0]["totalTokens"], 155)
            self.assertFalse(lines[0]["estimated"])

            self.assertEqual(lines[1]["feature"], "transcript_analysis")
            self.assertEqual(lines[1]["provider"], "gemini")
            self.assertEqual(lines[1]["totalTokens"], 280)
            self.assertFalse(lines[1]["estimated"])

            self.assertEqual(lines[2]["feature"], "live_insight")
            self.assertEqual(lines[2]["status"], "error")
            self.assertIn("network down", lines[2]["errorMessage"])
            self.assertTrue(lines[2]["estimated"])

    def test_prefer_cloud_proxy_ignores_client_key_and_resolves_proxy(self):
        resolved = podcraft_ai.resolve_effective_llm_config(
            {
                "llmConfig": {
                    "provider": "gemini",
                    "apiKey": "should-be-ignored",
                    "preferCloudProxy": True,
                    "model": "gemini-4-hydrogen",
                    "cloudProxyUrl": "https://voxtrim.pages.dev",
                }
            }
        )
        self.assertEqual(resolved["provider"], "gemini")
        self.assertEqual(resolved["apiKey"], "")
        self.assertTrue(resolved["preferCloudProxy"])
        self.assertEqual(resolved["cloudProxyUrl"], "https://voxtrim.pages.dev")

        proxy_resp = _FakeHttpResp(
            {
                "ok": True,
                "provider": "gemini",
                "model": "gemini-4-hydrogen",
                "content": '{"summary": "proxy-ok"}',
                "usage": {"inputTokens": 12, "outputTokens": 8, "totalTokens": 20},
            }
        )
        with tempfile.TemporaryDirectory() as tmpdir:
            usage_file = os.path.join(tmpdir, "ai_usage.jsonl")
            with patch.dict(os.environ, {"TAPWAVE_AI_USAGE_PATH": usage_file}):
                with patch("urllib.request.urlopen", return_value=proxy_resp) as mock_open:
                    out = podcraft_ai.call_cloud_llm(
                        "测试后端代理",
                        resolved,
                        feature="shownotes_generate",
                    )
                self.assertEqual(out, '{"summary": "proxy-ok"}')
                called_req = mock_open.call_args[0][0]
                self.assertEqual(called_req.full_url, "https://voxtrim.pages.dev/api/ai/chat")

    def test_asr_billing_ticket_and_settle_roundtrip(self):
        ticket_resp = _FakeHttpResp({"ok": True, "ticketId": "asrt-123", "frozenPoints": 120})
        settle_resp = _FakeHttpResp({"ok": True, "settledPoints": 100, "refundedFrozenPoints": 20})
        with patch("urllib.request.urlopen", side_effect=[ticket_resp, settle_resp]) as mock_open:
            t_res = podcraft_ai._request_asr_billing_ticket(
                cloud_proxy_url="https://voxtrim.pages.dev",
                auth_token="tok-abc",
                provider="deepseek",
                model="deepseek-asr",
                feature="asr_transcribe",
                estimated_duration_sec=60.0,
            )
            self.assertEqual(t_res["ticketId"], "asrt-123")
            req1 = mock_open.call_args_list[0][0][0]
            self.assertEqual(req1.get_header("Authorization"), "Bearer tok-abc")

            s_res = podcraft_ai._settle_asr_billing_ticket(
                cloud_proxy_url="https://voxtrim.pages.dev",
                auth_token="tok-abc",
                ticket_id="asrt-123",
                status="success",
                billed_duration_sec=50.0,
            )
            self.assertEqual(s_res["settledPoints"], 100)


if __name__ == "__main__":
    unittest.main()
