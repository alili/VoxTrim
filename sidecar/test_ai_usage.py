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


if __name__ == "__main__":
    unittest.main()
