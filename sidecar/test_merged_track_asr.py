import os
import sys
import unittest
from unittest.mock import patch

import numpy as np

sys.path.insert(0, os.path.dirname(__file__))
import podcraft_ai


class TestMergedTrackAsr(unittest.TestCase):
    def test_mix_aligned_buffers_and_assign_tokens_by_energy(self):
        # Track 1 speaks at 0-1s, Track 2 speaks at 1-2s
        sr = 16000
        buf1 = np.zeros(sr * 2, dtype=np.float32)
        buf1[:sr] = 0.4
        buf2 = np.zeros(sr * 2, dtype=np.float32)
        buf2[sr:] = 0.5

        mixed, base_offset = podcraft_ai.mix_aligned_buffers_16k(
            {"sp_1": buf1, "sp_2": buf2},
            {"sp_1": 0, "sp_2": 0},
        )
        self.assertEqual(base_offset, 0)
        self.assertEqual(len(mixed), sr * 2)

        tokens = [
            {"id": "t1", "text": "你好", "startMs": 100, "endMs": 600, "type": "word"},
            {"id": "t2", "text": "世界", "startMs": 1100, "endMs": 1600, "type": "word"},
        ]
        assigned = podcraft_ai.assign_tokens_to_tracks_by_energy(
            tokens,
            {"sp_1": buf1, "sp_2": buf2},
            {"sp_1": 0, "sp_2": 0},
            ["sp_1", "sp_2"],
            base_offset_ms=base_offset,
        )
        self.assertEqual([t["text"] for t in assigned["sp_1"]], ["你好"])
        self.assertEqual([t["text"] for t in assigned["sp_2"]], ["世界"])

    def test_handle_transcribe_stems_merged_mode_calls_asr_once(self):
        sr = 16000
        buf1 = np.zeros(sr * 2, dtype=np.float32)
        buf1[:sr] = 0.35
        buf2 = np.zeros(sr * 2, dtype=np.float32)
        buf2[sr:] = 0.45

        calls = []

        def fake_transcribe(buf, *args, **kwargs):
            calls.append(len(buf))
            return [
                {"id": "w1", "text": "第一句", "startMs": 100, "endMs": 700, "type": "word"},
                {"id": "w2", "text": "第二句", "startMs": 1100, "endMs": 1700, "type": "word"},
            ]

        with (
            patch.object(
                podcraft_ai,
                "decode_audio_16khz_mono_f32",
                side_effect=[buf1, buf2],
            ),
            patch.object(
                podcraft_ai,
                "apply_cross_track_bleed_suppression",
                side_effect=lambda bufs, offsets: bufs,
            ),
            patch.object(
                podcraft_ai,
                "build_local_sherpa_recognizer",
                return_value=(None, None, "sense_voice_int8"),
            ),
            patch.object(
                podcraft_ai,
                "transcribe_buffer_with_sherpa",
                side_effect=fake_transcribe,
            ),
        ):
            res = podcraft_ai.handle_transcribe_stems(
                {
                    "recordingMode": "same_room_sync",
                    "asrConfig": {"provider": "local_sensevoice", "mergedTrackAsr": True},
                    "tracks": [
                        {"id": "sp_1", "name": "Host", "filePath": "/tmp/a.wav"},
                        {"id": "sp_2", "name": "Guest", "filePath": "/tmp/b.wav"},
                    ],
                }
            )

        self.assertTrue(res["ok"])
        self.assertTrue(res.get("mergedTrackAsr"))
        # Only 1 ASR call on the merged buffer instead of 2!
        self.assertEqual(len(calls), 1)
        self.assertEqual([t["text"] for t in res["tracks"]["sp_1"]["tokens"]], ["第一句"])
        self.assertEqual([t["text"] for t in res["tracks"]["sp_2"]["tokens"]], ["第二句"])


if __name__ == "__main__":
    unittest.main()
