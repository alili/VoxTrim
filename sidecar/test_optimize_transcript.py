import json
import os
import sys
import unittest
from unittest.mock import patch

sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))

import podcraft_ai


class TestOptimizeTranscript(unittest.TestCase):
    def test_align_corrected_text_preserves_unchanged_timestamps(self):
        orig_tokens = [
            {"id": "t1", "type": "word", "text": "欢", "startMs": 100, "endMs": 220, "sourceStartMs": 100, "sourceEndMs": 220},
            {"id": "t2", "type": "word", "text": "迎", "startMs": 220, "endMs": 360, "sourceStartMs": 220, "sourceEndMs": 360},
            {"id": "t3", "type": "word", "text": "来", "startMs": 360, "endMs": 480, "sourceStartMs": 360, "sourceEndMs": 480},
            {"id": "t4", "type": "word", "text": "到", "startMs": 480, "endMs": 600, "sourceStartMs": 480, "sourceEndMs": 600},
            {"id": "t5", "type": "word", "text": "生", "startMs": 600, "endMs": 760, "sourceStartMs": 600, "sourceEndMs": 760},
            {"id": "t6", "type": "word", "text": "财", "startMs": 760, "endMs": 920, "sourceStartMs": 760, "sourceEndMs": 920},
        ]

        aligned = podcraft_ai.align_corrected_text_to_tokens(
            orig_tokens=orig_tokens,
            corrected_text="欢迎来到声裁。",
            block_id="b1",
        )

        texts = [t["text"] for t in aligned]
        self.assertEqual("".join(texts), "欢迎来到声裁。")
        # 未修改的前四个字应精确保留原始时间戳
        self.assertEqual(aligned[0]["sourceStartMs"], 100)
        self.assertEqual(aligned[0]["sourceEndMs"], 220)
        self.assertEqual(aligned[3]["sourceStartMs"], 480)
        self.assertEqual(aligned[3]["sourceEndMs"], 600)
        # 被替换部分应标记为 ai_applied，且单调递增
        self.assertEqual(aligned[4]["correctedStatus"], "ai_applied")
        self.assertGreaterEqual(aligned[4]["sourceStartMs"], 600)
        for i in range(1, len(aligned)):
            self.assertGreaterEqual(aligned[i]["sourceStartMs"], aligned[i - 1]["sourceEndMs"])

    def test_handle_optimize_transcript_with_mock_llm_and_acoustic_envelope(self):
        import numpy as np

        # 构造 2 秒 16kHz 音频：前 300ms 静音，300ms~1400ms 为语音能量，1400ms~2000ms 静音
        sr = 16000
        samples = np.zeros(sr * 2, dtype=np.float32)
        t_axis = np.arange(int(sr * 1.1), dtype=np.float32) / sr
        samples[int(sr * 0.3) : int(sr * 1.4)] = 0.35 * np.sin(2.0 * np.pi * 220.0 * t_axis)

        fake_llm_json = json.dumps(
            {
                "items": [
                    {
                        "index": 0,
                        "correctedText": "声裁播客",
                        "reason": "同音词纠错：生财->声裁",
                    }
                ]
            },
            ensure_ascii=False,
        )

        payload = {
            "command": "optimize_transcript",
            "mode": "both",
            "glossary": ["声裁"],
            "tracks": [{"id": "trk_1", "name": "主播", "filePath": "/tmp/fake_host.wav"}],
            "llmConfig": {
                "provider": "deepseek",
                "apiKey": "sk-test-key",
                "model": "deepseek-chat",
            },
            "blocks": [
                {
                    "blockId": "blk_1",
                    "speakerId": "trk_1",
                    "speakerName": "主播",
                    "tokens": [
                        {"id": "w1", "type": "word", "text": "生", "startMs": 120, "endMs": 450},
                        {"id": "w2", "type": "word", "text": "财", "startMs": 450, "endMs": 800},
                        {"id": "w3", "type": "word", "text": "播", "startMs": 800, "endMs": 1150},
                        {"id": "w4", "type": "word", "text": "客", "startMs": 1150, "endMs": 1750},
                    ],
                }
            ],
        }

        with (
            patch("podcraft_ai.call_cloud_llm", return_value=fake_llm_json) as mock_llm,
            patch("podcraft_ai.os.path.isfile", return_value=True),
            patch("podcraft_ai.decode_audio_16khz_mono_f32", return_value=samples),
        ):
            res = podcraft_ai.handle_optimize_transcript(payload)

        self.assertTrue(mock_llm.called)
        self.assertEqual(res["engine"], "cloud_llm_and_acoustic")
        self.assertEqual(res["textOptimizedCount"], 1)
        self.assertTrue(res["acousticRefined"])
        self.assertEqual(len(res["diffs"]), 1)
        diff = res["diffs"][0]
        self.assertEqual(diff["optimizedText"], "声裁播客")
        self.assertTrue(diff["textChanged"])
        # 声学包络应将首字起音从 120ms 静音区推进到接近 300ms 有声区，并将尾字从 1750ms 静音拖尾收紧到接近 1400ms
        self.assertGreaterEqual(diff["optimizedStartMs"], 250)
        self.assertLessEqual(diff["optimizedEndMs"], 1500)

    def test_handle_optimize_transcript_local_only_fallback(self):
        payload = {
            "command": "optimize_transcript",
            "mode": "both",
            "tracks": [],
            "llmConfig": {"provider": "local_only", "forceLocalOnly": True},
            "blocks": [
                {
                    "blockId": "blk_1",
                    "speakerId": "trk_1",
                    "speakerName": "主播",
                    "tokens": [
                        {"id": "w1", "type": "word", "text": "测", "startMs": 100, "endMs": 200},
                        {"id": "w2", "type": "word", "text": "试", "startMs": 200, "endMs": 320},
                    ],
                }
            ],
        }
        res = podcraft_ai.handle_optimize_transcript(payload)
        self.assertEqual(res["engine"], "acoustic_envelope_only")
        self.assertIn("fallbackReason", res)
        self.assertEqual(res["totalBlocks"], 1)


if __name__ == "__main__":
    unittest.main()
