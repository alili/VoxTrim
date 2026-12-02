#!/usr/bin/env python3
# -*- coding: utf-8 -*-
"""Unit & end-to-end tests for live_ws and live_session."""

from __future__ import annotations

import base64
import gzip
import hashlib
from http.server import BaseHTTPRequestHandler, HTTPServer
import io
import json
import os
import socketserver
import struct
import subprocess
import sys
import tempfile
import threading
import time
import unittest
from unittest import mock
import wave

import numpy as np

SIDECAR_DIR = os.path.dirname(os.path.abspath(__file__))
ROOT_DIR = os.path.dirname(SIDECAR_DIR)
if SIDECAR_DIR not in sys.path:
    sys.path.insert(0, SIDECAR_DIR)

os.environ.setdefault(
    "TAPWAVE_AI_USAGE_PATH",
    os.path.join(tempfile.gettempdir(), "voxtrim_test_live_session_ai_usage.jsonl"),
)

import live_ws  # noqa: E402
import live_session  # noqa: E402


def _read_wav_16k_int16(path: str) -> np.ndarray:
    with wave.open(path, "rb") as wf:
        sr = wf.getframerate()
        ch = wf.getnchannels()
        sw = wf.getsampwidth()
        raw = wf.readframes(wf.getnframes())
    if sw != 2:
        raise ValueError(f"Unsupported sample width {sw}")
    arr = np.frombuffer(raw, dtype="<i2")
    if ch > 1:
        arr = arr.reshape(-1, ch)[:, 0]
    if sr != 16000:
        n_out = max(1, int(round(len(arr) * 16000.0 / float(sr))))
        xp = np.linspace(0.0, 1.0, len(arr), endpoint=False)
        x = np.linspace(0.0, 1.0, n_out, endpoint=False)
        arr = np.interp(x, xp, arr.astype(np.float32)).astype("<i2")
    return arr


def _pack_server_ws_frame(opcode: int, payload: bytes) -> bytes:
    length = len(payload)
    hdr = bytearray([0x80 | (opcode & 0x0F)])
    if length < 126:
        hdr.append(length)
    elif length < 65536:
        hdr.append(126)
        hdr.extend(struct.pack(">H", length))
    else:
        hdr.append(127)
        hdr.extend(struct.pack(">Q", length))
    return bytes(hdr) + payload


def _read_client_ws_frame(sock) -> tuple[int, bytes]:
    def exact(n: int) -> bytes:
        buf = bytearray()
        while len(buf) < n:
            c = sock.recv(n - len(buf))
            if not c:
                raise EOFError()
            buf.extend(c)
        return bytes(buf)

    b1, b2 = exact(2)
    opcode = b1 & 0x0F
    masked = bool(b2 & 0x80)
    length = b2 & 0x7F
    if length == 126:
        (length,) = struct.unpack(">H", exact(2))
    elif length == 127:
        (length,) = struct.unpack(">Q", exact(8))
    mask = exact(4) if masked else b""
    payload = exact(length) if length > 0 else b""
    if masked and payload:
        payload = bytes(b ^ mask[i & 3] for i, b in enumerate(payload))
    return opcode, payload


def _build_volc_server_response(payload_obj: dict, is_last: bool = False, with_seq: bool = False) -> bytes:
    raw = json.dumps(payload_obj, ensure_ascii=False).encode("utf-8")
    gz = gzip.compress(raw)
    flags = (live_ws.FLAG_LAST_PACKAGE if is_last else 0) | (live_ws.FLAG_HAS_SEQUENCE if with_seq else 0)
    b0 = 0x11
    b1 = (live_ws.MSG_FULL_SERVER_RESPONSE << 4) | flags
    b2 = (live_ws.SER_JSON << 4) | live_ws.COMP_GZIP
    head = bytes([b0, b1, b2, 0])
    if with_seq:
        head += struct.pack(">i", 1)
    return head + struct.pack(">I", len(gz)) + gz


def _build_volc_error_frame(code: int, message: str) -> bytes:
    msg_b = message.encode("utf-8")
    head = bytes([0x11, (live_ws.MSG_ERROR_RESPONSE << 4) | 0, 0, 0])
    return head + struct.pack(">II", code, len(msg_b)) + msg_b


class LiveWsCodecTests(unittest.TestCase):
    def test_volc_frame_roundtrip_and_error(self) -> None:
        req = {"user": {"uid": "u1"}, "request": {"enable_itn": True}}
        frame = live_ws.build_full_client_request(req)
        self.assertEqual(frame[0], 0x11)
        self.assertEqual((frame[1] >> 4) & 0x0F, live_ws.MSG_FULL_CLIENT_REQUEST)
        (plen,) = struct.unpack(">I", frame[4:8])
        decoded = json.loads(gzip.decompress(frame[8 : 8 + plen]).decode("utf-8"))
        self.assertEqual(decoded, req)

        srv_bytes = _build_volc_server_response({"result": {"text": "你好"}}, is_last=True, with_seq=True)
        parsed = live_ws.parse_volc_frame(srv_bytes)
        self.assertEqual(parsed["kind"], "response")
        self.assertTrue(parsed["isLast"])
        self.assertEqual(parsed["seq"], 1)
        self.assertEqual(parsed["payload"]["result"]["text"], "你好")

        err_bytes = _build_volc_error_frame(45000001, "invalid param")
        err_parsed = live_ws.parse_volc_frame(err_bytes)
        self.assertEqual(err_parsed["kind"], "error")
        self.assertEqual(err_parsed["code"], 45000001)
        self.assertEqual(err_parsed["message"], "invalid param")

    def test_simple_websocket_handshake_ping_and_binary(self) -> None:
        captured_headers: dict[str, str] = {}

        class Handler(socketserver.BaseRequestHandler):
            def handle(self) -> None:
                raw = bytearray()
                while b"\r\n\r\n" not in raw:
                    raw.extend(self.request.recv(4096))
                lines = bytes(raw).decode("utf-8").split("\r\n")
                for ln in lines[1:]:
                    if ":" in ln:
                        k, v = ln.split(":", 1)
                        captured_headers[k.strip().lower()] = v.strip()
                ws_key = captured_headers["sec-websocket-key"]
                accept = base64.b64encode(
                    hashlib.sha1((ws_key + live_ws.WS_MAGIC_GUID).encode("ascii")).digest()
                ).decode("ascii")
                resp = (
                    "HTTP/1.1 101 Switching Protocols\r\n"
                    "Upgrade: websocket\r\n"
                    "Connection: Upgrade\r\n"
                    f"Sec-WebSocket-Accept: {accept}\r\n\r\n"
                )
                self.request.sendall(resp.encode("ascii"))
                op, payload = _read_client_ws_frame(self.request)
                assert op == 0x2
                self.request.sendall(_pack_server_ws_frame(0x9, b"ping"))
                pong_op, pong_payload = _read_client_ws_frame(self.request)
                assert pong_op == 0xA
                assert pong_payload == b"ping"
                self.request.sendall(_pack_server_ws_frame(0x2, payload + b"!"))
                self.request.sendall(_pack_server_ws_frame(0x8, struct.pack(">H", 1000)))

        class ReuseServer(socketserver.ThreadingTCPServer):
            allow_reuse_address = True

        srv = ReuseServer(("127.0.0.1", 0), Handler)
        port = srv.server_address[1]
        t = threading.Thread(target=srv.serve_forever, daemon=True)
        t.start()
        try:
            ws = live_ws.SimpleWebSocket.connect(
                f"ws://127.0.0.1:{port}/api/v3/sauc/bigmodel_async",
                headers={"X-Api-Key": "test-key"},
                timeout=3.0,
            )
            ws.send_binary(b"hello")
            op, data = ws.recv()
            self.assertEqual(op, 0x2)
            self.assertEqual(data, b"hello!")
            with self.assertRaises(live_ws.WsClosed):
                ws.recv()
            self.assertEqual(captured_headers.get("x-api-key"), "test-key")
        finally:
            srv.shutdown()
            srv.server_close()


class LiveSessionLogicTests(unittest.TestCase):
    def test_utterance_tracker_partial_and_definite_dedup(self) -> None:
        tr = live_session.UtteranceTracker(offset_ms=5000)
        finals, partial = tr.process_payload(
            {
                "result": {
                    "utterances": [
                        {"text": "你好", "start_time": 100, "end_time": 600, "definite": False}
                    ]
                }
            }
        )
        self.assertEqual(finals, [])
        self.assertEqual(partial["text"], "你好")
        self.assertEqual(partial["startMs"], 5100)

        finals2, partial2 = tr.process_payload(
            {
                "result": {
                    "utterances": [
                        {
                            "text": "你好世界。",
                            "start_time": 100,
                            "end_time": 1200,
                            "definite": True,
                            "speaker_id": "2",
                        }
                    ]
                }
            }
        )
        self.assertEqual(len(finals2), 1)
        self.assertEqual(finals2[0]["startMs"], 5100)
        self.assertEqual(finals2[0]["endMs"], 6200)
        self.assertEqual(finals2[0]["cloudSpeakerId"], "2")
        self.assertIsNone(partial2)

        # Duplicate definite is ignored
        finals3, _ = tr.process_payload(
            {
                "result": {
                    "utterances": [
                        {"text": "你好世界。", "start_time": 100, "end_time": 1200, "definite": True}
                    ]
                }
            }
        )
        self.assertEqual(finals3, [])

    def test_speaker_resolver_voiceprint_and_manual_assign(self) -> None:
        wav1 = os.path.join(
            ROOT_DIR,
            "models/sherpa-onnx-sense-voice-zh-en-ja-ko-yue-int8-2024-07-17/test_wavs/zh.wav",
        )
        wav2 = os.path.join(
            ROOT_DIR,
            "models/sherpa-onnx-paraformer-zh-small-2024-03-09/test_wavs/1.wav",
        )
        self.assertTrue(os.path.isfile(wav1))
        self.assertTrue(os.path.isfile(wav2))

        a1 = _read_wav_16k_int16(wav1)
        a2 = _read_wav_16k_int16(wav2)
        combined = np.concatenate([a1, a2])

        speakers = [
            {"id": "host", "name": "主持人", "role": "self"},
            {"id": "guest", "name": "嘉宾", "role": "counterpart"},
        ]
        res = live_session.SpeakerResolver(speakers=speakers, first_speaker_id="host")
        res.append_audio(combined)

        dur1_ms = int(len(a1) * 1000 / 16000)
        dur2_ms = int(len(a2) * 1000 / 16000)

        s1, lbl1, src1 = res.resolve("u_1", 0, min(dur1_ms, 2500))
        s2, lbl2, src2 = res.resolve("u_2", dur1_ms, dur1_ms + min(dur2_ms, 2500))
        self.assertEqual(src1, "voiceprint")
        self.assertEqual(src2, "voiceprint")
        self.assertEqual(s1, "host")
        self.assertNotEqual(lbl1, lbl2)
        self.assertEqual(s2, "guest")

        # Reassign u_2 to host with apply_to_label=True
        upd = res.assign("u_2", "host", apply_to_label=True)
        self.assertEqual(upd["speakerId"], "host")
        # Another segment from wav2 should now follow the updated label_map
        s3, lbl3, _ = res.resolve("u_3", dur1_ms + 100, dur1_ms + min(dur2_ms, 2600))
        self.assertEqual(lbl3, lbl2)
        self.assertEqual(s3, "host")

    def test_should_trigger_and_normalize_insight(self) -> None:
        self.assertFalse(live_session.should_trigger_insight(10.0, 0.0, 0, 0))
        self.assertTrue(live_session.should_trigger_insight(20.0, 0.0, 130, 0))
        self.assertTrue(live_session.should_trigger_insight(10.0, 0.0, 65, 65))
        self.assertTrue(live_session.should_trigger_insight(61.0, 0.0, 20, 0))
        self.assertTrue(live_session.should_trigger_insight(2.0, 0.0, 0, 0, manual=True))

        raw = {
            "profile": {
                "background": [{"text": "a" * 120, "evidenceMs": 1000}],
                "stories": [{"title": "创业故事", "gist": "曾连续失败两次", "evidenceMs": 2000}],
                "viewpoints": [{"claim": "产品优先", "support": "用户留存更重要", "evidenceMs": 3000}],
                "sales": {"painPoints": ["效率低"]},
            },
            "questions": [
                {"type": "deepen", "text": "那次失败后你们怎么调整？", "why": "挖转折点", "relatedTo": "创业故事"},
                {"type": "follow_up", "text": "跳过这个问题", "why": "测试过滤", "relatedTo": ""},
                {"type": "handle_objection", "text": "预算怎么看？", "why": "销售类型", "relatedTo": ""},
            ],
            "turnSummaries": [
                {"speakerId": "host", "startMs": 100, "summary": "旧摘要应过滤"},
                {"speakerId": "guest", "startMs": 5000, "summary": "分享早期创业教训"},
            ],
            "keyPoints": ["要点1"],
            "outlineCoverage": [{"id": "o1", "status": "covered", "note": "已聊到"}],
        }
        norm = live_session.normalize_live_insight(
            raw,
            scenario="interview",
            dismissed_texts=["跳过这个问题"],
            last_summarized_ms=1000,
            valid_speaker_ids=["host", "guest"],
            outline_items=[{"id": "o1", "text": "创业经历"}],
        )
        self.assertNotIn("sales", norm["profile"])
        self.assertEqual(len(norm["profile"]["background"][0]["text"]), 80)
        self.assertEqual(len(norm["questions"]), 2)
        self.assertEqual(norm["questions"][1]["type"], "follow_up")
        self.assertEqual(len(norm["turnSummaries"]), 1)
        self.assertEqual(norm["turnSummaries"][0]["startMs"], 5000)

    def test_end_to_end_live_session_with_mock_ws_and_llm(self) -> None:
        # 1. Mock LLM HTTP server
        class MockLlmHandler(BaseHTTPRequestHandler):
            def log_message(self, format: str, *args) -> None:  # noqa: A002
                pass

            def do_POST(self) -> None:  # noqa: N802
                length = int(self.headers.get("Content-Length", "0"))
                body = json.loads(self.rfile.read(length).decode("utf-8"))
                user_msg = body["messages"][-1]["content"]
                if "最终会议总结" in user_msg:
                    content = json.dumps(
                        {
                            "overview": "本次采访围绕实时语音副驾展开。",
                            "keyTakeaways": ["低延迟很关键"],
                            "nextSteps": ["补充多语言测试"],
                        },
                        ensure_ascii=False,
                    )
                else:
                    content = json.dumps(
                        {
                            "profile": {
                                "background": [{"text": "播客创作者", "evidenceMs": 500}],
                                "stories": [],
                                "viewpoints": [{"claim": "实时提示有用", "support": "减少冷场", "evidenceMs": 800}],
                            },
                            "questions": [
                                {"type": "deepen", "text": "最常遇到什么冷场？", "why": "了解痛点", "relatedTo": "观点"}
                            ],
                            "turnSummaries": [{"speakerId": "guest", "startMs": 100, "summary": "介绍了录制痛点"}],
                            "keyPoints": ["实时提问能减少冷场"],
                            "outlineCoverage": [{"id": "o1", "status": "covered", "note": "已提及"}],
                        },
                        ensure_ascii=False,
                    )
                resp_bytes = json.dumps({"choices": [{"message": {"content": content}}]}).encode("utf-8")
                self.send_response(200)
                self.send_header("Content-Type", "application/json")
                self.send_header("Content-Length", str(len(resp_bytes)))
                self.end_headers()
                self.wfile.write(resp_bytes)

        llm_srv = HTTPServer(("127.0.0.1", 0), MockLlmHandler)
        llm_port = llm_srv.server_address[1]
        threading.Thread(target=llm_srv.serve_forever, daemon=True).start()

        # 2. Mock Volcengine WS server
        class MockWsHandler(socketserver.BaseRequestHandler):
            def handle(self) -> None:
                raw = bytearray()
                while b"\r\n\r\n" not in raw:
                    raw.extend(self.request.recv(4096))
                hdrs = {}
                for ln in bytes(raw).decode("utf-8").split("\r\n")[1:]:
                    if ":" in ln:
                        k, v = ln.split(":", 1)
                        hdrs[k.strip().lower()] = v.strip()
                accept = base64.b64encode(
                    hashlib.sha1((hdrs["sec-websocket-key"] + live_ws.WS_MAGIC_GUID).encode("ascii")).digest()
                ).decode("ascii")
                self.request.sendall(
                    (
                        "HTTP/1.1 101 Switching Protocols\r\nUpgrade: websocket\r\nConnection: Upgrade\r\n"
                        f"Sec-WebSocket-Accept: {accept}\r\n\r\n"
                    ).encode("ascii")
                )
                sent_final = False
                while True:
                    try:
                        op, payload = _read_client_ws_frame(self.request)
                    except EOFError:
                        break
                    if op == 0x8:
                        break
                    if len(payload) >= 4:
                        msg_type = (payload[1] >> 4) & 0x0F
                        flags = payload[1] & 0x0F
                        if msg_type == live_ws.MSG_AUDIO_ONLY_REQUEST and not sent_final:
                            sent_final = True
                            srv_frame = _build_volc_server_response(
                                {
                                    "result": {
                                        "utterances": [
                                            {
                                                "text": "我们平时采访经常担心聊偏或者冷场。",
                                                "start_time": 100,
                                                "end_time": 1800,
                                                "definite": True,
                                                "speaker_id": "1",
                                            }
                                        ]
                                    }
                                },
                                is_last=False,
                            )
                            self.request.sendall(_pack_server_ws_frame(0x2, srv_frame))
                        if flags & live_ws.FLAG_LAST_PACKAGE:
                            last_frame = _build_volc_server_response({"result": {}}, is_last=True)
                            self.request.sendall(_pack_server_ws_frame(0x2, last_frame))
                            break

        class ReuseWsServer(socketserver.ThreadingTCPServer):
            allow_reuse_address = True

        ws_srv = ReuseWsServer(("127.0.0.1", 0), MockWsHandler)
        ws_port = ws_srv.server_address[1]
        threading.Thread(target=ws_srv.serve_forever, daemon=True).start()

        with tempfile.TemporaryDirectory() as tmpdir:
            env = dict(os.environ)
            env["TAPWAVE_LIVE_WS_URL"] = f"ws://127.0.0.1:{ws_port}/api/v3/sauc/bigmodel_async"
            script = os.path.join(SIDECAR_DIR, "podcraft_ai.py")
            proc = subprocess.Popen(
                [sys.executable, "-u", script, "live"],
                stdin=subprocess.PIPE,
                stdout=subprocess.PIPE,
                stderr=subprocess.PIPE,
                text=True,
                env=env,
            )
            assert proc.stdin is not None and proc.stdout is not None

            start_cmd = {
                "type": "start",
                "sessionId": "test_e2e",
                "outputDir": tmpdir,
                "asrEngine": "volcengine",
                "scenario": "interview",
                "title": "端到端测试",
                "prep": {
                    "topic": "播客采访",
                    "goals": "验证实时流程",
                    "counterpartName": "嘉宾",
                    "counterpartBackground": "",
                    "outline": [{"id": "o1", "text": "采访痛点"}],
                },
                "speakers": [
                    {"id": "host", "name": "我", "role": "self"},
                    {"id": "guest", "name": "嘉宾", "role": "counterpart"},
                ],
                "firstSpeakerId": "guest",
                "asrConfig": {"volcApiKey": "dummy-key"},
                "llmConfig": {
                    "provider": "openai",
                    "apiKey": "dummy-llm",
                    "baseUrl": f"http://127.0.0.1:{llm_port}/v1",
                    "model": "mock-model",
                },
                "hotwords": [],
            }
            proc.stdin.write(json.dumps(start_cmd) + "\n")
            proc.stdin.flush()

            pcm_b64 = base64.b64encode(np.zeros(1600, dtype="<i2").tobytes()).decode("ascii")
            for seq in range(3):
                proc.stdin.write(json.dumps({"type": "audio", "pcm": pcm_b64, "seq": seq}) + "\n")
                proc.stdin.flush()
                time.sleep(0.05)

            time.sleep(0.3)
            proc.stdin.write(json.dumps({"type": "request_insight"}) + "\n")
            proc.stdin.flush()
            time.sleep(0.4)
            proc.stdin.write(json.dumps({"type": "stop"}) + "\n")
            proc.stdin.flush()

            out_lines, stderr_txt = proc.communicate(timeout=15)
            events = [json.loads(ln) for ln in out_lines.splitlines() if ln.strip()]
            types = [e.get("type") for e in events]

            self.assertEqual(proc.returncode, 0, msg=stderr_txt)
            self.assertIn("ready", types)
            self.assertIn("final", types)
            self.assertIn("insight_request", types)
            self.assertIn("insight", types)
            self.assertLess(types.index("insight_request"), types.index("insight"))
            self.assertIn("final_summary", types)
            self.assertEqual(types[-1], "stopped")

            self.assertTrue(os.path.isfile(os.path.join(tmpdir, "recording.wav")))
            self.assertTrue(os.path.isfile(os.path.join(tmpdir, "session.json")))

        llm_srv.shutdown()
        llm_srv.server_close()
        ws_srv.shutdown()
        ws_srv.server_close()

    def test_local_streaming_asr_transcribes_zh_wav(self) -> None:
        wav_path = os.path.join(
            ROOT_DIR,
            "models/sherpa-onnx-sense-voice-zh-en-ja-ko-yue-int8-2024-07-17/test_wavs/zh.wav",
        )
        if not os.path.isfile(wav_path) or not os.path.isfile(
            os.path.join(ROOT_DIR, "models/silero_vad.onnx")
        ):
            self.skipTest("Local ASR models not present")

        samples = _read_wav_16k_int16(wav_path)
        finals: list[dict] = []
        errors: list[tuple[str, bool]] = []
        statuses: list[str] = []

        asr = live_session.LocalStreamingAsr(
            asr_config={},
            hotwords=[],
            on_status=lambda st, _m: statuses.append(st),
            on_partial=lambda _p: None,
            on_final=lambda f: finals.append(f),
            on_error=lambda m, fatal: errors.append((m, fatal)),
            get_session_ms=lambda: int(len(samples) * 1000 // 16000),
        )
        asr.start()
        for idx in range(0, len(samples), 1600):
            asr.push_audio(samples[idx : idx + 1600].tobytes())
        # Pad 1.5s silence so VAD closes final segment
        silence = np.zeros(1600, dtype="<i2").tobytes()
        for _ in range(15):
            asr.push_audio(silence)
        asr.stop(timeout_sec=10.0)

        self.assertEqual(errors, [])
        self.assertIn("connected", statuses)
        self.assertGreaterEqual(len(finals), 1)
        joined = "".join(f["text"] for f in finals)
        self.assertTrue(any("\u4e00" <= ch <= "\u9fff" for ch in joined), msg=f"Got: {joined}")
        self.assertLess(finals[0]["startMs"], finals[0]["endMs"])

    def test_auto_mode_falls_back_to_local_on_403(self) -> None:
        wav_path = os.path.join(
            ROOT_DIR,
            "models/sherpa-onnx-sense-voice-zh-en-ja-ko-yue-int8-2024-07-17/test_wavs/zh.wav",
        )
        if not os.path.isfile(wav_path) or not os.path.isfile(
            os.path.join(ROOT_DIR, "models/silero_vad.onnx")
        ):
            self.skipTest("Local ASR models not present")

        class Reject403Handler(socketserver.BaseRequestHandler):
            def handle(self) -> None:
                raw = bytearray()
                while b"\r\n\r\n" not in raw:
                    c = self.request.recv(4096)
                    if not c:
                        break
                    raw.extend(c)
                body = b'{"error":"requested resource not granted"}'
                resp = (
                    b"HTTP/1.1 403 Forbidden\r\n"
                    b"Content-Type: application/json\r\n"
                    + f"Content-Length: {len(body)}\r\n\r\n".encode("ascii")
                    + body
                )
                self.request.sendall(resp)

        class Reuse403Server(socketserver.ThreadingTCPServer):
            allow_reuse_address = True

        srv = Reuse403Server(("127.0.0.1", 0), Reject403Handler)
        port = srv.server_address[1]
        threading.Thread(target=srv.serve_forever, daemon=True).start()

        samples = _read_wav_16k_int16(wav_path)
        try:
            with tempfile.TemporaryDirectory() as tmpdir:
                env = dict(os.environ)
                env["TAPWAVE_LIVE_WS_URL"] = f"ws://127.0.0.1:{port}/api/v3/sauc/bigmodel_async"
                script = os.path.join(SIDECAR_DIR, "podcraft_ai.py")
                proc = subprocess.Popen(
                    [sys.executable, "-u", script, "live"],
                    stdin=subprocess.PIPE,
                    stdout=subprocess.PIPE,
                    stderr=subprocess.PIPE,
                    text=True,
                    env=env,
                )
                assert proc.stdin is not None
                start_cmd = {
                    "type": "start",
                    "sessionId": "test_403_fallback",
                    "outputDir": tmpdir,
                    "asrEngine": "auto",
                    "scenario": "interview",
                    "title": "403 回退测试",
                    "prep": {},
                    "speakers": [
                        {"id": "host", "name": "我", "role": "self"},
                        {"id": "guest", "name": "嘉宾", "role": "counterpart"},
                    ],
                    "firstSpeakerId": "guest",
                    "asrConfig": {"volcApiKey": "dummy-key"},
                    "llmConfig": {"provider": "local_only"},
                    "hotwords": [],
                }
                proc.stdin.write(json.dumps(start_cmd) + "\n")
                proc.stdin.flush()

                for idx in range(0, len(samples), 1600):
                    b64 = base64.b64encode(samples[idx : idx + 1600].tobytes()).decode("ascii")
                    proc.stdin.write(json.dumps({"type": "audio", "pcm": b64, "seq": idx}) + "\n")
                    proc.stdin.flush()
                    time.sleep(0.01)

                silence_b64 = base64.b64encode(np.zeros(1600, dtype="<i2").tobytes()).decode("ascii")
                for _ in range(15):
                    proc.stdin.write(json.dumps({"type": "audio", "pcm": silence_b64, "seq": 999}) + "\n")
                    proc.stdin.flush()
                    time.sleep(0.01)

                time.sleep(1.0)
                proc.stdin.write(json.dumps({"type": "stop"}) + "\n")
                proc.stdin.flush()

                out_lines, stderr_txt = proc.communicate(timeout=25)
                events = [json.loads(ln) for ln in out_lines.splitlines() if ln.strip()]
                types = [e.get("type") for e in events]

                self.assertEqual(proc.returncode, 0, msg=stderr_txt)
                self.assertIn("engine", types)
                eng_ev = [e for e in events if e.get("type") == "engine"][0]
                self.assertEqual(eng_ev.get("asrEngine"), "local_sensevoice")
                self.assertFalse(any(e.get("type") == "error" and e.get("fatal") for e in events))
                finals = [e for e in events if e.get("type") == "final"]
                self.assertGreaterEqual(len(finals), 1)
                self.assertEqual(types[-1], "stopped")
        finally:
            srv.shutdown()
            srv.server_close()

    def test_streaming_transcript_corrector_with_mock_sse(self) -> None:
        import http.server

        class MockSseHandler(http.server.BaseHTTPRequestHandler):
            def do_POST(self) -> None:
                length = int(self.headers.get("Content-Length", "0"))
                _ = self.rfile.read(length)
                self.send_response(200)
                self.send_header("Content-Type", "text/event-stream; charset=utf-8")
                self.end_headers()
                chunks = ["我们今天", "聊聊", "点波播客工作流。"]
                for ch in chunks:
                    payload = {"choices": [{"delta": {"content": ch}}]}
                    self.wfile.write(f"data: {json.dumps(payload, ensure_ascii=False)}\n\n".encode("utf-8"))
                    self.wfile.flush()
                    time.sleep(0.07)
                self.wfile.write(b"data: [DONE]\n\n")
                self.wfile.flush()

            def log_message(self, fmt: str, *args: object) -> None:
                return

        srv = http.server.ThreadingHTTPServer(("127.0.0.1", 0), MockSseHandler)
        port = srv.server_address[1]
        t = threading.Thread(target=srv.serve_forever, daemon=True)
        t.start()
        try:
            events: list[tuple[str, str, str, str]] = []
            corrector = live_session.LiveTranscriptCorrector(
                llm_config={
                    "provider": "deepseek",
                    "apiKey": "sk-mock-stream",
                    "baseUrl": f"http://127.0.0.1:{port}/v1",
                    "model": "deepseek-chat",
                },
                topic="播客剪辑",
                hotwords=["点波", "播客工作流"],
                enabled=True,
                on_correction=lambda uid, st, cor, raw: events.append((uid, st, cor, raw)),
            )
            corrector.start()
            corrector.enqueue({"id": "u_1", "text": "我们今天聊聊点波波客工作流"})
            time.sleep(0.5)
            corrector.stop(timeout_sec=3.0)

            statuses = [e[1] for e in events]
            self.assertIn("streaming", statuses)
            self.assertIn("done", statuses)
            done_ev = [e for e in events if e[1] == "done"][-1]
            self.assertEqual(done_ev[2], "我们今天聊聊点波播客工作流。")
            self.assertEqual(done_ev[3], "我们今天聊聊点波波客工作流")
        finally:
            srv.shutdown()
            srv.server_close()

    def test_listen_scenario_prompt_and_single_speaker_resolver(self) -> None:
        self.assertIn("listen", live_session.SCENARIO_SYSTEM_PROMPTS)
        resolver = live_session.SpeakerResolver(
            speakers=[{"id": "spk_other_1", "name": "主讲人", "role": "counterpart"}],
            first_speaker_id="spk_other_1",
        )
        self.assertEqual(resolver.max_clusters, 1)
        prompt = live_session.build_live_insight_prompt(
            {
                "scenario": "listen",
                "prep": {
                    "topic": "AI Agent 工程化",
                    "counterpartName": "李四",
                    "counterpartBackground": "架构师",
                    "outline": [{"id": "ol_1", "text": "成本如何优化", "status": "not_started"}],
                },
                "speakers": [{"id": "spk_other_1", "name": "李四", "role": "counterpart"}],
                "utterances": [
                    {
                        "id": "u_1",
                        "speakerId": "spk_other_1",
                        "startMs": 1000,
                        "text": "今天分享三个工程实践，核心是通过缓存降低延迟。",
                    }
                ],
                "lastSummarizedMs": -1,
                "prevInsight": {},
                "adoptedQuestions": [],
                "dismissedQuestions": [],
            }
        )
        self.assertIn("主讲人/嘉宾: 李四", prompt)
        self.assertIn("讲座议程 / 关注问题", prompt)
        self.assertIn("Q&A", prompt)

    def test_speaker_resolver_add_and_assign_speaker(self) -> None:
        resolver = live_session.SpeakerResolver(
            speakers=[
                {"id": "spk_self", "name": "我", "role": "self"},
                {"id": "spk_other", "name": "嘉宾A", "role": "counterpart"},
            ],
            first_speaker_id="spk_self",
        )
        resolver.resolve("u_1", 0, 500, cloud_speaker_id="1")
        added = resolver.add_speaker("spk_guest_2", "嘉宾B", "counterpart")
        self.assertEqual(added["id"], "spk_guest_2")
        self.assertIn("spk_guest_2", resolver.speaker_ids)

        upd = resolver.assign("u_1", "spk_guest_2", apply_to_label=True)
        self.assertIsNotNone(upd)
        assert upd is not None
        self.assertEqual(upd["speakerId"], "spk_guest_2")
        self.assertEqual(upd["speakerSource"], "manual")

    def test_speaker_resolver_auto_discover_in_chat_mode(self) -> None:
        resolver = live_session.SpeakerResolver(
            speakers=[{"id": "spk_1", "name": "发言人 1", "role": "counterpart"}],
            first_speaker_id="spk_1",
            auto_discover=True,
        )
        s1, _, _ = resolver.resolve("u_1", 0, 500, cloud_speaker_id="1")
        self.assertEqual(s1, "spk_1")
        self.assertEqual(resolver.pop_newly_added_speakers(), [])

        s2, _, _ = resolver.resolve("u_2", 600, 1200, cloud_speaker_id="2")
        self.assertEqual(s2, "spk_2")
        added_2 = resolver.pop_newly_added_speakers()
        self.assertEqual(len(added_2), 1)
        self.assertEqual(added_2[0]["name"], "发言人 2")

        s3, _, _ = resolver.resolve("u_3", 1300, 1800, cloud_speaker_id="3")
        self.assertEqual(s3, "spk_3")
        added_3 = resolver.pop_newly_added_speakers()
        self.assertEqual(len(added_3), 1)
        self.assertEqual(added_3[0]["name"], "发言人 3")
        self.assertEqual(len(resolver.speakers), 3)

    def test_scenario_prompt_adaptations(self) -> None:
        # 1. Dialogue without host
        dialogue_prompt = live_session.build_live_insight_prompt(
            {
                "scenario": "dialogue",
                "prep": {"topic": "AI 趋势", "hasHost": False},
                "speakers": [
                    {"id": "spk_other_1", "name": "嘉宾甲", "role": "counterpart"},
                    {"id": "spk_other_2", "name": "嘉宾乙", "role": "counterpart"},
                    {"id": "spk_other_3", "name": "嘉宾丙", "role": "counterpart"},
                ],
                "utterances": [
                    {"id": "u1", "speakerId": "spk_other_1", "startMs": 1000, "text": "我觉得模型变小了。"}
                ],
                "lastSummarizedMs": -1,
            }
        )
        self.assertIn("无主持人", dialogue_prompt)
        self.assertIn("固定 3 人", dialogue_prompt)
        self.assertIn("嘉宾甲(对谈嘉宾)", dialogue_prompt)

        # 2. Interview with 1 interviewer and multiple respondents
        interview_prompt = live_session.build_live_insight_prompt(
            {
                "scenario": "interview",
                "prep": {"topic": "创业复盘"},
                "speakers": [
                    {"id": "spk_self", "name": "主持人", "role": "self"},
                    {"id": "spk_other_1", "name": "张三", "role": "counterpart"},
                    {"id": "spk_other_2", "name": "李四", "role": "counterpart"},
                ],
                "utterances": [
                    {"id": "u1", "speakerId": "spk_self", "startMs": 1000, "text": "当时怎么起步的？"},
                    {"id": "u2", "speakerId": "spk_other_1", "startMs": 3000, "text": "我们从开源起步。"},
                ],
                "lastSummarizedMs": -1,
            }
        )
        self.assertIn("1位主提问人 + 2位回答人/讲述人", interview_prompt)
        self.assertIn("张三, 李四", interview_prompt)

        # 3. Listen/keynote mode filtering private discussion
        listen_prompt = live_session.build_live_insight_prompt(
            {
                "scenario": "listen",
                "prep": {"topic": "架构分享", "captureAudience": True},
                "speakers": [
                    {"id": "spk_other_1", "name": "王讲师", "role": "counterpart", "speakerKind": "keynote"},
                    {"id": "spk_audience", "name": "提问/私下讨论", "role": "self", "speakerKind": "audience"},
                ],
                "utterances": [
                    {"id": "u1", "speakerId": "spk_other_1", "startMs": 1000, "text": "核心是异步队列解耦。"},
                    {"id": "u2", "speakerId": "spk_audience", "startMs": 3000, "text": "待会中午吃什么？"},
                ],
                "lastSummarizedMs": -1,
            }
        )
        self.assertIn("主要提取主讲人", listen_prompt)
        self.assertIn("私下讨论", listen_prompt)
        self.assertIn("王讲师(主讲人)", listen_prompt)
        self.assertIn("提问/私下讨论(现场提问/私下讨论)", listen_prompt)

    def test_target_fields_prompt_and_normalize(self) -> None:
        tf_list = [
            {"id": "tf_1", "label": "预算范围"},
            {"id": "tf_2", "label": "上线时间"},
        ]
        prompt = live_session.build_live_insight_prompt(
            {
                "scenario": "sales",
                "prep": {"topic": "企业采购", "targetFields": tf_list},
                "speakers": [
                    {"id": "spk_self", "name": "销售", "role": "self"},
                    {"id": "spk_other_1", "name": "王总", "role": "counterpart"},
                ],
                "utterances": [
                    {"id": "u1", "speakerId": "spk_other_1", "startMs": 2000, "text": "今年大概有50万预算。"}
                ],
                "lastSummarizedMs": -1,
            }
        )
        self.assertIn("希望获取的关键信息 / 字段清单", prompt)
        self.assertIn("tf_1: 预算范围", prompt)
        self.assertIn("targetField", prompt)

        norm1 = live_session.normalize_live_insight(
            {
                "profile": {},
                "questions": [
                    {
                        "type": "advance",
                        "text": "您期望大概什么时候上线这套系统？",
                        "why": "确认交付周期",
                        "relatedTo": "项目排期",
                        "targetField": "上线时间",
                    }
                ],
                "targetFieldUpdates": [
                    {"id": "tf_1", "status": "captured", "value": "约50万", "evidenceMs": 2000},
                    {"id": "tf_2", "status": "missing", "value": "", "evidenceMs": 0},
                ],
            },
            scenario="sales",
            target_fields=tf_list,
        )
        self.assertEqual(norm1["questions"][0]["targetField"], "上线时间")
        self.assertEqual(norm1["targetFieldUpdates"][0]["status"], "captured")
        self.assertEqual(norm1["targetFieldUpdates"][0]["value"], "约50万")

        # Subsequent update should preserve previously captured field even if LLM returns missing
        norm2 = live_session.normalize_live_insight(
            {
                "profile": {},
                "questions": [],
                "targetFieldUpdates": [
                    {"id": "tf_1", "status": "missing", "value": "", "evidenceMs": 0},
                    {"id": "tf_2", "status": "captured", "value": "Q3前上线", "evidenceMs": 8000},
                ],
            },
            scenario="sales",
            prev=norm1,
            target_fields=tf_list,
        )
        by_id = {x["id"]: x for x in norm2["targetFieldUpdates"]}
        self.assertEqual(by_id["tf_1"]["status"], "captured")
        self.assertEqual(by_id["tf_1"]["value"], "约50万")
        self.assertEqual(by_id["tf_2"]["status"], "captured")

    def test_chat_scenario_topic_flow_prompt_and_normalize(self) -> None:
        prompt = live_session.build_live_insight_prompt(
            {
                "scenario": "chat",
                "prep": {"topic": "Q4 产品规划"},
                "speakers": [
                    {"id": "spk_self", "name": "我", "role": "self"},
                    {"id": "spk_other_1", "name": "张三", "role": "counterpart"},
                    {"id": "spk_other_2", "name": "李四", "role": "counterpart"},
                ],
                "utterances": [
                    {"id": "u1", "speakerId": "spk_other_1", "startMs": 3000, "text": "我们先对一下Q4优先级。"},
                    {"id": "u2", "speakerId": "spk_other_2", "startMs": 15000, "text": "顺便聊聊AI录音分析的UI。"},
                ],
                "lastSummarizedMs": -1,
            }
        )
        self.assertIn("聊天讨论模式", prompt)
        self.assertIn("currentTopic", prompt)
        self.assertIn("topicFlow", prompt)

        norm = live_session.normalize_live_insight(
            {
                "profile": {},
                "questions": [],
                "currentTopic": "AI 录音分析 UI",
                "topicFlow": [
                    {
                        "id": "t1",
                        "topic": "Q4 优先级对齐",
                        "status": "ended",
                        "relevance": "high",
                        "relevanceNote": "紧扣主题",
                        "startMs": 3000,
                        "speakers": ["张三"],
                    },
                    {
                        "id": "t2",
                        "topic": "AI 录音分析 UI",
                        "status": "active",
                        "relevance": "medium",
                        "relevanceNote": "延伸讨论具体界面",
                        "transitionFrom": "Q4 优先级对齐",
                        "startMs": 15000,
                        "speakers": ["李四"],
                    },
                ],
            },
            scenario="chat",
        )
        self.assertEqual(norm["currentTopic"], "AI 录音分析 UI")
        self.assertEqual(len(norm["topicFlow"]), 2)
        self.assertEqual(norm["topicFlow"][0]["status"], "ended")
        self.assertEqual(norm["topicFlow"][1]["status"], "active")
        self.assertEqual(norm["topicFlow"][1]["relevance"], "medium")

    def test_content_speaker_analyzer_rules(self) -> None:
        analyzer = live_session.ContentSpeakerAnalyzer()
        # 1. Self-intro extraction & stopword protection
        name, ident = analyzer.extract_self_intro("大家好，我叫林哲，在团队负责前端架构。")
        self.assertEqual(name, "林哲")
        self.assertEqual(ident, "负责前端架构")

        false_name, _ = analyzer.extract_self_intro("大家好，我是觉得这个方案需要再评估一下。")
        self.assertIsNone(false_name)

        # 2. Addressed speaker handoff
        speakers = [
            {"id": "spk_1", "name": "张三", "role": "self"},
            {"id": "spk_2", "name": "林哲", "role": "counterpart"},
        ]
        hint_handoff = analyzer.analyze_realtime(
            text="我觉得性能确实需要重点优化。",
            start_ms=5000,
            end_ms=7000,
            speakers=speakers,
            history=[{"id": "u1", "text": "林哲你怎么看这个方案？", "startMs": 1000, "endMs": 3500, "speakerId": "spk_1"}],
            scenario="chat",
        )
        self.assertEqual(hint_handoff["speakerId"], "spk_2")
        self.assertGreaterEqual(hint_handoff["confidence"], 0.85)

        # 3. Continuation clause keeps previous speaker
        hint_cont = analyzer.analyze_realtime(
            text="另外还有一点也很关键，就是首屏渲染耗时。",
            start_ms=8000,
            end_ms=10000,
            speakers=speakers,
            history=[{"id": "u2", "text": "刚才说到性能优化。", "startMs": 5000, "endMs": 7000, "speakerId": "spk_2"}],
            scenario="chat",
        )
        self.assertEqual(hint_cont["speakerId"], "spk_2")

        # 4. Interview Q&A heuristic
        iv_speakers = [
            {"id": "spk_self", "name": "主持人", "role": "self"},
            {"id": "spk_other", "name": "嘉宾", "role": "counterpart"},
        ]
        q_hint = analyzer.analyze_realtime(
            text="请问当时为什么决定从零重写这套引擎？",
            start_ms=1000,
            end_ms=3000,
            speakers=iv_speakers,
            history=[],
            scenario="interview",
        )
        self.assertEqual(q_hint["speakerId"], "spk_self")
        a_hint = analyzer.analyze_realtime(
            text="其实我们当时遇到最大的瓶颈是旧架构扩展性太差，每次迭代都很慢。",
            start_ms=3500,
            end_ms=7000,
            speakers=iv_speakers,
            history=[{"id": "u1", "text": "请问当时为什么决定从零重写这套引擎？", "startMs": 1000, "endMs": 3000, "speakerId": "spk_self"}],
            scenario="interview",
        )
        self.assertEqual(a_hint["speakerId"], "spk_other")

    def test_speaker_resolver_content_fusion_and_manual_protection(self) -> None:
        speakers = [
            {"id": "spk_self", "name": "我", "role": "self"},
            {"id": "spk_other", "name": "嘉宾", "role": "counterpart"},
        ]
        # Fallback utterance rescued by content in hybrid mode
        res_hybrid = live_session.SpeakerResolver(
            speakers=speakers,
            first_speaker_id="spk_other",
            scenario="interview",
            analysis_mode="hybrid",
        )
        spk1, _, src1 = res_hybrid.resolve(
            "u_1", 0, 500, text="请问您对明年的开源生态怎么看？"
        )
        self.assertEqual(spk1, "spk_self")
        self.assertEqual(src1, "content")

        # Voiceprint-only mode ignores content hints
        res_vp = live_session.SpeakerResolver(
            speakers=speakers,
            first_speaker_id="spk_other",
            scenario="interview",
            analysis_mode="voiceprint",
        )
        spk_vp, _, src_vp = res_vp.resolve(
            "u_1", 0, 500, text="请问您对明年的开源生态怎么看？"
        )
        self.assertEqual(spk_vp, "spk_other")
        self.assertEqual(src_vp, "fallback")

        # apply_content_analysis must protect manual utterances
        res_hybrid.resolve("u_2", 1000, 1400, cloud_speaker_id="1", text="其实我觉得很乐观。")
        res_hybrid.assign("u_2", "spk_other", apply_to_label=False)
        applied = res_hybrid.apply_content_analysis(
            {
                "engine": "local_rules",
                "reassignments": [
                    {"utteranceId": "u_2", "speakerId": "spk_self", "speakerSource": "content", "contentConfidence": 0.95, "reason": "尝试覆盖"},
                ],
                "speakerProfiles": [
                    {"speakerId": "spk_other", "inferredName": "张伟", "inferredIdentity": "开源作者", "confidence": 0.9}
                ],
            }
        )
        self.assertEqual(applied["reassignments"], [])
        self.assertEqual(res_hybrid._utterances["u_2"]["speakerId"], "spk_other")
        self.assertEqual(res_hybrid._utterances["u_2"]["speakerSource"], "manual")
        self.assertEqual(res_hybrid.speakers[1].get("inferredName"), "张伟")

    def test_speaker_content_prompt_normalize_and_mock_llm(self) -> None:
        speakers = [
            {"id": "spk_1", "name": "发言人 1", "role": "self"},
            {"id": "spk_2", "name": "发言人 2", "role": "counterpart"},
        ]
        utterances = [
            {"id": "u_1", "text": "大家好，我叫陈默，请问你对端侧AI怎么看？", "startMs": 0, "endMs": 3000, "speakerId": "spk_1", "speakerSource": "manual"},
            {"id": "u_2", "text": "谢谢你的问题，我是做底层推理引擎的，非常看好端侧部署。", "startMs": 3200, "endMs": 8000, "speakerId": "spk_1", "speakerSource": "voiceprint", "voiceprintConfidence": 0.6},
        ]
        prompt = live_session.build_speaker_content_analysis_prompt(
            {"scenario": "interview", "prep": {"topic": "端侧AI"}, "speakers": speakers, "utterances": utterances, "mode": "hybrid"}
        )
        self.assertIn("已人工确认锚点(严禁修改)", prompt)
        self.assertIn("u_2", prompt)

        norm = live_session.normalize_speaker_content_analysis(
            {
                "reassignments": [
                    {"utteranceId": "u_1", "speakerId": "spk_2", "confidence": 0.99, "reason": "不应修改manual"},
                    {"utteranceId": "u_2", "speakerId": "spk_2", "confidence": 0.88, "reason": "回答前文提问"},
                ],
                "speakerProfiles": [
                    {"speakerId": "spk_1", "inferredName": "陈默", "inferredIdentity": "主持人", "confidence": 0.9},
                    {"speakerId": "spk_2", "inferredName": "觉得", "inferredIdentity": "底层推理引擎工程师", "confidence": 0.85},
                ],
                "duplicateHints": [],
                "summary": "已校正 u_2 归属",
            },
            utterances=utterances,
            speakers=speakers,
            mode="hybrid",
        )
        self.assertEqual(len(norm["reassignments"]), 1)
        self.assertEqual(norm["reassignments"][0]["utteranceId"], "u_2")
        self.assertEqual(norm["speakerProfiles"][0]["inferredName"], "陈默")
        # Stopword "觉得" should be filtered out while keeping valid inferredIdentity
        self.assertNotIn("inferredName", norm["speakerProfiles"][1])
        self.assertEqual(norm["speakerProfiles"][1]["inferredIdentity"], "底层推理引擎工程师")

        # Fallback to local_rules when no API key is configured
        fallback_res = live_session.analyze_speakers_by_content(
            {"scenario": "interview", "speakers": speakers, "utterances": utterances, "mode": "hybrid", "llmConfig": {"provider": "local_only"}}
        )
        self.assertEqual(fallback_res["engine"], "local_rules")
        self.assertTrue(any(p.get("inferredName") == "陈默" for p in fallback_res["speakerProfiles"]))

        # Mock OpenAI-compatible endpoint for analyze_speakers_by_content
        class _MockLlmHandler(BaseHTTPRequestHandler):
            def log_message(self, format: str, *args) -> None:  # noqa: A002
                pass

            def do_POST(self) -> None:  # noqa: N802
                length = int(self.headers.get("Content-Length", "0"))
                _ = self.rfile.read(length)
                reply = {
                    "reassignments": [
                        {"utteranceId": "u_2", "speakerId": "spk_2", "confidence": 0.91, "reason": "明确回应提问"}
                    ],
                    "speakerProfiles": [
                        {"speakerId": "spk_2", "inferredIdentity": "底层推理引擎研发", "confidence": 0.89}
                    ],
                    "duplicateHints": [],
                    "summary": "大模型识别完成",
                }
                body = json.dumps({"choices": [{"message": {"content": json.dumps(reply, ensure_ascii=False)}}]}).encode("utf-8")
                self.send_response(200)
                self.send_header("Content-Type", "application/json")
                self.send_header("Content-Length", str(len(body)))
                self.end_headers()
                self.wfile.write(body)

        srv = HTTPServer(("127.0.0.1", 0), _MockLlmHandler)
        port = srv.server_address[1]
        th = threading.Thread(target=srv.serve_forever, daemon=True)
        th.start()
        try:
            llm_res = live_session.analyze_speakers_by_content(
                {
                    "scenario": "interview",
                    "speakers": speakers,
                    "utterances": utterances,
                    "mode": "hybrid",
                    "llmConfig": {"provider": "openai", "apiKey": "sk-test", "baseUrl": f"http://127.0.0.1:{port}/v1", "model": "gpt-4o-mini"},
                }
            )
            self.assertEqual(llm_res["engine"], "cloud_llm_openai")
            self.assertEqual(len(llm_res["reassignments"]), 1)
            self.assertEqual(llm_res["reassignments"][0]["speakerId"], "spk_2")
            self.assertTrue(any(p.get("inferredName") == "陈默" for p in llm_res["speakerProfiles"]))
        finally:
            srv.shutdown()
            srv.server_close()


class TestTrackEnergyTracker(unittest.TestCase):
    def test_resolves_dominant_hardware_track_and_mixes_pcm(self):
        tracker = live_session.TrackEnergyTracker(
            [
                {"channelIndex": 0, "channelLabel": "Mic 1", "speakerId": "spk_self", "enabled": True},
                {"channelIndex": 1, "channelLabel": "Mic 2", "speakerId": "spk_other_1", "enabled": True},
            ],
            sample_rate=16000,
        )
        self.assertTrue(tracker.enabled)
        self.assertEqual(tracker.active_channels(), [0, 1])

        # 0..200ms: Mic 1 说话，Mic 2 仅有微弱串音
        loud = np.full(1600, 12000, dtype="<i2")
        quiet = np.full(1600, 200, dtype="<i2")
        mixed1 = tracker.append_frame({0: loud, 1: quiet})
        self.assertEqual(len(mixed1), 1600)
        self.assertEqual(int(mixed1[0]), 12200)
        tracker.append_frame({0: loud, 1: quiet})

        # 200..400ms: Mic 2 说话，Mic 1 静音
        silent = np.zeros(1600, dtype="<i2")
        mixed2 = tracker.append_frame({0: silent, 1: loud})
        self.assertEqual(int(mixed2[0]), 12000)
        tracker.append_frame({0: silent, 1: loud})

        hit1 = tracker.resolve_speaker(0, 200)
        self.assertIsNotNone(hit1)
        self.assertEqual(hit1[0], "spk_self")
        self.assertIn("Mic 1", hit1[2])

        hit2 = tracker.resolve_speaker(200, 400)
        self.assertIsNotNone(hit2)
        self.assertEqual(hit2[0], "spk_other_1")
        self.assertIn("Mic 2", hit2[2])

    def test_clipping_protection_when_summing_tracks(self):
        tracker = live_session.TrackEnergyTracker(
            [
                {"channelIndex": 0, "channelLabel": "TX 1", "speakerId": "spk_1", "enabled": True},
                {"channelIndex": 1, "channelLabel": "TX 2", "speakerId": "spk_2", "enabled": True},
            ],
            sample_rate=16000,
        )
        hot = np.full(1600, 25000, dtype="<i2")
        mixed = tracker.append_frame({0: hot, 1: hot})
        self.assertEqual(int(mixed[0]), 32767)

    def test_normalize_live_insight_viewpoints_optional_title(self):
        raw = {
            "profile": {
                "background": [],
                "stories": [],
                "viewpoints": [
                    {
                        "title": "这是一个超过二十四个字的超级长的核心短标题用于验证裁剪",
                        "claim": "端侧模型必须做量化才能在消费级设备上稳定运行",
                        "support": "实测内存占用下降超过 60%",
                        "evidenceMs": 12000,
                    },
                    {
                        "claim": "没有传 title 字段的旧格式观点",
                        "support": "保持向后兼容",
                        "evidenceMs": 24000,
                    },
                ],
            },
            "questions": [],
            "turnSummaries": [],
            "keyPoints": [],
            "outlineCoverage": [],
        }
        norm = live_session.normalize_live_insight(raw, scenario="interview")
        vps = norm["profile"]["viewpoints"]
        self.assertEqual(len(vps), 2)
        self.assertIn("title", vps[0])
        self.assertEqual(len(vps[0]["title"]), 24)
        self.assertNotIn("title", vps[1])

    def test_highpass_removes_dc_bias_on_idle_channel(self):
        tracker = live_session.TrackEnergyTracker(
            [
                {"channelIndex": 0, "channelLabel": "Mic 1", "speakerId": "spk_self", "enabled": True},
                {"channelIndex": 1, "channelLabel": "Mic 2", "speakerId": "spk_other", "enabled": True},
            ],
            sample_rate=16000,
        )
        t = np.arange(1600, dtype=np.float64) / 16000.0
        speech_ch0 = (np.sin(2 * np.pi * 440.0 * t) * 5000.0).astype("<i2")
        dc_bias_ch1 = np.full(1600, 3000, dtype="<i2")
        res = tracker.process_frame({0: speech_ch0, 1: dc_bias_ch1})
        res = tracker.process_frame({0: speech_ch0, 1: dc_bias_ch1})
        self.assertEqual(res["dominantChannel"], 0)
        det = tracker.resolve_speaker_detailed(100, 200)
        self.assertIsNotNone(det)
        self.assertEqual(det["speakerId"], "spk_self")

    def test_tdoa_rejects_high_gain_bleed_mic_and_preserves_uncorrelated_overlap(self):
        tracker = live_session.TrackEnergyTracker(
            [
                {"channelIndex": 0, "channelLabel": "Mic 1", "speakerId": "spk_self", "enabled": True},
                {"channelIndex": 1, "channelLabel": "Mic 2", "speakerId": "spk_other", "enabled": True},
            ],
            sample_rate=16000,
        )
        rng = np.random.default_rng(42)
        base_sig = rng.normal(0.0, 4000.0, size=1664)
        # Band-limit slightly so 128-tap HPF passes cleanly
        src_a = base_sig[:1600].astype("<i2")
        # Mic 2 has 1.6x higher gain than Mic 1, but arrives 32 samples (2ms) later!
        delayed_bleed_b = np.clip(np.concatenate([np.zeros(32), base_sig[:1568] * 1.6]), -32767, 32767).astype("<i2")

        res = tracker.process_frame({0: src_a, 1: delayed_bleed_b})
        self.assertEqual(res["dominantChannel"], 0)
        self.assertIn(1, res["bleedChannels"])

        # Uncorrelated simultaneous speech on both mics => both active, neither marked as bleed
        sig_a2 = rng.normal(0.0, 5000.0, size=1600).astype("<i2")
        sig_b2 = rng.normal(0.0, 5000.0, size=1600).astype("<i2")
        res2 = tracker.process_frame({0: sig_a2, 1: sig_b2})
        self.assertEqual(set(res2["activeChannels"]), {0, 1})
        self.assertEqual(res2["bleedChannels"], [])

    def test_word_level_segmentation_and_utterance_words(self):
        tracker = live_session.TrackEnergyTracker(
            [
                {"channelIndex": 0, "channelLabel": "Mic 1", "speakerId": "spk_self", "enabled": True},
                {"channelIndex": 1, "channelLabel": "Mic 2", "speakerId": "spk_other", "enabled": True},
            ],
            sample_rate=16000,
        )
        t = np.arange(1600, dtype=np.float64) / 16000.0
        tone = (np.sin(2 * np.pi * 350.0 * t) * 8000.0).astype("<i2")
        silent = np.zeros(1600, dtype="<i2")
        # 0..300ms ch0 speaks; 300..600ms ch1 speaks
        for _ in range(3):
            tracker.process_frame({0: tone, 1: silent})
        for _ in range(3):
            tracker.process_frame({0: silent, 1: tone})

        ut = live_session.UtteranceTracker(offset_ms=0)
        finals, _ = ut.process_payload(
            {
                "result": {
                    "utterances": [
                        {
                            "text": "你好吗我很好",
                            "start_time": 0,
                            "end_time": 600,
                            "definite": True,
                            "words": [
                                {"text": "你好", "start_time": 0, "end_time": 150},
                                {"text": "吗", "start_time": 150, "end_time": 280},
                                {"text": "我", "start_time": 310, "end_time": 420},
                                {"text": "很好", "start_time": 420, "end_time": 600},
                            ],
                        }
                    ]
                }
            }
        )
        self.assertEqual(len(finals), 1)
        segs = tracker.resolve_utterance_segments(
            finals[0]["text"], finals[0]["startMs"], finals[0]["endMs"], words=finals[0]["words"]
        )
        self.assertEqual(len(segs), 2)
        self.assertEqual(segs[0]["speakerId"], "spk_self")
        self.assertEqual(segs[0]["text"], "你好吗")
        self.assertEqual(segs[1]["speakerId"], "spk_other")
        self.assertEqual(segs[1]["text"], "我很好")

    def test_ghost_filter_and_track_resolver_protection(self):
        tracker = live_session.TrackEnergyTracker(
            [
                {"channelIndex": 0, "channelLabel": "Mic 1", "speakerId": "spk_self", "enabled": True},
                {"channelIndex": 1, "channelLabel": "Mic 2", "speakerId": "spk_other", "enabled": True},
            ],
            sample_rate=16000,
        )
        rng = np.random.default_rng(7)
        base_sig = rng.normal(0.0, 5000.0, size=1664)
        src_a = base_sig[:1600].astype("<i2")
        bleed_b = np.clip(np.concatenate([np.zeros(24), base_sig[:1576] * 0.4]), -32767, 32767).astype("<i2")
        tracker.process_frame({0: src_a, 1: bleed_b})

        gf = live_session.MultitrackGhostFilter()
        self.assertFalse(gf.should_drop(0, 0, 100, "今天天气不错", tracker))
        # Ghost bleed on ch1 with near-identical text in same window -> dropped
        self.assertTrue(gf.should_drop(1, 10, 100, "今天天气不错。", tracker))
        # Different overlapping speech -> kept
        self.assertFalse(gf.should_drop(1, 10, 100, "我完全同意你的看法", tracker))

        # SpeakerResolver track registration + assign + prompt protection
        resolver = live_session.SpeakerResolver(
            speakers=[
                {"id": "spk_self", "name": "我", "role": "self"},
                {"id": "spk_other", "name": "嘉宾", "role": "counterpart"},
            ]
        )
        resolver.register_track_utterance(
            "u_1", 0, 1000, "spk_self", "Mic 1", "欢迎收听", reason="独立硬件音轨 Mic 1"
        )
        upd = resolver.assign("u_1", "spk_other", apply_to_label=False)
        self.assertIsNotNone(upd)
        self.assertEqual(upd["speakerId"], "spk_other")

        prompt = live_session.build_speaker_content_analysis_prompt(
            {
                "scenario": "interview",
                "speakers": resolver.speakers,
                "utterances": [
                    {
                        "id": "u_2",
                        "startMs": 1000,
                        "endMs": 2000,
                        "speakerId": "spk_self",
                        "speakerLabel": "Mic 1",
                        "speakerSource": "track",
                        "text": "我是主持人张三",
                    }
                ],
            }
        )
        self.assertIn("独立硬件音轨锚点", prompt)
        self.assertNotIn("待定(fallback)", prompt)

        norm_spk = live_session.normalize_speaker_content_analysis(
            {"reassignments": [{"utteranceId": "u_2", "speakerId": "spk_other", "confidence": 0.99}]},
            utterances=[{"id": "u_2", "speakerId": "spk_self", "speakerSource": "track"}],
            speakers=resolver.speakers,
        )
        self.assertEqual(norm_spk["reassignments"], [])

    def test_low_level_multitrack_is_gated_to_zero_and_blocked_from_transcription(self):
        tracker = live_session.TrackEnergyTracker(
            [
                {"channelIndex": 0, "channelLabel": "Mic 1", "speakerId": "spk_self", "enabled": True},
                {"channelIndex": 1, "channelLabel": "Mic 2", "speakerId": "spk_other", "enabled": True},
            ],
            sample_rate=16000,
        )
        t = np.arange(1600, dtype=np.float64) / 16000.0
        # Ch0 正常音量说话 (~0.12 RMS)，Ch1 仅为低电平背景/杂音 (~0.008 RMS < 0.015 门限)
        normal_speech = (np.sin(2 * np.pi * 320.0 * t) * 5500.0).astype("<i2")
        low_level_noise = (np.sin(2 * np.pi * 240.0 * t) * 360.0).astype("<i2")

        res = tracker.process_frame({0: normal_speech, 1: low_level_noise})
        self.assertEqual(res["activeChannels"], [0])
        self.assertIn(1, res["lowLevelChannels"])
        self.assertEqual(int(np.max(np.abs(res["gatedChannels"][1]))), 0)
        self.assertGreater(int(np.max(np.abs(res["gatedChannels"][0]))), 1000)

        has_ch0, _ = tracker.has_channel_speech_activity(0, 0, 100)
        has_ch1, _ = tracker.has_channel_speech_activity(1, 0, 100)
        self.assertTrue(has_ch0)
        self.assertFalse(has_ch1)

        # 验证本地多轨 ASR 能量门槛拦截低电平段落、放行正常语音段落
        low_f32 = low_level_noise.astype(np.float32) / 32768.0
        normal_f32 = normal_speech.astype(np.float32) / 32768.0
        self.assertFalse(live_session.MultitrackLocalStreamingAsr._has_sufficient_speech_energy(low_f32))
        self.assertTrue(live_session.MultitrackLocalStreamingAsr._has_sufficient_speech_energy(normal_f32))

    def test_normalize_live_insight_resolves_speaker_id(self):
        raw = {
            "profile": {
                "background": [{"text": "曾任算法负责人", "evidenceMs": 2500}],
                "stories": [{"title": "上线事故", "gist": "深夜回滚版本", "evidenceMs": 6000, "speakerId": "spk_other"}],
                "viewpoints": [{"claim": "多轨防串音是关键", "support": "TDOA有效", "evidenceMs": 1000}],
            },
            "questions": [],
            "turnSummaries": [],
            "keyPoints": [],
            "outlineCoverage": [],
        }
        utts = [
            {"id": "u_1", "startMs": 500, "endMs": 1500, "speakerId": "spk_self"},
            {"id": "u_2", "startMs": 2000, "endMs": 3500, "speakerId": "spk_other"},
        ]
        norm = live_session.normalize_live_insight(
            raw,
            scenario="interview",
            valid_speaker_ids=["spk_self", "spk_other"],
            utterances=utts,
        )
        self.assertEqual(norm["profile"]["background"][0]["speakerId"], "spk_other")
        self.assertEqual(norm["profile"]["stories"][0]["speakerId"], "spk_other")
        self.assertEqual(norm["profile"]["viewpoints"][0]["speakerId"], "spk_self")

    def test_multitrack_sidecar_writes_independent_wavs_and_saves_status(self):
        import base64
        import io
        import json
        import os
        import tempfile
        import wave
        from unittest import mock

        class _FakeAsrRouter:
            def __init__(self, *args, **kwargs):
                self.initial_engine_name = "mock-asr"
                self.is_multitrack = True

            def start(self):
                pass

            def push_audio(self, *args, **kwargs):
                pass

            def push_multitrack(self, *args, **kwargs):
                pass

            def update_active_channels(self, *args, **kwargs):
                pass

            def pause(self):
                pass

            def resume(self):
                pass

            def stop(self):
                pass

        with tempfile.TemporaryDirectory() as tmpdir:
            samples = np.ones(1600, dtype="<i2") * 500
            ch_b64 = base64.b64encode(samples.tobytes()).decode("ascii")
            cmds = [
                {
                    "type": "start",
                    "sessionId": "sess_mt_py",
                    "outputDir": tmpdir,
                    "scenario": "interview",
                    "title": "Python 分轨测试",
                    "nativeTrackRecording": False,
                    "speakers": [
                        {"id": "spk_1", "name": "主播A", "role": "self"},
                        {"id": "spk_2", "name": "嘉宾B", "role": "counterpart"},
                    ],
                    "trackMappings": [
                        {"channelIndex": 0, "enabled": True, "label": "CH1", "speakerId": "spk_1", "speakerName": "主播A"},
                        {"channelIndex": 1, "enabled": True, "label": "CH2", "speakerId": "spk_2", "speakerName": "嘉宾B"},
                    ],
                },
                {
                    "type": "audio_multitrack",
                    "channels": [
                        {"channelIndex": 0, "pcm": ch_b64},
                        {"channelIndex": 1, "pcm": ch_b64},
                    ],
                },
                {"type": "stop"},
            ]
            stdin_buf = io.StringIO("\n".join(json.dumps(c, ensure_ascii=False) for c in cmds) + "\n")
            stdout_buf = io.StringIO()

            with mock.patch.object(live_session, "AsrRouter", _FakeAsrRouter), \
                 mock.patch.object(live_session.sys, "stdin", stdin_buf), \
                 mock.patch.object(live_session.sys, "stdout", stdout_buf):
                live_session.run_live_session()

            events = [json.loads(line) for line in stdout_buf.getvalue().splitlines() if line.strip()]
            stopped_ev = [e for e in events if e.get("type") == "stopped"][-1]
            self.assertEqual(len(stopped_ev.get("trackFiles") or []), 2)
            for tf in stopped_ev["trackFiles"]:
                self.assertEqual(tf["status"], "saved")
                self.assertTrue(os.path.exists(tf["filePath"]))
                with wave.open(tf["filePath"], "rb") as wf:
                    self.assertEqual(wf.getnchannels(), 1)
                    self.assertEqual(wf.getnframes(), 1600)

            with open(os.path.join(tmpdir, "session.json"), "r", encoding="utf-8") as f:
                saved_doc = json.load(f)
            self.assertEqual(len(saved_doc.get("trackFiles") or []), 2)
            self.assertTrue(all(tf["status"] == "saved" for tf in saved_doc["trackFiles"]))

    def test_native_track_recording_skips_sidecar_wav_and_persists_sync_edit_state(self):
        import io
        import json
        import os
        import tempfile
        from unittest import mock

        class _FakeAsrRouter:
            def __init__(self, *args, **kwargs):
                self.initial_engine_name = "mock-asr"
                self.is_multitrack = True

            def start(self):
                pass

            def push_audio(self, *args, **kwargs):
                pass

            def push_multitrack(self, *args, **kwargs):
                pass

            def update_active_channels(self, *args, **kwargs):
                pass

            def pause(self):
                pass

            def resume(self):
                pass

            def stop(self):
                pass

        with tempfile.TemporaryDirectory() as tmpdir:
            native_path = os.path.join(tmpdir, "tracks", "01_主播A_CH1.wav")
            cmds = [
                {
                    "type": "start",
                    "sessionId": "sess_native_py",
                    "outputDir": tmpdir,
                    "scenario": "interview",
                    "title": "Native 分轨测试",
                    "nativeTrackRecording": True,
                    "speakers": [{"id": "spk_1", "name": "主播A", "role": "self"}],
                    "trackMappings": [
                        {"channelIndex": 0, "enabled": True, "label": "CH1", "speakerId": "spk_1", "speakerName": "主播A"},
                    ],
                },
                {
                    "type": "register_track_files",
                    "trackFiles": [
                        {
                            "channelIndex": 0,
                            "channelLabel": "CH1",
                            "speakerId": "spk_1",
                            "speakerName": "主播A",
                            "fileName": "01_主播A_CH1.wav",
                            "filePath": native_path,
                            "sampleRate": 48000,
                            "channels": 1,
                            "recorder": "native",
                            "status": "recording",
                        }
                    ],
                },
                {
                    "type": "sync_edit_state",
                    "editSuggestions": [
                        {"id": "sug_1", "kind": "retake", "status": "accepted", "reason": "重说"}
                    ],
                    "goldenQuotes": [
                        {"id": "gq_1", "text": "核心观点金句", "startMs": 1000, "endMs": 3000}
                    ],
                },
                {"type": "stop"},
            ]
            stdin_buf = io.StringIO("\n".join(json.dumps(c, ensure_ascii=False) for c in cmds) + "\n")
            stdout_buf = io.StringIO()

            with mock.patch.object(live_session, "AsrRouter", _FakeAsrRouter), \
                 mock.patch.object(live_session.sys, "stdin", stdin_buf), \
                 mock.patch.object(live_session.sys, "stdout", stdout_buf):
                live_session.run_live_session()

            # nativeTrackRecording=True 时 Python 不应自建 tracks/*.wav
            self.assertFalse(os.path.exists(native_path))

            with open(os.path.join(tmpdir, "session.json"), "r", encoding="utf-8") as f:
                saved_doc = json.load(f)
            self.assertEqual(len(saved_doc.get("trackFiles") or []), 1)
            self.assertEqual(saved_doc["trackFiles"][0]["filePath"], native_path)
            self.assertEqual(len(saved_doc.get("editSuggestions") or []), 1)
            self.assertEqual(len(saved_doc.get("goldenQuotes") or []), 1)

    def test_compressed_m4a_and_mp3_recording_smaller_than_wav(self) -> None:
        import io
        import json
        import os
        import subprocess
        import tempfile
        from unittest import mock

        ffmpeg_bin = live_session.podcraft_ai.find_ffmpeg_bin()
        try:
            subprocess.run(
                [ffmpeg_bin, "-version"],
                stdout=subprocess.DEVNULL,
                stderr=subprocess.DEVNULL,
                check=True,
            )
        except Exception:
            self.skipTest("ffmpeg not available")

        class _FakeAsrRouter:
            def __init__(self, *args, **kwargs):
                self.initial_engine_name = "mock-asr"
                self.is_multitrack = False

            def start(self):
                pass

            def push_audio(self, *args, **kwargs):
                pass

            def update_active_channels(self, *args, **kwargs):
                pass

            def pause(self):
                pass

            def resume(self):
                pass

            def stop(self):
                pass

        # 1 second 16kHz mono sine wave (~32,044 bytes as WAV)
        t_idx = np.arange(16000, dtype=np.float32)
        pcm_arr = (np.sin(t_idx * 0.08) * 14000.0).astype("<i2")
        pcm_b64 = base64.b64encode(pcm_arr.tobytes()).decode("ascii")
        raw_wav_bytes = 44 + pcm_arr.nbytes

        for fmt in ("m4a", "mp3"):
            with tempfile.TemporaryDirectory() as tmpdir:
                cmds = [
                    {
                        "type": "start",
                        "sessionId": f"sess_cmp_{fmt}",
                        "outputDir": tmpdir,
                        "scenario": "chat",
                        "title": f"压缩录制_{fmt}",
                        "audioFormat": fmt,
                        "speakers": [{"id": "spk_1", "name": "我", "role": "self"}],
                    },
                    {"type": "audio", "pcm": pcm_b64, "seq": 0},
                    {"type": "stop"},
                ]
                stdin_buf = io.StringIO("\n".join(json.dumps(c, ensure_ascii=False) for c in cmds) + "\n")
                stdout_buf = io.StringIO()

                with mock.patch.object(live_session, "AsrRouter", _FakeAsrRouter), \
                     mock.patch.object(live_session.sys, "stdin", stdin_buf), \
                     mock.patch.object(live_session.sys, "stdout", stdout_buf):
                    live_session.run_live_session()

                events = [json.loads(ln) for ln in stdout_buf.getvalue().splitlines() if ln.strip()]
                ready_ev = [e for e in events if e.get("type") == "ready"][-1]
                stopped_ev = [e for e in events if e.get("type") == "stopped"][-1]

                self.assertEqual(ready_ev.get("audioFormat"), fmt)
                self.assertEqual(stopped_ev.get("audioFormat"), fmt)
                out_path = stopped_ev.get("wavPath") or ""
                self.assertTrue(out_path.endswith(f".{fmt}"))
                self.assertTrue(os.path.isfile(out_path))
                size = os.path.getsize(out_path)
                self.assertGreater(size, 400)
                self.assertLess(size, raw_wav_bytes // 2)

                with open(os.path.join(tmpdir, "session.json"), "r", encoding="utf-8") as fh:
                    saved_doc = json.load(fh)
                self.assertEqual(saved_doc.get("audioFormat"), fmt)
                self.assertEqual(saved_doc.get("wavPath"), out_path)

    def test_stop_saves_audio_before_slow_final_summary(self) -> None:
        import io
        import json
        import os
        import tempfile
        from unittest import mock

        class _FakeAsrRouter:
            def __init__(self, *args, **kwargs):
                self.initial_engine_name = "mock-asr"
                self.is_multitrack = False

            def start(self):
                pass

            def push_audio(self, *args, **kwargs):
                pass

            def update_active_channels(self, *args, **kwargs):
                pass

            def pause(self):
                pass

            def resume(self):
                pass

            def stop(self):
                pass

        with tempfile.TemporaryDirectory() as tmpdir:
            pcm_b64 = base64.b64encode(np.zeros(1600, dtype="<i2").tobytes()).decode("ascii")
            observed_files_during_summary: dict = {}

            def _fake_summary(self_copilot, timeout_sec: float = 10.0):
                rec_path = os.path.join(tmpdir, "recording.wav")
                sess_path = os.path.join(tmpdir, "session.json")
                observed_files_during_summary["wav_exists"] = os.path.isfile(rec_path)
                observed_files_during_summary["wav_size"] = os.path.getsize(rec_path) if os.path.isfile(rec_path) else 0
                observed_files_during_summary["session_exists"] = os.path.isfile(sess_path)
                return {
                    "overview": "总结完成",
                    "keyTakeaways": ["要点1"],
                    "nextSteps": ["行动1"],
                }

            cmds = [
                {
                    "type": "start",
                    "sessionId": "sess_stop_order",
                    "outputDir": tmpdir,
                    "scenario": "interview",
                    "title": "关停顺序测试",
                    "audioFormat": "wav",
                    "llmConfig": {"provider": "deepseek", "apiKey": "dummy-key", "model": "deepseek-chat"},
                    "speakers": [{"id": "spk_1", "name": "我", "role": "self"}],
                },
                {"type": "audio", "pcm": pcm_b64, "seq": 0},
                {"type": "stop"},
            ]
            stdin_buf = io.StringIO("\n".join(json.dumps(c, ensure_ascii=False) for c in cmds) + "\n")
            stdout_buf = io.StringIO()

            with mock.patch.object(live_session, "AsrRouter", _FakeAsrRouter), \
                 mock.patch.object(live_session.LiveCopilot, "generate_final_summary", _fake_summary), \
                 mock.patch.object(live_session.sys, "stdin", stdin_buf), \
                 mock.patch.object(live_session.sys, "stdout", stdout_buf):
                live_session.run_live_session()

            self.assertTrue(observed_files_during_summary.get("wav_exists"))
            self.assertGreater(observed_files_during_summary.get("wav_size", 0), 44)
            self.assertTrue(observed_files_during_summary.get("session_exists"))

            events = [json.loads(ln) for ln in stdout_buf.getvalue().splitlines() if ln.strip()]
            stages = [e.get("stage") for e in events if e.get("type") == "stopping_progress"]
            self.assertEqual(stages, ["audio", "asr", "summary"])
            self.assertEqual(events[-1].get("type"), "stopped")

    def test_prompt_injects_reference_materials_and_normalizes_chat_dynamics(self):
        prompt = live_session.build_live_insight_prompt(
            {
                "scenario": "dialogue",
                "prep": {
                    "topic": "开源音视频",
                    "referenceMaterials": "嘉宾2024年发布过低延迟SDK",
                    "outline": [{"id": "ol_1", "text": "为什么开源？"}],
                },
                "speakers": [{"id": "spk_self", "name": "主播", "role": "self"}],
                "utterances": [],
            }
        )
        self.assertIn("嘉宾2024年发布过低延迟SDK", prompt)

        chat_prompt = live_session.build_live_insight_prompt(
            {
                "scenario": "chat",
                "prep": {"topic": "Q4规划", "outline": []},
                "speakers": [{"id": "spk_1", "name": "张三", "role": "counterpart"}],
                "utterances": [],
            }
        )
        self.assertIn("quotes", chat_prompt)
        self.assertIn("有用信息收集箱", chat_prompt)
        self.assertNotIn("chatDynamics", chat_prompt)

        norm = live_session.normalize_live_insight(
            {
                "profile": {
                    "background": [],
                    "stories": [{"title": "上线复盘", "gist": "灰度发布提前发现问题", "evidenceMs": 1200, "speakerId": "spk_1"}],
                    "viewpoints": [{"claim": "先小步验证再全量", "support": "降低回滚成本", "evidenceMs": 2200, "speakerId": "spk_1"}],
                    "quotes": [
                        {"text": "慢就是快，稳才能走得远", "context": "总结上线节奏", "evidenceMs": 3200, "speakerId": "spk_1"},
                        {"text": "慢就是快，稳才能走得远", "context": "重复金句应去重", "evidenceMs": 3500},
                    ],
                },
                "questions": [],
                "turnSummaries": [],
                "keyPoints": ["结论A"],
                "outlineCoverage": [],
                "chatDynamics": {
                    "trust": {"score": 120, "reason": "坦诚度很高"},
                    "relevance": {"score": 82, "reason": "紧扣主题"},
                    "dominance": {"score": 65, "dominantSpeaker": "张三", "reason": "主导较多"},
                    "stress": {"score": -5, "reason": "氛围轻松"},
                    "summary": "聊得不错",
                },
            },
            scenario="chat",
            valid_speaker_ids=["spk_1"],
        )
        quotes = norm["profile"].get("quotes") or []
        self.assertEqual(len(quotes), 1)
        self.assertEqual(quotes[0]["text"], "慢就是快，稳才能走得远")
        self.assertEqual(quotes[0]["context"], "总结上线节奏")
        self.assertEqual(quotes[0]["speakerId"], "spk_1")
        dyn = norm.get("chatDynamics")
        self.assertIsNotNone(dyn)
        self.assertEqual(dyn["trust"]["score"], 100)
        self.assertEqual(dyn["stress"]["score"], 0)
        self.assertEqual(dyn["dominance"]["dominantSpeaker"], "张三")

    def test_dialogue_mode_saves_podcraft_project_and_companion_srt_on_stop(self):
        class _FakeDialogueAsrRouter:
            def __init__(self, **kwargs):
                self.engine_name = "local_sensevoice"
                self.initial_engine_name = "local_sensevoice"
                self.on_partial = kwargs.get("on_partial")
                self.on_final = kwargs.get("on_final")
                self.on_status = kwargs.get("on_status")

            def start(self):
                if self.on_status:
                    self.on_status("connected", None)

            def push_audio(self, pcm_bytes):
                pass

            def stop(self):
                if self.on_final:
                    self.on_final(
                        {
                            "text": "欢迎收听本期播客。",
                            "startMs": 500,
                            "endMs": 3200,
                            "cloudSpeakerId": "cloud_0",
                        }
                    )

        with tempfile.TemporaryDirectory() as tmpdir:
            start_cmd = {
                "type": "start",
                "sessionId": "sess_pod_1",
                "scenario": "dialogue",
                "title": "第8期：工程化实践",
                "outputDir": tmpdir,
                "asrEngine": "local",
                "audioFormat": "wav",
                "speakers": [
                    {"id": "spk_self", "name": "主播", "role": "self"},
                    {"id": "spk_other_1", "name": "嘉宾", "role": "counterpart"},
                ],
                "firstSpeakerId": "spk_self",
                "llmConfig": {"apiKey": ""},
            }
            pcm = (b"\x10\x00" * 1600)
            audio_cmd = {
                "type": "audio",
                "seq": 0,
                "pcm": base64.b64encode(pcm).decode("ascii"),
            }
            stop_cmd = {"type": "stop"}
            stdin_buf = io.StringIO(
                json.dumps(start_cmd) + "\n" + json.dumps(audio_cmd) + "\n" + json.dumps(stop_cmd) + "\n"
            )
            stdout_buf = io.StringIO()

            with mock.patch.object(live_session, "AsrRouter", _FakeDialogueAsrRouter), \
                 mock.patch.object(live_session.sys, "stdin", stdin_buf), \
                 mock.patch.object(live_session.sys, "stdout", stdout_buf):
                live_session.run_live_session()

            events = [json.loads(ln) for ln in stdout_buf.getvalue().splitlines() if ln.strip()]
            stopped_ev = [e for e in events if e.get("type") == "stopped"][-1]
            proj_path = stopped_ev.get("projectFilePath")
            srt_path = stopped_ev.get("srtPath")
            self.assertIsNotNone(proj_path)
            self.assertIsNotNone(srt_path)
            self.assertTrue(os.path.isfile(proj_path))
            self.assertTrue(os.path.isfile(srt_path))

            with open(srt_path, "r", encoding="utf-8") as fh:
                srt_text = fh.read()
            self.assertIn("00:00:00,500 --> 00:00:03,200", srt_text)
            self.assertIn("[主播]: 欢迎收听本期播客。", srt_text)

            # BOM + CRLF should produce identical hash
            h_lf = live_session._compute_subtitle_content_hash(srt_text)
            h_crlf = live_session._compute_subtitle_content_hash("\ufeff" + srt_text.replace("\n", "\r\n"))
            self.assertEqual(h_lf, h_crlf)

            with open(proj_path, "r", encoding="utf-8") as fh:
                proj_env = json.load(fh)
            self.assertEqual(proj_env.get("format"), "podcraft-project")
            proj_data = proj_env.get("project") or {}
            self.assertEqual(proj_data.get("subtitleFilePath"), srt_path)
            self.assertEqual(proj_data.get("subtitleRelativePath"), os.path.basename(srt_path))
            self.assertEqual(proj_data.get("subtitleContentHash"), h_lf)
            self.assertGreater(len(proj_data.get("tracks") or []), 0)
            self.assertGreater(len(proj_data.get("blocks") or []), 0)

    def test_chat_mode_does_not_generate_podcraft_project_on_stop(self):
        class _FakeChatAsrRouter:
            def __init__(self, **kwargs):
                self.engine_name = "local_sensevoice"
                self.initial_engine_name = "local_sensevoice"
                self.on_status = kwargs.get("on_status")

            def start(self):
                if self.on_status:
                    self.on_status("connected", None)

            def push_audio(self, pcm_bytes):
                pass

            def stop(self):
                pass

        with tempfile.TemporaryDirectory() as tmpdir:
            start_cmd = {
                "type": "start",
                "sessionId": "sess_chat_1",
                "scenario": "chat",
                "title": "日常闲聊",
                "outputDir": tmpdir,
                "asrEngine": "local",
                "audioFormat": "wav",
                "speakers": [{"id": "spk_1", "name": "张三", "role": "counterpart"}],
                "llmConfig": {"apiKey": ""},
            }
            stdin_buf = io.StringIO(
                json.dumps(start_cmd) + "\n" + json.dumps({"type": "stop"}) + "\n"
            )
            stdout_buf = io.StringIO()

            with mock.patch.object(live_session, "AsrRouter", _FakeChatAsrRouter), \
                 mock.patch.object(live_session.sys, "stdin", stdin_buf), \
                 mock.patch.object(live_session.sys, "stdout", stdout_buf):
                live_session.run_live_session()

            events = [json.loads(ln) for ln in stdout_buf.getvalue().splitlines() if ln.strip()]
            stopped_ev = [e for e in events if e.get("type") == "stopped"][-1]
            self.assertIsNone(stopped_ev.get("projectFilePath"))
            self.assertIsNone(stopped_ev.get("srtPath"))
            self.assertFalse(any(fn.endswith(".podcraft") for fn in os.listdir(tmpdir)))

    def test_listen_mode_injects_speech_slides_into_prompt(self):
        prompt = live_session.build_live_insight_prompt(
            {
                "scenario": "listen",
                "title": "架构演进分享",
                "prep": {
                    "topic": "低延迟音频引擎",
                    "speechAssistMode": "both",
                    "speechSlides": [
                        {
                            "pageNumber": 1,
                            "title": "背景与痛点",
                            "bullets": ["传统方案延迟高", "内存开销大"],
                            "speakerNotes": "先讲真实线上案例",
                        },
                        {
                            "pageNumber": 2,
                            "title": "Rust 零拷贝方案",
                            "bullets": ["吞吐提升3倍"],
                        },
                    ],
                    "outline": [{"id": "ol_1", "text": "背景与痛点"}],
                },
                "speakers": [{"id": "spk_other_1", "name": "主讲人", "role": "counterpart"}],
                "utterances": [],
            }
        )
        self.assertIn("演讲 PPT / 提词大纲", prompt)
        self.assertIn("P1. 背景与痛点", prompt)
        self.assertIn("传统方案延迟高", prompt)
        self.assertIn("先讲真实线上案例", prompt)
        self.assertIn("P2. Rust 零拷贝方案", prompt)

    def test_live_insight_prompt_includes_logic_map_and_prev_context(self):
        prompt = live_session.build_live_insight_prompt(
            {
                "scenario": "interview",
                "prep": {"topic": "端侧 AI 语音架构"},
                "speakers": [{"id": "spk_guest", "name": "李工", "role": "counterpart"}],
                "utterances": [
                    {"id": "u1", "text": "因为内存限制，所以我们选择了量化模型。", "startMs": 1000, "speakerId": "spk_guest"}
                ],
                "prevInsight": {
                    "logicMap": {
                        "rootTopic": "端侧 AI 语音架构",
                        "nodes": [
                            {"id": "n1", "parentId": "root", "kind": "viewpoint", "relation": "viewpoint", "headline": "端侧优先量化", "evidenceMs": 1000}
                        ],
                        "edges": [],
                    }
                },
            }
        )
        self.assertIn('"logicMap"', prompt)
        self.assertIn("已有逻辑连接导图", prompt)
        self.assertIn("端侧优先量化", prompt)

    def test_normalize_ai_logic_map_breaks_cycles_caps_depth_and_normalizes_edges(self):
        raw_lm = {
            "rootTopic": "端侧架构",
            "nodes": [
                {"id": "n1", "parentId": "root", "kind": "viewpoint", "relation": "viewpoint", "headline": "端侧量化必要", "summary": "内存受限必须量化", "evidenceMs": 1000, "speakerId": "spk_guest"},
                {"id": "n2", "parentId": "n1", "kind": "story", "relation": "example", "headline": "60分钟压测", "summary": "首字延迟降至320ms", "evidenceMs": 5000},
                {"id": "n3", "parentId": "n2", "kind": "utterance", "relation": "causal", "headline": "流式分段提速", "summary": "分段降低延迟", "evidenceMs": 9000},
                {"id": "n4", "parentId": "n3", "kind": "utterance", "relation": "conclusion", "headline": "深度超4层节点", "summary": "应被提升到L2祖先下", "evidenceMs": 12000},
                {"id": "cyc_a", "parentId": "cyc_b", "kind": "utterance", "relation": "contrast", "headline": "环节点A", "summary": "测试防环"},
                {"id": "cyc_b", "parentId": "cyc_a", "kind": "utterance", "relation": "contrast", "headline": "环节点B", "summary": "测试防环"},
            ],
            "edges": [
                {"source": "n1", "target": "n2", "relation": "example", "label": "案例佐证"},
                {"source": "n1", "target": "missing", "relation": "echo", "label": "无效边"},
                {"source": "n1", "target": "n1", "relation": "echo", "label": "自环边"},
            ],
        }
        norm = live_session.normalize_ai_logic_map(
            raw_lm,
            valid_speaker_ids=["spk_guest"],
            utterances=[{"id": "u1", "startMs": 1000, "endMs": 2000, "speakerId": "spk_guest", "text": "测试"}],
            engine="deepseek:deepseek-chat",
        )
        self.assertIsNotNone(norm)
        by_id = {n["id"]: n for n in norm["nodes"]}
        self.assertEqual(by_id["n4"]["parentId"], "n2")
        self.assertEqual(by_id["cyc_a"]["parentId"], "root")
        self.assertEqual(len(norm["edges"]), 1)
        self.assertEqual(norm["engine"], "deepseek:deepseek-chat")

    def test_generate_logic_map_with_ai_handles_local_only_and_mocked_llm(self):
        local_res = live_session.generate_logic_map_with_ai(
            {
                "utterances": [{"id": "u1", "text": "测试", "startMs": 0, "speakerId": "s1"}],
                "speakers": [{"id": "s1", "name": "嘉宾"}],
                "llmConfig": {"forceLocalOnly": True},
            }
        )
        self.assertFalse(local_res["ok"])
        self.assertIn("仅本地离线", local_res["error"])

        mock_resp = json.dumps(
            {
                "rootTopic": "AI 播客剪辑",
                "nodes": [
                    {"id": "n1", "parentId": "root", "kind": "viewpoint", "relation": "viewpoint", "headline": "AI 自动结构化", "summary": "自动提炼逻辑导图", "evidenceMs": 1200, "speakerId": "s1"}
                ],
                "edges": [],
            },
            ensure_ascii=False,
        )
        with unittest.mock.patch.object(live_session.podcraft_ai, "call_cloud_llm", return_value=mock_resp):
            ok_res = live_session.generate_logic_map_with_ai(
                {
                    "scenario": "interview",
                    "title": "AI 播客剪辑",
                    "utterances": [{"id": "u1", "text": "AI 自动结构化很关键", "startMs": 1200, "endMs": 3000, "speakerId": "s1"}],
                    "speakers": [{"id": "s1", "name": "嘉宾"}],
                    "llmConfig": {"provider": "deepseek", "model": "deepseek-chat", "apiKey": "sk-test"},
                }
            )
        self.assertTrue(ok_res["ok"])
        self.assertEqual(ok_res["logicMap"]["nodes"][0]["headline"], "AI 自动结构化")

    def test_pinned_speaker_prefers_staying_put_and_suggests_split_when_voiceprint_diverges(self):
        resolver = live_session.SpeakerResolver(
            speakers=[
                {"id": "spk_self", "name": "我", "role": "self"},
                {"id": "spk_other", "name": "小李", "role": "counterpart"},
            ],
            first_speaker_id="spk_self",
            auto_discover=True,
            scenario="chat",
            prep={"presetSpeakerNames": ["我", "小李", "老王"]},
            pinned_speaker_id="spk_self",
        )
        base_feat = np.array([1.0, 0.5, 0.2, 0.1, 0.1, 0.05, 0.02, 0.01, 0.01], dtype=np.float32)
        moderate_feat = np.array([0.85, 0.55, 0.22, 0.12, 0.1, 0.06, 0.02, 0.01, 0.01], dtype=np.float32)
        divergent_feat = np.array([0.05, 0.02, 0.05, 0.1, 0.85, 0.6, 0.3, 0.2, 0.1], dtype=np.float32)

        def _fake_extract(seg):
            mean_val = float(np.mean(seg))
            if mean_val < 0.15:
                return base_feat.copy()
            if mean_val < 0.45:
                return moderate_feat.copy()
            return divergent_feat.copy()

        # Append 3 segments into ring buffer (each 1000ms)
        resolver.append_audio((np.full(16000, 1000, dtype=np.int16)))     # 0..1000ms -> mean ~0.03 (base)
        resolver.append_audio((np.full(16000, 9000, dtype=np.int16)))     # 1000..2000ms -> mean ~0.27 (moderate)
        resolver.append_audio((np.full(16000, 22000, dtype=np.int16)))    # 2000..3000ms -> mean ~0.67 (divergent)

        with unittest.mock.patch.object(live_session.podcraft_ai, "_extract_speaker_feature_vector", side_effect=_fake_extract):
            s1, _, _ = resolver.resolve("u_1", 0, 1000, cloud_speaker_id="0", text="第一句基准发言")
            self.assertEqual(s1, "spk_self")
            self.assertIsNone(resolver.get_utterance_split_suggestion("u_1"))

            # 中等声纹波动 + 即使云端给不同 ID，固定模式下仍不切换且不误报分离
            s2, _, _ = resolver.resolve("u_2", 1000, 2000, cloud_speaker_id="1", text="第二句轻微波动")
            self.assertEqual(s2, "spk_self")
            self.assertIsNone(resolver.get_utterance_split_suggestion("u_2"))

            # 声纹差异过大 -> 仍归属固定发言人，但给出分离建议（优先使用未用过的 presetSpeakerNames）
            s3, _, _ = resolver.resolve("u_3", 2000, 3000, cloud_speaker_id="1", text="第三句明显换人声纹")
            self.assertEqual(s3, "spk_self")
            sug = resolver.get_utterance_split_suggestion("u_3")
            self.assertIsNotNone(sug)
            self.assertTrue(sug["isNewSpeaker"])
            self.assertEqual(sug["suggestedSpeakerName"], "老王")
            self.assertLess(sug["voiceprintSimilarity"], 0.72)

    def test_dialogue_scenario_supports_dynamic_current_topic_and_topic_flow(self):
        prompt = live_session.build_live_insight_prompt(
            {
                "scenario": "dialogue",
                "prep": {"topic": "播客剪辑工作流", "outline": []},
                "speakers": [{"id": "spk_self", "name": "主持人", "role": "self"}],
                "utterances": [
                    {"id": "u_1", "speakerId": "spk_self", "startMs": 1000, "endMs": 5000, "text": "今天我们聊聊 AI 降噪在户外录音里的表现。"}
                ],
                "prevInsight": {"currentTopic": "播客剪辑工作流", "topicFlow": []},
            }
        )
        self.assertIn("currentTopic", prompt)
        self.assertIn("topicFlow", prompt)

        norm = live_session.normalize_live_insight(
            {
                "profile": {"background": [], "stories": [], "viewpoints": []},
                "questions": [],
                "turnSummaries": [],
                "keyPoints": [],
                "outlineCoverage": [],
                "currentTopic": "户外录音 AI 降噪实测",
                "topicFlow": [
                    {"id": "t1", "topic": "开场寒暄", "status": "ended", "relevance": "medium", "startMs": 0},
                    {"id": "t2", "topic": "户外录音 AI 降噪实测", "status": "active", "relevance": "high", "startMs": 1000},
                ],
            },
            scenario="dialogue",
            utterances=[{"id": "u_1", "startMs": 1000, "endMs": 5000, "speakerId": "spk_self"}],
        )
        self.assertEqual(norm["currentTopic"], "户外录音 AI 降噪实测")
        self.assertEqual(len(norm["topicFlow"]), 2)
        self.assertEqual(norm["topicFlow"][1]["status"], "active")

    def test_xfyun_router_push_audio_and_multitrack(self):
        ring = live_session.AudioRingBuffer()
        pcm_arr = np.ones(1600, dtype=np.int16) * 500
        pcm_bytes = pcm_arr.tobytes()
        ring.append(pcm_arr)

        mono_router = live_session.AsrRouter(
            mode="xfyun",
            asr_config={"provider": "xfyun", "cloudProxyUrl": "https://example.invalid"},
            hotwords=[],
            ring=ring,
            on_status=lambda _s, _m: None,
            on_partial=lambda _p: None,
            on_final=lambda _f: None,
            on_error=lambda _msg, _fatal: None,
            on_engine_switch=lambda _eng, _reason: None,
        )
        self.assertEqual(mono_router.initial_engine_name, "xfyun_iat")
        mono_router.push_audio(pcm_bytes)
        mono_router.push_audio(pcm_bytes, start_ms=200)
        q_items = []
        while not mono_router._active._audio_q.empty():
            q_items.append(mono_router._active._audio_q.get_nowait())
        self.assertEqual(len(q_items), 2)
        self.assertEqual(q_items[0][0], 0)
        self.assertEqual(q_items[0][1], pcm_bytes)
        self.assertEqual(q_items[1][0], 200)
        self.assertEqual(q_items[1][1], pcm_bytes)

        multi_router = live_session.AsrRouter(
            mode="xfyun",
            asr_config={"provider": "xfyun", "cloudProxyUrl": "https://example.invalid"},
            hotwords=[],
            ring=ring,
            on_status=lambda _s, _m: None,
            on_partial=lambda _p: None,
            on_final=lambda _f: None,
            on_error=lambda _msg, _fatal: None,
            on_engine_switch=lambda _eng, _reason: None,
            track_channels=[0, 1],
        )
        self.assertTrue(multi_router.is_multitrack)
        multi_router.push_multitrack(
            {
                "startMs": 320,
                "gatedChannels": {0: pcm_arr, 1: pcm_arr * 2},
            }
        )
        multi_router.push_audio(pcm_bytes, start_ms=420)
        multi_router.update_active_channels([0, 1])

        w0_items = []
        while not multi_router._active._workers[0]._audio_q.empty():
            w0_items.append(multi_router._active._workers[0]._audio_q.get_nowait())
        w1_items = []
        while not multi_router._active._workers[1]._audio_q.empty():
            w1_items.append(multi_router._active._workers[1]._audio_q.get_nowait())
        self.assertEqual([x[0] for x in w0_items], [320, 420])
        self.assertEqual([x[0] for x in w1_items], [320])


class TestLiveLlmHotSwitch(unittest.TestCase):
    def test_copilot_corrector_and_analyzer_hot_switch_llm_config(self):
        statuses = []
        copilot = live_session.LiveCopilot(
            scenario="interview",
            prep={"topic": "AI 播客"},
            speakers=[{"id": "spk_1", "name": "主持人", "role": "self"}],
            llm_config={"provider": "local_only", "forceLocalOnly": True},
            on_status=lambda st, msg: statuses.append((st, msg)),
            on_insight=lambda _ins: None,
        )
        analyzer = live_session.LiveSpeakerContentAnalyzer(
            scenario="interview",
            prep={},
            speakers=[{"id": "spk_1", "name": "主持人", "role": "self"}],
            llm_config={"provider": "local_only", "forceLocalOnly": True},
        )
        corrector = live_session.LiveTranscriptCorrector(
            llm_config={"provider": "local_only", "forceLocalOnly": True},
            topic="AI 播客",
            hotwords=[],
            enabled=True,
            on_correction=lambda _u, _s, _c, _r: None,
        )

        copilot.start()
        corrector.start()
        self.assertFalse(copilot.enabled)
        self.assertFalse(corrector.enabled)
        self.assertEqual(statuses[-1][0], "disabled")

        # 热切换为云端 AI 服务
        cloud_cfg = {"provider": "deepseek", "apiKey": "sk-test-key", "model": "deepseek-chat"}
        self.assertTrue(copilot.update_llm_config(cloud_cfg))
        self.assertTrue(corrector.update_llm_config(cloud_cfg))
        analyzer.update_llm_config(cloud_cfg)
        self.assertTrue(copilot.enabled)
        self.assertTrue(corrector.enabled)
        self.assertEqual(analyzer.llm_config.get("provider"), "deepseek")
        self.assertEqual(statuses[-1][0], "idle")

        # 热切回纯本地模式，依然能优雅停止线程
        local_cfg = {"provider": "local_only", "forceLocalOnly": True}
        self.assertFalse(copilot.update_llm_config(local_cfg))
        self.assertFalse(corrector.update_llm_config(local_cfg))
        self.assertEqual(statuses[-1][0], "disabled")

        copilot.wait_current_and_stop(timeout_sec=1.5)
        corrector.stop(timeout_sec=1.5)
        self.assertFalse(copilot._thread.is_alive())
        self.assertFalse(corrector._thread.is_alive())

    def test_asr_router_switch_mode_stops_old_and_starts_new_engine(self):
        from unittest import mock

        class _DummyEng:
            def __init__(self, name: str):
                self.name = name
                self.started = False
                self.stopped = False
                self.paused = False

            def start(self):
                self.started = True

            def stop(self, timeout_sec: float = 3.0):
                self.stopped = True

            def pause(self):
                self.paused = True

            def resume(self):
                self.paused = False

        ring = live_session.AudioRingBuffer()
        switched_events = []
        created = []

        def _fake_local(**kwargs):
            e = _DummyEng("local")
            created.append(e)
            return e

        def _fake_xfyun(**kwargs):
            e = _DummyEng("xfyun")
            created.append(e)
            return e

        def _fake_volc(**kwargs):
            e = _DummyEng("volc")
            created.append(e)
            return e

        with mock.patch.object(live_session, "LocalStreamingAsr", side_effect=_fake_local), \
             mock.patch.object(live_session, "XfyunStreamingAsr", side_effect=_fake_xfyun), \
             mock.patch.object(live_session, "VolcStreamingAsr", side_effect=_fake_volc):
            router = live_session.AsrRouter(
                mode="local",
                asr_config={"provider": "local_sensevoice"},
                hotwords=[],
                ring=ring,
                on_status=lambda _s, _m: None,
                on_partial=lambda _p: None,
                on_final=lambda _f: None,
                on_error=lambda _msg, _f: None,
                on_engine_switch=lambda eng, reason: switched_events.append((eng, reason)),
            )
            router.start()
            self.assertEqual(router.initial_engine_name, "local_sensevoice")
            self.assertTrue(created[0].started)

            eng_name_xf = router.switch_mode(
                "xfyun",
                asr_config={"provider": "xfyun", "cloudProxyUrl": "https://example.invalid"},
            )
            self.assertEqual(eng_name_xf, "xfyun_iat")
            self.assertTrue(created[0].stopped)
            self.assertTrue(created[1].started)
            self.assertFalse(created[1].paused)

            eng_name_volc = router.switch_mode(
                "volcengine",
                asr_config={"provider": "volcengine_doubao"},
                paused=True,
            )
            self.assertEqual(eng_name_volc, "volcengine_sauc_bigmodel")
            self.assertTrue(created[1].stopped)
            self.assertTrue(created[2].started)
            self.assertTrue(created[2].paused)
            self.assertEqual([e[0] for e in switched_events], ["xfyun_iat", "volcengine_sauc_bigmodel"])

    def test_discussion_ai_role_chat_fallback(self):
        res = live_session.chat_diary_with_ai(
            {
                "title": "Q4 增长脑暴",
                "prep": {
                    "scenario": "chat",
                    "topic": "播客分发增长",
                    "aiParticipantRoleName": "反方质疑者",
                    "aiParticipantPersona": "寻找盲区与潜在风险",
                },
                "utterances": [
                    {"id": "u1", "text": "我觉得可以全平台铺短视频切片", "startMs": 0, "endMs": 2000}
                ],
                "userMessage": "从反方视角评估这个方案的风险",
                "llmConfig": {"provider": "local_only", "forceLocalOnly": True},
            }
        )
        self.assertTrue(res.get("ok"))
        self.assertIn("反方质疑者", res.get("reply") or "")
        self.assertEqual(res.get("engine"), "local_discussion_role")

    def test_discussion_fixed_speaker_count_prompt_and_analyzer(self):
        prompt = live_session.build_speaker_content_analysis_prompt(
            {
                "scenario": "chat",
                "prep": {"topic": "产品评审", "chatParticipantMode": "fixed", "speakerCount": 3},
                "speakers": [
                    {"id": "spk_self", "name": "我", "role": "self"},
                    {"id": "spk_other_1", "name": "参与者1", "role": "counterpart"},
                    {"id": "spk_other_2", "name": "参与者2", "role": "counterpart"},
                ],
                "utterances": [
                    {"id": "u1", "text": "我是做前端架构的，这部分延迟需要压到 50ms", "startMs": 0, "endMs": 2000, "speakerId": "spk_other_1"}
                ],
                "mode": "hybrid",
                "allowNewSpeakers": False,
                "maxSpeakers": 3,
            }
        )
        self.assertIn("讨论模式给定人数=3人", prompt)
        self.assertIn("内容聚合与身份猜测", prompt)
        self.assertIn("inferredIdentity", prompt)

        analyzer = live_session.LiveSpeakerContentAnalyzer(
            scenario="chat",
            prep={"chatParticipantMode": "fixed", "speakerCount": 3},
            speakers=[],
            llm_config={"provider": "local_only", "forceLocalOnly": True},
            max_speakers=3,
        )
        self.assertEqual(analyzer.max_speakers, 3)
        self.assertFalse(analyzer.allow_new_speakers)

    def test_normalize_question_evidence_ms_and_fallback(self):
        raw = {
            "profile": {
                "background": [],
                "stories": [{"title": "二次创业", "gist": "转战音频赛道", "evidenceMs": 42000}],
                "viewpoints": [{"claim": "实时性最重要", "support": "端侧延迟低于200ms", "evidenceMs": 68000}],
            },
            "questions": [
                {"type": "deepen", "text": "端侧延迟具体是怎么压到200ms以内的？", "why": "技术细节", "relatedTo": "实时性最重要", "evidenceMs": 68500},
                {"type": "follow_up", "text": "音频赛道和之前有什么不同？", "why": "挖转折", "relatedTo": "二次创业", "evidenceMs": "[00:42]"},
                {"type": "pivot", "text": "后来融资节奏怎么安排的？", "why": "无显式时点回退", "relatedTo": "融资安排"},
            ],
            "turnSummaries": [],
            "keyPoints": [],
            "outlineCoverage": [],
        }
        utterances = [
            {"id": "u1", "text": "之前做过一段企业服务", "startMs": 12000, "endMs": 15000, "speakerId": "guest"},
            {"id": "u2", "text": "后来融资节奏其实很克制", "startMs": 95000, "endMs": 99000, "speakerId": "guest"},
        ]
        norm = live_session.normalize_live_insight(
            raw,
            scenario="interview",
            valid_speaker_ids=["host", "guest"],
            utterances=utterances,
        )
        qs = norm["questions"]
        self.assertEqual(len(qs), 3)
        self.assertEqual(qs[0]["evidenceMs"], 68500)
        self.assertEqual(qs[1]["evidenceMs"], 42000)
        self.assertEqual(qs[2]["evidenceMs"], 95000)


if __name__ == "__main__":
    unittest.main()
