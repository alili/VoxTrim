#!/usr/bin/env python3
"""
iFLYTEK (科大讯飞) IAT v2 streaming ASR & s782b4996 voiceprint client for VoxTrim sidecar.
Uses pure Python stdlib + live_ws.SimpleWebSocket (zero extra third-party dependencies).
Credentials (APISecret) remain on the backend proxy; sidecar fetches short-lived signed wsUrl
via `/api/ai/xfyun/iat-auth` and proxies voiceprint calls via `/api/ai/xfyun/voiceprint`.
"""

from __future__ import annotations

import base64
import hashlib
import hmac
import json
import os
import time
import urllib.error
import urllib.parse
import urllib.request
from concurrent.futures import ThreadPoolExecutor, as_completed
from email.utils import formatdate
from typing import Any, Callable, Dict, List, Optional, Tuple

from live_ws import SimpleWebSocket, WsClosed


def extract_xfyun_ws_text(ws_list: Any) -> str:
    if not isinstance(ws_list, list):
        return ""
    parts: List[str] = []
    for item in ws_list:
        if not isinstance(item, dict):
            continue
        cw = item.get("cw")
        if isinstance(cw, list) and cw:
            first = cw[0]
            if isinstance(first, dict):
                w = first.get("w")
                if isinstance(w, str):
                    parts.append(w)
    return "".join(parts)


def parse_xfyun_iat_wpgs(pages: Dict[int, str], result: Dict[str, Any]) -> str:
    """
    Applies iFLYTEK dynamic correction (`dwa: "wpgs"`) to `pages` in place
    and returns the assembled full transcript string so far.
    """
    if not isinstance(result, dict):
        return "".join(pages[k] for k in sorted(pages))

    sn = int(result.get("sn") or (max(pages.keys()) + 1 if pages else 1))
    pgs = str(result.get("pgs") or "").strip()
    text = extract_xfyun_ws_text(result.get("ws"))

    if pgs == "rpl":
        rg = result.get("rg")
        if isinstance(rg, list) and len(rg) >= 2:
            start_sn = int(rg[0])
            end_sn = int(rg[1])
            for key in list(pages.keys()):
                if start_sn <= key <= end_sn:
                    del pages[key]
    pages[sn] = text
    return "".join(pages[k] for k in sorted(pages))


def build_xfyun_local_signed_url(
    host: str,
    path: str,
    method: str,
    api_key: str,
    api_secret: str,
    protocol: str = "wss",
    date_str: Optional[str] = None,
) -> str:
    date_val = date_str or formatdate(usegmt=True)
    signature_origin = f"host: {host}\ndate: {date_val}\n{method.upper()} {path} HTTP/1.1"
    sig_sha = hmac.new(
        api_secret.strip().encode("utf-8"),
        signature_origin.encode("utf-8"),
        digestmod=hashlib.sha256,
    ).digest()
    signature = base64.b64encode(sig_sha).decode("ascii")
    authorization_origin = (
        f'api_key="{api_key.strip()}", algorithm="hmac-sha256", '
        f'headers="host date request-line", signature="{signature}"'
    )
    authorization = base64.b64encode(authorization_origin.encode("utf-8")).decode("ascii")
    qs = urllib.parse.urlencode(
        {
            "authorization": authorization,
            "date": date_val,
            "host": host,
        }
    )
    return f"{protocol}://{host}{path}?{qs}"


def request_xfyun_iat_auth(
    cloud_proxy_url: str,
    auth_token: str,
    timeout_sec: float = 12.0,
) -> Tuple[str, str]:
    clean_proxy = cloud_proxy_url.strip().rstrip("/")
    if not clean_proxy:
        app_id = os.environ.get("XFYUN_APP_ID", "").strip()
        api_key = os.environ.get("XFYUN_API_KEY", "").strip()
        api_secret = os.environ.get("XFYUN_API_SECRET", "").strip()
        if app_id and api_key and api_secret:
            return app_id, build_xfyun_local_signed_url(
                host="iat-api.xfyun.cn",
                path="/v2/iat",
                method="GET",
                api_key=api_key,
                api_secret=api_secret,
                protocol="wss",
            )
        raise RuntimeError("缺少云端代理地址，无法获取讯飞听写鉴权")

    req = urllib.request.Request(
        f"{clean_proxy}/api/ai/xfyun/iat-auth",
        data=b"{}",
        headers={
            "Content-Type": "application/json",
            "Authorization": f"Bearer {auth_token.strip()}",
            "User-Agent": "VoxTrim-Sidecar/3.0",
        },
        method="POST",
    )
    try:
        with urllib.request.urlopen(req, timeout=timeout_sec) as resp:
            raw = resp.read().decode("utf-8", errors="replace")
            data = json.loads(raw)
    except urllib.error.HTTPError as exc:
        err_body = exc.read().decode("utf-8", errors="replace")
        try:
            err_json = json.loads(err_body)
            msg = err_json.get("error") or err_body
        except Exception:
            msg = err_body
        raise RuntimeError(f"获取讯飞听写鉴权失败 ({exc.code}): {msg}") from exc
    except Exception as exc:
        raise RuntimeError(f"获取讯飞听写鉴权异常: {exc}") from exc

    app_id = str(data.get("appId") or "").strip()
    ws_url = str(data.get("wsUrl") or "").strip()
    if not app_id or not ws_url:
        raise RuntimeError("后端未返回有效的讯飞 appId 或 wsUrl")
    return app_id, ws_url


def call_xfyun_voiceprint(
    cloud_proxy_url: str,
    auth_token: str,
    func: str,
    payload: Dict[str, Any],
    timeout_sec: float = 15.0,
) -> Dict[str, Any]:
    clean_proxy = cloud_proxy_url.strip().rstrip("/")
    if not clean_proxy:
        raise RuntimeError("缺少云端代理地址，无法调用讯飞声纹接口")
    body = dict(payload)
    body["func"] = func
    req = urllib.request.Request(
        f"{clean_proxy}/api/ai/xfyun/voiceprint",
        data=json.dumps(body, ensure_ascii=False).encode("utf-8"),
        headers={
            "Content-Type": "application/json",
            "Authorization": f"Bearer {auth_token.strip()}",
            "User-Agent": "VoxTrim-Sidecar/3.0",
        },
        method="POST",
    )
    try:
        with urllib.request.urlopen(req, timeout=timeout_sec) as resp:
            raw = resp.read().decode("utf-8", errors="replace")
            return json.loads(raw)
    except urllib.error.HTTPError as exc:
        err_body = exc.read().decode("utf-8", errors="replace")
        try:
            err_json = json.loads(err_body)
            msg = err_json.get("error") or err_body
        except Exception:
            msg = err_body
        raise RuntimeError(f"讯飞声纹代理失败 ({exc.code}): {msg}") from exc
    except Exception as exc:
        raise RuntimeError(f"讯飞声纹代理异常: {exc}") from exc


def transcribe_pcm16_chunk_with_xfyun_iat(
    pcm16_bytes: bytes,
    app_id: str,
    ws_url: str,
    accent: str = "mandarin",
    language: str = "zh_cn",
    vad_eos: int = 5000,
    timeout_sec: float = 30.0,
) -> str:
    if not pcm16_bytes:
        return ""
    ws = SimpleWebSocket.connect(ws_url, timeout=10.0)
    pages: Dict[int, str] = {}
    final_text = ""
    try:
        frame_size = 1280 * 8  # 320ms of 16kHz PCM16
        total_len = len(pcm16_bytes)
        offset = 0
        first_frame = True

        while offset < total_len:
            end = min(total_len, offset + frame_size)
            chunk = pcm16_bytes[offset:end]
            audio_b64 = base64.b64encode(chunk).decode("ascii")
            if first_frame:
                business: Dict[str, Any] = {
                    "domain": "iat",
                    "language": language,
                    "vad_eos": vad_eos,
                    "dwa": "wpgs",
                }
                if language == "zh_cn" and accent:
                    business["accent"] = accent
                msg = {
                    "common": {"app_id": app_id},
                    "business": business,
                    "data": {
                        "status": 0,
                        "format": "audio/L16;rate=16000",
                        "encoding": "raw",
                        "audio": audio_b64,
                    },
                }
                first_frame = False
            else:
                msg = {
                    "data": {
                        "status": 1,
                        "format": "audio/L16;rate=16000",
                        "encoding": "raw",
                        "audio": audio_b64,
                    }
                }
            ws.send_text(json.dumps(msg, ensure_ascii=False))
            offset = end
            if offset < total_len:
                time.sleep(0.02)

        # Send final end-of-stream frame
        ws.send_text(
            json.dumps(
                {
                    "data": {
                        "status": 2,
                        "format": "audio/L16;rate=16000",
                        "encoding": "raw",
                        "audio": "",
                    }
                }
            )
        )

        deadline = time.monotonic() + timeout_sec
        while time.monotonic() < deadline:
            try:
                opcode, raw_payload = ws.recv()
            except WsClosed:
                break
            if opcode != 0x1 or not raw_payload:
                continue
            resp = json.loads(raw_payload.decode("utf-8", errors="replace"))
            code = int(resp.get("code") or 0)
            if code != 0:
                raise RuntimeError(f"讯飞听写返回错误 (code={code}): {resp.get('message')}")
            data = resp.get("data") or {}
            result = data.get("result")
            if result:
                final_text = parse_xfyun_iat_wpgs(pages, result)
            if int(data.get("status") or 0) == 2:
                break
    finally:
        ws.close()
    return final_text.strip()


def transcribe_buffer_with_xfyun(
    samples,
    track_label: str,
    pct_base: int,
    pct_span: int,
    cloud_proxy_url: str,
    auth_token: str,
    accent: str = "mandarin",
    initial_app_id: str = "",
    initial_ws_url: str = "",
    emit_progress: Optional[Callable[[int, str], None]] = None,
) -> List[Dict[str, Any]]:
    import numpy as np  # type: ignore
    import podcraft_ai

    norm_samples = podcraft_ai.normalize_for_asr(samples)
    raw_vad = podcraft_ai.segment_speech_with_silero_vad(norm_samples)
    # Keep each IAT session <= 42s (iFLYTEK IAT single-session hard limit is 60s)
    vad_segments = podcraft_ai.coalesce_vad_segments_for_cloud_asr(
        raw_vad,
        norm_samples,
        hard_max_sec=42.0,
    )
    if not vad_segments:
        return []

    total_segs = len(vad_segments)
    if emit_progress:
        emit_progress(
            pct_base,
            f"正在切分「{track_label}」人声片段并通过科大讯飞听写并发识别 ({total_segs} 段)...",
        )

    language = "en_us" if accent == "en_us" else "zh_cn"

    def _recognize_chunk(seg_idx: int, s_samp: int, e_samp: int) -> Tuple[int, str]:
        chunk = norm_samples[s_samp:e_samp]
        pcm16 = np.clip(np.rint(chunk * 32767.0), -32768, 32767).astype("<i2").tobytes()
        if seg_idx == 0 and initial_app_id and initial_ws_url:
            app_id, ws_url = initial_app_id, initial_ws_url
        else:
            app_id, ws_url = request_xfyun_iat_auth(cloud_proxy_url, auth_token)
        text = transcribe_pcm16_chunk_with_xfyun_iat(
            pcm16_bytes=pcm16,
            app_id=app_id,
            ws_url=ws_url,
            accent=accent,
            language=language,
        )
        return seg_idx, text

    texts_by_idx: Dict[int, str] = {}
    workers = min(2, max(1, total_segs))
    completed = 0
    with ThreadPoolExecutor(max_workers=workers) as executor:
        future_map = {
            executor.submit(_recognize_chunk, idx, s_samp, e_samp): idx
            for idx, (s_samp, e_samp) in enumerate(vad_segments)
        }
        try:
            for fut in as_completed(future_map):
                seg_idx, text = fut.result()
                texts_by_idx[seg_idx] = text
                completed += 1
                if emit_progress:
                    sub_pct = pct_base + int((completed / max(1, total_segs)) * pct_span)
                    emit_progress(
                        sub_pct,
                        f"讯飞听写「{track_label}」：已完成 {completed}/{total_segs} 个语音段...",
                    )
        except Exception:
            for pending_fut in future_map:
                pending_fut.cancel()
            raise

    all_tokens: List[Dict[str, Any]] = []
    for idx, (s_samp, e_samp) in enumerate(vad_segments):
        seg_text = texts_by_idx.get(idx, "")
        seg_start_ms = int(round((s_samp / 16000.0) * 1000.0))
        seg_end_ms = int(round((e_samp / 16000.0) * 1000.0))
        raw_toks, event_tag = podcraft_ai.tokenize_asr_text_into_units(seg_text)
        if not raw_toks and not event_tag:
            continue
        rel_ts = podcraft_ai.estimate_energy_weighted_timestamps(
            norm_samples[s_samp:e_samp], raw_toks
        )
        seg_tokens = podcraft_ai.postprocess_asr_tokens(
            raw_toks, rel_ts, seg_start_ms, seg_end_ms, event_tag=event_tag
        )
        all_tokens.extend(seg_tokens)

    return podcraft_ai.refine_tokens_with_16k_envelope(all_tokens, norm_samples)


def _group_tokens_into_utterances(
    raw_tokens: List[Dict[str, Any]],
    pause_gap_ms: int = 600,
    max_utt_ms: int = 7500,
) -> List[List[Dict[str, Any]]]:
    groups: List[List[Dict[str, Any]]] = []
    cur: List[Dict[str, Any]] = []
    for tok in raw_tokens:
        if not cur:
            cur.append(tok)
            continue
        gap = int(tok["startMs"]) - int(cur[-1]["endMs"])
        span = int(tok["endMs"]) - int(cur[0]["startMs"])
        if gap > pause_gap_ms or span > max_utt_ms:
            groups.append(cur)
            cur = [tok]
        else:
            cur.append(tok)
    if cur:
        groups.append(cur)
    return groups


def _extract_best_voiceprint_pcm16_b64(samples_16k, start_ms: int, end_ms: int) -> str:
    import numpy as np  # type: ignore

    s_samp = max(0, int(round((start_ms / 1000.0) * 16000.0)))
    e_samp = min(len(samples_16k), int(round((end_ms / 1000.0) * 16000.0)))
    seg = samples_16k[s_samp:e_samp]
    max_len = 5 * 16000
    if len(seg) > max_len:
        # Pick the 5s window with highest RMS energy
        best_start = 0
        best_energy = -1.0
        step = 16000
        for off in range(0, len(seg) - max_len + 1, step):
            win = seg[off : off + max_len]
            energy = float(np.mean(win * win))
            if energy > best_energy:
                best_energy = energy
                best_start = off
        seg = seg[best_start : best_start + max_len]
    pcm16 = np.clip(np.rint(seg * 32767.0), -32768, 32767).astype("<i2").tobytes()
    return base64.b64encode(pcm16).decode("ascii")


def diarize_single_track_with_xfyun_voiceprint(
    samples_16k,
    raw_tokens: List[Dict[str, Any]],
    cloud_proxy_url: str,
    auth_token: str,
    max_speakers: int = 6,
    score_threshold: float = 0.62,
    project_name: str = "桌面端工程",
) -> Tuple[List[str], List[Tuple[int, int, str]], Dict[str, List[Dict[str, Any]]]]:
    """
    Uses iFLYTEK s782b4996 voiceprint API (createGroup / createFeature / searchFea / deleteGroup)
    to cluster single-file utterances into speakers.
    """
    if not raw_tokens:
        return [], [], {}

    groups = _group_tokens_into_utterances(raw_tokens)
    if len(groups) < 2:
        return [], [], {}

    group_id = f"vt_{hashlib.sha1(f'{time.time()}_{len(raw_tokens)}'.encode('utf-8')).hexdigest()[:12]}"
    call_xfyun_voiceprint(
        cloud_proxy_url,
        auth_token,
        "createGroup",
        {
            "groupId": group_id,
            "groupName": "VoxTrim Diarize Temp",
            "groupInfo": project_name[:80],
        },
    )

    speaker_order: List[str] = []
    assigned_speakers: List[Optional[str]] = [None] * len(groups)

    try:
        for idx, grp in enumerate(groups):
            s_ms = int(grp[0]["startMs"])
            e_ms = int(grp[-1]["endMs"])
            dur_ms = e_ms - s_ms
            if dur_ms < 1600:
                continue

            audio_b64 = _extract_best_voiceprint_pcm16_b64(samples_16k, s_ms, e_ms)
            if not speaker_order:
                spk_id = "spk_1"
                call_xfyun_voiceprint(
                    cloud_proxy_url,
                    auth_token,
                    "createFeature",
                    {
                        "groupId": group_id,
                        "featureId": spk_id,
                        "featureInfo": f"Speaker 1 ({s_ms}ms)",
                        "audioBase64": audio_b64,
                        "encoding": "raw",
                        "sampleRate": 16000,
                        "channels": 1,
                        "bitDepth": 16,
                        "projectName": project_name,
                    },
                )
                speaker_order.append(spk_id)
                assigned_speakers[idx] = spk_id
                continue

            search_res = call_xfyun_voiceprint(
                cloud_proxy_url,
                auth_token,
                "searchFea",
                {
                    "groupId": group_id,
                    "topK": min(3, len(speaker_order)),
                    "audioBase64": audio_b64,
                    "encoding": "raw",
                    "sampleRate": 16000,
                    "channels": 1,
                    "bitDepth": 16,
                    "projectName": project_name,
                },
            )
            score_list = (search_res.get("result") or {}).get("scoreList") or []
            best_item = score_list[0] if isinstance(score_list, list) and score_list else {}
            best_score = float(best_item.get("score") or 0.0)
            best_fid = str(best_item.get("featureId") or "").strip()

            if best_fid and best_score >= score_threshold:
                assigned_speakers[idx] = best_fid
            elif len(speaker_order) < max_speakers and dur_ms >= 2200:
                spk_id = f"spk_{len(speaker_order) + 1}"
                call_xfyun_voiceprint(
                    cloud_proxy_url,
                    auth_token,
                    "createFeature",
                    {
                        "groupId": group_id,
                        "featureId": spk_id,
                        "featureInfo": f"Speaker {len(speaker_order) + 1} ({s_ms}ms)",
                        "audioBase64": audio_b64,
                        "encoding": "raw",
                        "sampleRate": 16000,
                        "channels": 1,
                        "bitDepth": 16,
                        "projectName": project_name,
                    },
                )
                speaker_order.append(spk_id)
                assigned_speakers[idx] = spk_id
            elif best_fid:
                assigned_speakers[idx] = best_fid
            else:
                assigned_speakers[idx] = speaker_order[0]
    finally:
        try:
            call_xfyun_voiceprint(
                cloud_proxy_url,
                auth_token,
                "deleteGroup",
                {"groupId": group_id},
            )
        except Exception:
            pass

    if len(speaker_order) < 2:
        return [], [], {}

    # Fill short unassigned segments from nearest neighbor
    last_spk = speaker_order[0]
    for i in range(len(assigned_speakers)):
        if assigned_speakers[i]:
            last_spk = assigned_speakers[i]  # type: ignore[assignment]
        else:
            assigned_speakers[i] = last_spk

    segments: List[Tuple[int, int, str]] = []
    tokens_by_speaker: Dict[str, List[Dict[str, Any]]] = {sp: [] for sp in speaker_order}
    for idx, grp in enumerate(groups):
        sp = assigned_speakers[idx] or speaker_order[0]
        s_ms = int(grp[0]["startMs"])
        e_ms = int(grp[-1]["endMs"])
        segments.append((s_ms, e_ms, sp))
        for tok in grp:
            t_copy = dict(tok)
            t_copy["speakerId"] = sp
            tokens_by_speaker[sp].append(t_copy)

    return speaker_order, segments, tokens_by_speaker
