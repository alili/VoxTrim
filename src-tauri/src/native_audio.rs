use base64::{engine::general_purpose::STANDARD as BASE64, Engine as _};
use cpal::traits::{DeviceTrait, HostTrait, StreamTrait};
use cpal::{SampleFormat, StreamConfig};
use serde::{Deserialize, Serialize};
use std::collections::VecDeque;
use std::fs::{self, File};
use std::io::{BufWriter, ErrorKind, Write};
use std::path::Path;
use std::process::{Child, ChildStdin, Command, Stdio};
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::{mpsc, Arc, Mutex, OnceLock};
use std::thread::{self, JoinHandle};
use std::time::{Duration, Instant};
use tauri::{AppHandle, Emitter};

const DEFAULT_NATIVE_COMPRESSED_BITRATE_KBPS: u32 = 96;

#[derive(Debug, Clone, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct NativeTrackRecordingSpec {
    pub channel_index: usize,
    pub file_path: String,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct NativeTrackFileInfo {
    pub channel_index: usize,
    pub file_path: String,
    pub sample_rate: u32,
    pub bit_depth: u16,
    pub channels: u16,
    pub format: String,
    pub bitrate_kbps: Option<u32>,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct NativeAudioDeviceDto {
    pub name: String,
    pub channel_count: usize,
    pub sample_rate: u32,
    pub is_default: bool,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct NativeOutputLatencyDto {
    pub latency_sec: f64,
    pub sample_rate: f64,
    pub device_frames: u32,
    pub safety_frames: u32,
    pub buffer_frames: u32,
    pub stream_frames: u32,
    pub is_wireless: bool,
    pub device_name: String,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct NativeCaptureInfo {
    pub device_name: String,
    pub channel_count: usize,
    pub sample_rate: u32,
    pub track_files: Vec<NativeTrackFileInfo>,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
struct NativeLevelsPayload {
    levels: Vec<f32>,
    recorded_ms: u64,
}

pub(crate) fn normalize_audio_format(raw: Option<&str>) -> &'static str {
    match raw.map(|s| s.trim().to_ascii_lowercase()).as_deref() {
        Some("m4a") | Some("aac") => "m4a",
        Some("mp3") => "mp3",
        _ => "wav",
    }
}

fn replace_audio_extension(path: &str, ext: &str) -> String {
    let p = Path::new(path);
    p.with_extension(ext).to_string_lossy().to_string()
}

enum SinkBackend {
    Wav(hound::WavWriter<BufWriter<File>>),
    Ffmpeg {
        child: Child,
        stdin: Option<BufWriter<ChildStdin>>,
        broken_pipe: bool,
    },
}

struct TrackAudioSink {
    channel_index: usize,
    file_path: String,
    format: String,
    bitrate_kbps: Option<u32>,
    sample_rate: u32,
    samples_since_flush: u64,
    bytes_written: u64,
    bytes_since_flush: u64,
    pcm_scratch: Vec<u8>,
    backend: SinkBackend,
}

impl TrackAudioSink {
    fn open_wav(channel_index: usize, path: &str, sample_rate: u32) -> Result<Self, String> {
        let safe_rate = sample_rate.max(8000);
        let spec = hound::WavSpec {
            channels: 1,
            sample_rate: safe_rate,
            bits_per_sample: 16,
            sample_format: hound::SampleFormat::Int,
        };
        let file = File::create(path)
            .map_err(|e| format!("创建分轨 WAV 失败 ({}): {}", path, e))?;
        let writer = hound::WavWriter::new(BufWriter::with_capacity(64 * 1024, file), spec)
            .map_err(|e| format!("初始化分轨 WAV 头失败 ({}): {}", path, e))?;
        Ok(Self {
            channel_index,
            file_path: path.to_string(),
            format: "wav".to_string(),
            bitrate_kbps: None,
            sample_rate: safe_rate,
            samples_since_flush: 0,
            bytes_written: 0,
            bytes_since_flush: 0,
            pcm_scratch: Vec::new(),
            backend: SinkBackend::Wav(writer),
        })
    }

    fn open(
        channel_index: usize,
        path: &str,
        sample_rate: u32,
        audio_format: &str,
    ) -> Result<Self, String> {
        let safe_rate = sample_rate.max(8000);
        let norm_fmt = normalize_audio_format(Some(audio_format));
        let target_path = replace_audio_extension(path, norm_fmt);
        let p = Path::new(&target_path);
        if let Some(parent) = p.parent() {
            if !parent.as_os_str().is_empty() {
                fs::create_dir_all(parent)
                    .map_err(|e| format!("创建分轨目录失败 ({}): {}", parent.display(), e))?;
            }
        }

        if norm_fmt == "m4a" || norm_fmt == "mp3" {
            let rate_str = safe_rate.to_string();
            let bitrate_str = format!("{}k", DEFAULT_NATIVE_COMPRESSED_BITRATE_KBPS);
            let mut args: Vec<&str> = vec![
                "-hide_banner",
                "-loglevel",
                "error",
                "-y",
                "-f",
                "s16le",
                "-ar",
                &rate_str,
                "-ac",
                "1",
                "-i",
                "pipe:0",
            ];
            if norm_fmt == "m4a" {
                args.extend([
                    "-c:a",
                    "aac",
                    "-b:a",
                    &bitrate_str,
                    "-movflags",
                    "+faststart",
                    "-f",
                    "mp4",
                    &target_path,
                ]);
            } else {
                args.extend([
                    "-c:a",
                    "libmp3lame",
                    "-b:a",
                    &bitrate_str,
                    "-f",
                    "mp3",
                    &target_path,
                ]);
            }

            if let Ok(mut child) = Command::new(crate::audio_dsp::find_ffmpeg_bin())
                .args(&args)
                .stdin(Stdio::piped())
                .stdout(Stdio::null())
                .stderr(Stdio::null())
                .spawn()
            {
                if let Some(stdin) = child.stdin.take() {
                    return Ok(Self {
                        channel_index,
                        file_path: target_path,
                        format: norm_fmt.to_string(),
                        bitrate_kbps: Some(DEFAULT_NATIVE_COMPRESSED_BITRATE_KBPS),
                        sample_rate: safe_rate,
                        samples_since_flush: 0,
                        bytes_written: 0,
                        bytes_since_flush: 0,
                        pcm_scratch: Vec::with_capacity(16_384),
                        backend: SinkBackend::Ffmpeg {
                            child,
                            stdin: Some(BufWriter::with_capacity(64 * 1024, stdin)),
                            broken_pipe: false,
                        },
                    });
                }
                let _ = child.kill();
                let _ = child.wait();
            }

            // Fallback to WAV if FFmpeg is unavailable
            let fallback_path = replace_audio_extension(path, "wav");
            return Self::open_wav(channel_index, &fallback_path, safe_rate);
        }

        Self::open_wav(channel_index, &target_path, safe_rate)
    }

    fn write_i16_slice(&mut self, samples: &[i16]) {
        if samples.is_empty() {
            return;
        }
        match &mut self.backend {
            SinkBackend::Wav(writer) => {
                for &s in samples {
                    let _ = writer.write_sample(s);
                }
                self.bytes_written += (samples.len() * 2) as u64;
                self.samples_since_flush += samples.len() as u64;
                if self.samples_since_flush >= (self.sample_rate as u64) * 2 {
                    let _ = writer.flush();
                    self.samples_since_flush = 0;
                }
            }
            SinkBackend::Ffmpeg {
                stdin,
                broken_pipe,
                ..
            } => {
                if *broken_pipe {
                    return;
                }
                let Some(writer) = stdin.as_mut() else {
                    return;
                };
                self.pcm_scratch.clear();
                self.pcm_scratch.reserve(samples.len() * 2);
                for &s in samples {
                    self.pcm_scratch.extend_from_slice(&s.to_le_bytes());
                }
                if let Err(err) = writer.write_all(&self.pcm_scratch) {
                    if err.kind() == ErrorKind::BrokenPipe {
                        *broken_pipe = true;
                        *stdin = None;
                    }
                    return;
                }
                let n = self.pcm_scratch.len() as u64;
                self.bytes_written += n;
                self.bytes_since_flush += n;
                if self.bytes_since_flush >= (self.sample_rate as u64) * 2 {
                    if writer.flush().is_err() {
                        *broken_pipe = true;
                        *stdin = None;
                    } else {
                        self.bytes_since_flush = 0;
                    }
                }
            }
        }
    }

    fn close_input(&mut self) {
        if let SinkBackend::Ffmpeg {
            stdin,
            broken_pipe,
            ..
        } = &mut self.backend
        {
            if let Some(mut writer) = stdin.take() {
                if !*broken_pipe && self.bytes_written == 0 {
                    // Pad 100ms silence so FFmpeg never exits with an error on 0-byte stdin
                    let silence_samples = (self.sample_rate as usize / 10).max(800);
                    let silence = vec![0u8; silence_samples * 2];
                    let _ = writer.write_all(&silence);
                }
                let _ = writer.flush();
                drop(writer);
            }
        }
    }

    fn finish(self, deadline: Instant) {
        match self.backend {
            SinkBackend::Wav(writer) => {
                let _ = writer.finalize();
            }
            SinkBackend::Ffmpeg {
                mut child,
                stdin,
                ..
            } => {
                drop(stdin);
                loop {
                    match child.try_wait() {
                        Ok(Some(_)) => break,
                        Ok(None) => {
                            if Instant::now() >= deadline {
                                let _ = child.kill();
                                let _ = child.wait();
                                break;
                            }
                            thread::sleep(Duration::from_millis(15));
                        }
                        Err(_) => break,
                    }
                }
            }
        }
    }
}

enum AudioWriterCmd {
    Batch(Vec<(usize, Vec<i16>)>),
    Finish,
}

fn finish_audio_writer(
    wav_tx: Option<mpsc::SyncSender<AudioWriterCmd>>,
    wav_jh: Option<JoinHandle<()>>,
) {
    if let Some(tx) = wav_tx {
        let _ = tx.send(AudioWriterCmd::Finish);
        drop(tx);
    }
    if let Some(wjh) = wav_jh {
        let _ = wjh.join();
    }
}

fn spawn_audio_writer_thread(
    specs: Vec<NativeTrackRecordingSpec>,
    sample_rate: u32,
    audio_format: &str,
) -> Result<
    (
        Option<mpsc::SyncSender<AudioWriterCmd>>,
        Option<JoinHandle<()>>,
        Vec<NativeTrackFileInfo>,
    ),
    String,
> {
    if specs.is_empty() {
        return Ok((None, None, Vec::new()));
    }
    let safe_rate = sample_rate.max(8000);
    let mut sinks = Vec::with_capacity(specs.len());
    let mut infos = Vec::with_capacity(specs.len());
    for sp in specs {
        let sink = TrackAudioSink::open(sp.channel_index, &sp.file_path, safe_rate, audio_format)?;
        infos.push(NativeTrackFileInfo {
            channel_index: sp.channel_index,
            file_path: sink.file_path.clone(),
            sample_rate: safe_rate,
            bit_depth: 16,
            channels: 1,
            format: sink.format.clone(),
            bitrate_kbps: sink.bitrate_kbps,
        });
        sinks.push(sink);
    }

    let (tx, rx) = mpsc::sync_channel::<AudioWriterCmd>(256);
    let jh = thread::Builder::new()
        .name("native-audio-writer".to_string())
        .spawn(move || {
            for cmd in rx {
                match cmd {
                    AudioWriterCmd::Batch(batch) => {
                        for (ch_idx, samples) in batch {
                            if let Some(sink) = sinks.iter_mut().find(|s| s.channel_index == ch_idx)
                            {
                                sink.write_i16_slice(&samples);
                            }
                        }
                    }
                    AudioWriterCmd::Finish => break,
                }
            }
            // Phase 1: close all FFmpeg stdin pipes so every track finalizes in parallel
            for sink in sinks.iter_mut() {
                sink.close_input();
            }
            // Phase 2: wait for all sinks with a shared bounded deadline
            let deadline = Instant::now() + Duration::from_secs(15);
            for sink in sinks {
                sink.finish(deadline);
            }
        })
        .map_err(|e| format!("创建分轨写盘线程失败: {}", e))?;

    Ok((Some(tx), Some(jh), infos))
}

#[inline]
fn f32_to_i16(v: f32) -> i16 {
    let clamped = v.clamp(-1.0, 1.0);
    if clamped < 0.0 {
        (clamped * 32768.0).round() as i16
    } else {
        (clamped * 32767.0).round() as i16
    }
}

struct ActiveCaptureState {
    stop_tx: mpsc::Sender<()>,
    paused: Arc<AtomicBool>,
    stopping: Arc<AtomicBool>,
    join_handle: Option<JoinHandle<()>>,
}

static ACTIVE_CAPTURE: OnceLock<Mutex<Option<ActiveCaptureState>>> = OnceLock::new();

fn capture_lock() -> &'static Mutex<Option<ActiveCaptureState>> {
    ACTIVE_CAPTURE.get_or_init(|| Mutex::new(None))
}

fn find_input_device(
    host: &cpal::Host,
    device_name: &str,
) -> Result<(cpal::Device, String), String> {
    let target = device_name.trim();
    if target.is_empty() {
        let dev = host
            .default_input_device()
            .ok_or_else(|| "未找到默认音频输入设备".to_string())?;
        let name = dev.name().unwrap_or_else(|_| "默认输入设备".to_string());
        return Ok((dev, name));
    }

    let devices: Vec<(cpal::Device, String)> = host
        .input_devices()
        .map_err(|e| format!("枚举 CoreAudio 输入设备失败: {}", e))?
        .filter_map(|d| d.name().ok().map(|n| (d, n)))
        .collect();

    if let Some((d, n)) = devices.iter().find(|(_, n)| n == target) {
        return Ok((d.clone(), n.clone()));
    }
    let lower = target.to_lowercase();
    if let Some((d, n)) = devices.iter().find(|(_, n)| n.to_lowercase().contains(&lower)) {
        return Ok((d.clone(), n.clone()));
    }
    Err(format!("未找到音频输入设备: {}", target))
}

fn resolve_device_max_channels_and_rate(dev: &cpal::Device) -> (usize, u32) {
    let default_cfg = dev.default_input_config().ok();
    let default_ch = default_cfg.as_ref().map(|c| c.channels() as usize).unwrap_or(1);
    let default_rate = default_cfg
        .as_ref()
        .map(|c| c.sample_rate().0)
        .unwrap_or(48000);

    let mut max_ch = default_ch;
    let mut best_rate = default_rate;
    if let Ok(ranges) = dev.supported_input_configs() {
        for r in ranges {
            let ch = r.channels() as usize;
            let min_r = r.min_sample_rate().0;
            let max_r = r.max_sample_rate().0;
            if ch > max_ch {
                max_ch = ch;
                best_rate = if default_rate >= min_r && default_rate <= max_r {
                    default_rate
                } else {
                    default_rate.clamp(min_r, max_r)
                };
            }
        }
    }
    (max_ch.max(1), best_rate)
}

fn resolve_device_best_config(
    dev: &cpal::Device,
    prefer_mono: bool,
) -> Result<(usize, u32, SampleFormat), String> {
    let default_cfg = dev
        .default_input_config()
        .map_err(|e| format!("读取设备配置失败: {}", e))?;
    let default_rate = default_cfg.sample_rate().0;
    let default_fmt = default_cfg.sample_format();
    let (max_ch, best_rate) = resolve_device_max_channels_and_rate(dev);
    let target_ch = if prefer_mono { 1 } else { max_ch };

    if let Ok(ranges) = dev.supported_input_configs() {
        let mut fallback: Option<(usize, u32, SampleFormat)> = None;
        for r in ranges {
            let ch = r.channels() as usize;
            let min_r = r.min_sample_rate().0;
            let max_r = r.max_sample_rate().0;
            let rate = if best_rate >= min_r && best_rate <= max_r {
                best_rate
            } else if default_rate >= min_r && default_rate <= max_r {
                default_rate
            } else {
                best_rate.clamp(min_r, max_r)
            };
            if ch == target_ch && r.sample_format() == default_fmt {
                return Ok((ch, rate, r.sample_format()));
            }
            if ch == target_ch && fallback.is_none() {
                fallback = Some((ch, rate, r.sample_format()));
            }
        }
        if let Some(hit) = fallback {
            return Ok(hit);
        }
    }
    Ok((
        if prefer_mono {
            default_cfg.channels() as usize
        } else {
            max_ch
        },
        best_rate,
        default_fmt,
    ))
}

#[tauri::command]
pub async fn native_audio_list_devices() -> Result<Vec<NativeAudioDeviceDto>, String> {
    tauri::async_runtime::spawn_blocking(|| {
        let host = cpal::default_host();
        let default_name = host
            .default_input_device()
            .and_then(|d| d.name().ok())
            .unwrap_or_default();

        let devices = host
            .input_devices()
            .map_err(|e| format!("无法列出 CoreAudio 设备: {}", e))?;

        let mut result = Vec::new();
        for dev in devices {
            let Ok(name) = dev.name() else {
                continue;
            };
            let (channel_count, sample_rate) = resolve_device_max_channels_and_rate(&dev);
            result.push(NativeAudioDeviceDto {
                is_default: !default_name.is_empty() && name == default_name,
                name,
                channel_count,
                sample_rate,
            });
        }
        Ok(result)
    })
    .await
    .map_err(|e| format!("枚举音频设备失败: {}", e))?
}

fn resolve_output_device_channels_and_rate(dev: &cpal::Device) -> (usize, u32) {
    let mut max_ch = 2usize;
    let mut best_rate = 48000u32;

    if let Ok(def_cfg) = dev.default_output_config() {
        max_ch = max_ch.max(def_cfg.channels() as usize);
        best_rate = def_cfg.sample_rate().0;
    }

    if let Ok(configs) = dev.supported_output_configs() {
        for cfg in configs {
            max_ch = max_ch.max(cfg.channels() as usize);
            let max_r = cfg.max_sample_rate().0;
            let min_r = cfg.min_sample_rate().0;
            if min_r <= 48000 && max_r >= 48000 {
                best_rate = 48000;
            } else if max_r > 0 {
                best_rate = max_r;
            }
        }
    }

    (max_ch, best_rate)
}

#[tauri::command]
pub async fn native_audio_list_output_devices() -> Result<Vec<NativeAudioDeviceDto>, String> {
    tauri::async_runtime::spawn_blocking(|| {
        let host = cpal::default_host();
        let default_name = host
            .default_output_device()
            .and_then(|d| d.name().ok())
            .unwrap_or_default();

        let devices = host
            .output_devices()
            .map_err(|e| format!("无法列出音频输出设备: {}", e))?;

        let mut result = Vec::new();
        for dev in devices {
            let Ok(name) = dev.name() else {
                continue;
            };
            let (channel_count, sample_rate) = resolve_output_device_channels_and_rate(&dev);
            result.push(NativeAudioDeviceDto {
                is_default: !default_name.is_empty() && name == default_name,
                name,
                channel_count,
                sample_rate,
            });
        }
        Ok(result)
    })
    .await
    .map_err(|e| format!("枚举音频输出设备失败: {}", e))?
}

#[cfg(target_os = "macos")]
mod macos_output_switch {
    use std::ffi::c_void;
    use std::mem;
    use std::ptr;
    use std::sync::atomic::{AtomicU64, Ordering};
    use std::sync::{Mutex, OnceLock};
    use std::time::Duration;
    use tauri::{AppHandle, Emitter};

    #[repr(C)]
    struct AudioObjectPropertyAddress {
        m_selector: u32,
        m_scope: u32,
        m_element: u32,
    }

    #[repr(C)]
    struct AudioBuffer {
        m_number_channels: u32,
        m_data_byte_size: u32,
        m_data: *mut c_void,
    }

    #[repr(C)]
    struct AudioBufferList {
        m_number_buffers: u32,
        m_buffers: [AudioBuffer; 1],
    }

    const K_AUDIO_OBJECT_SYSTEM_OBJECT: u32 = 1;
    const K_AUDIO_OBJECT_PROPERTY_SCOPE_GLOBAL: u32 = 0x676c6f62; // 'glob'
    const K_AUDIO_DEVICE_PROPERTY_SCOPE_OUTPUT: u32 = 0x6f757470; // 'outp'
    const K_AUDIO_OBJECT_PROPERTY_ELEMENT_MAIN: u32 = 0;
    const K_AUDIO_HARDWARE_PROPERTY_DEVICES: u32 = 0x64657623; // 'dev#'
    const K_AUDIO_HARDWARE_PROPERTY_DEFAULT_OUTPUT_DEVICE: u32 = 0x644f7574; // 'dOut'
    const K_AUDIO_HARDWARE_PROPERTY_DEFAULT_SYSTEM_OUTPUT_DEVICE: u32 = 0x734f7574; // 'sOut'
    const K_AUDIO_OBJECT_PROPERTY_NAME: u32 = 0x6c6e616d; // 'lnam'
    const K_AUDIO_DEVICE_PROPERTY_STREAM_CONFIGURATION: u32 = 0x736c6179; // 'slay'
    const K_AUDIO_DEVICE_PROPERTY_NOMINAL_SAMPLE_RATE: u32 = 0x6e737274; // 'nsrt'
    const K_AUDIO_DEVICE_PROPERTY_LATENCY: u32 = 0x6c746e63; // 'ltnc'
    const K_AUDIO_DEVICE_PROPERTY_SAFETY_OFFSET: u32 = 0x73616674; // 'saft'
    const K_AUDIO_DEVICE_PROPERTY_BUFFER_FRAME_SIZE: u32 = 0x6673697a; // 'fsiz'
    const K_AUDIO_DEVICE_PROPERTY_STREAMS: u32 = 0x73746d23; // 'stm#'
    const K_AUDIO_STREAM_PROPERTY_LATENCY: u32 = 0x6c746e63; // 'ltnc'
    const K_AUDIO_DEVICE_PROPERTY_TRANSPORT_TYPE: u32 = 0x7472616e; // 'tran'
    const K_AUDIO_DEVICE_TRANSPORT_TYPE_BLUETOOTH: u32 = 0x626c7565; // 'blue'
    const K_AUDIO_DEVICE_TRANSPORT_TYPE_BLUETOOTH_LE: u32 = 0x626c6561; // 'blea'
    const K_AUDIO_DEVICE_TRANSPORT_TYPE_AIRPLAY: u32 = 0x61697270; // 'airp'
    const K_AUDIO_DEVICE_PROPERTY_DATA_SOURCE: u32 = 0x73737263; // 'ssrc'
    const K_CF_STRING_ENCODING_UTF8: u32 = 0x08000100;

    type AudioObjectPropertyListenerProc = unsafe extern "C" fn(
        in_object_id: u32,
        in_number_addresses: u32,
        in_addresses: *const AudioObjectPropertyAddress,
        in_client_data: *mut c_void,
    ) -> i32;

    static MONITOR_APP: OnceLock<AppHandle> = OnceLock::new();
    static MONITOR_SEQ: AtomicU64 = AtomicU64::new(0);
    static LAST_EMITTED_SIG: Mutex<Option<(u32, u32, u32)>> = Mutex::new(None);
    static WATCHED_DATA_SOURCE_DEV: Mutex<Option<u32>> = Mutex::new(None);

    #[link(name = "CoreAudio", kind = "framework")]
    extern "C" {
        fn AudioObjectGetPropertyDataSize(
            in_object_id: u32,
            in_address: *const AudioObjectPropertyAddress,
            in_qualifier_data_size: u32,
            in_qualifier_data: *const c_void,
            out_data_size: *mut u32,
        ) -> i32;

        fn AudioObjectGetPropertyData(
            in_object_id: u32,
            in_address: *const AudioObjectPropertyAddress,
            in_qualifier_data_size: u32,
            in_qualifier_data: *const c_void,
            io_data_size: *mut u32,
            out_data: *mut c_void,
        ) -> i32;

        fn AudioObjectSetPropertyData(
            in_object_id: u32,
            in_address: *const AudioObjectPropertyAddress,
            in_qualifier_data_size: u32,
            in_qualifier_data: *const c_void,
            in_data_size: u32,
            in_data: *const c_void,
        ) -> i32;

        fn AudioObjectAddPropertyListener(
            in_object_id: u32,
            in_address: *const AudioObjectPropertyAddress,
            in_listener: AudioObjectPropertyListenerProc,
            in_client_data: *mut c_void,
        ) -> i32;

        fn AudioObjectRemovePropertyListener(
            in_object_id: u32,
            in_address: *const AudioObjectPropertyAddress,
            in_listener: AudioObjectPropertyListenerProc,
            in_client_data: *mut c_void,
        ) -> i32;
    }

    #[link(name = "CoreFoundation", kind = "framework")]
    extern "C" {
        fn CFStringGetCString(
            the_string: *const c_void,
            buffer: *mut u8,
            buffer_size: isize,
            encoding: u32,
        ) -> u8;
        fn CFRelease(cf: *const c_void);
    }

    unsafe fn get_device_name(device_id: u32) -> Option<String> {
        let addr = AudioObjectPropertyAddress {
            m_selector: K_AUDIO_OBJECT_PROPERTY_NAME,
            m_scope: K_AUDIO_OBJECT_PROPERTY_SCOPE_GLOBAL,
            m_element: K_AUDIO_OBJECT_PROPERTY_ELEMENT_MAIN,
        };
        let mut cf_str: *const c_void = ptr::null();
        let mut size = mem::size_of::<*const c_void>() as u32;
        let status = AudioObjectGetPropertyData(
            device_id,
            &addr,
            0,
            ptr::null(),
            &mut size,
            (&mut cf_str as *mut *const c_void).cast::<c_void>(),
        );
        if status != 0 || cf_str.is_null() {
            return None;
        }
        let mut buf = [0u8; 512];
        let ok = CFStringGetCString(
            cf_str,
            buf.as_mut_ptr(),
            buf.len() as isize,
            K_CF_STRING_ENCODING_UTF8,
        );
        CFRelease(cf_str);
        if ok == 0 {
            return None;
        }
        let end = buf.iter().position(|&b| b == 0).unwrap_or(buf.len());
        Some(String::from_utf8_lossy(&buf[..end]).to_string())
    }

    unsafe fn has_output_channels(device_id: u32) -> bool {
        let addr = AudioObjectPropertyAddress {
            m_selector: K_AUDIO_DEVICE_PROPERTY_STREAM_CONFIGURATION,
            m_scope: K_AUDIO_DEVICE_PROPERTY_SCOPE_OUTPUT,
            m_element: K_AUDIO_OBJECT_PROPERTY_ELEMENT_MAIN,
        };
        let mut size = 0u32;
        if AudioObjectGetPropertyDataSize(device_id, &addr, 0, ptr::null(), &mut size) != 0
            || size == 0
        {
            return false;
        }
        let mut raw = vec![0u8; size as usize];
        if AudioObjectGetPropertyData(
            device_id,
            &addr,
            0,
            ptr::null(),
            &mut size,
            raw.as_mut_ptr().cast::<c_void>(),
        ) != 0
        {
            return false;
        }
        let list = &*(raw.as_ptr().cast::<AudioBufferList>());
        let count = list.m_number_buffers as usize;
        if count == 0 {
            return false;
        }
        let buffers = std::slice::from_raw_parts(list.m_buffers.as_ptr(), count);
        buffers.iter().any(|b| b.m_number_channels > 0)
    }

    pub fn set_default_output_by_name(target_name: &str) -> Result<(), String> {
        unsafe {
            let addr = AudioObjectPropertyAddress {
                m_selector: K_AUDIO_HARDWARE_PROPERTY_DEVICES,
                m_scope: K_AUDIO_OBJECT_PROPERTY_SCOPE_GLOBAL,
                m_element: K_AUDIO_OBJECT_PROPERTY_ELEMENT_MAIN,
            };
            let mut size = 0u32;
            let status = AudioObjectGetPropertyDataSize(
                K_AUDIO_OBJECT_SYSTEM_OBJECT,
                &addr,
                0,
                ptr::null(),
                &mut size,
            );
            if status != 0 || size == 0 {
                return Err(format!("获取 CoreAudio 设备列表失败 ({})", status));
            }
            let count = size as usize / mem::size_of::<u32>();
            let mut ids = vec![0u32; count];
            let status2 = AudioObjectGetPropertyData(
                K_AUDIO_OBJECT_SYSTEM_OBJECT,
                &addr,
                0,
                ptr::null(),
                &mut size,
                ids.as_mut_ptr().cast::<c_void>(),
            );
            if status2 != 0 {
                return Err(format!("读取 CoreAudio 设备列表失败 ({})", status2));
            }

            let mut matched_id: Option<u32> = None;
            let mut trimmed_match_id: Option<u32> = None;
            let target_trimmed = target_name.trim();
            for id in ids {
                if !has_output_channels(id) {
                    continue;
                }
                if let Some(name) = get_device_name(id) {
                    if name == target_name {
                        matched_id = Some(id);
                        break;
                    }
                    if trimmed_match_id.is_none() && name.trim() == target_trimmed {
                        trimmed_match_id = Some(id);
                    }
                }
            }

            let Some(mut dev_id) = matched_id.or(trimmed_match_id) else {
                return Err(format!("未找到音频输出设备: {}", target_name));
            };

            let set_addr = AudioObjectPropertyAddress {
                m_selector: K_AUDIO_HARDWARE_PROPERTY_DEFAULT_OUTPUT_DEVICE,
                m_scope: K_AUDIO_OBJECT_PROPERTY_SCOPE_GLOBAL,
                m_element: K_AUDIO_OBJECT_PROPERTY_ELEMENT_MAIN,
            };
            let set_status = AudioObjectSetPropertyData(
                K_AUDIO_OBJECT_SYSTEM_OBJECT,
                &set_addr,
                0,
                ptr::null(),
                mem::size_of::<u32>() as u32,
                (&mut dev_id as *mut u32).cast::<c_void>(),
            );
            if set_status != 0 {
                return Err(format!("切换系统默认音频输出设备失败 (OSStatus {})", set_status));
            }

            // 尽力同步系统提示音输出设备，部分虚拟/外置设备不支持时忽略错误
            let sys_addr = AudioObjectPropertyAddress {
                m_selector: K_AUDIO_HARDWARE_PROPERTY_DEFAULT_SYSTEM_OUTPUT_DEVICE,
                m_scope: K_AUDIO_OBJECT_PROPERTY_SCOPE_GLOBAL,
                m_element: K_AUDIO_OBJECT_PROPERTY_ELEMENT_MAIN,
            };
            let _ = AudioObjectSetPropertyData(
                K_AUDIO_OBJECT_SYSTEM_OBJECT,
                &sys_addr,
                0,
                ptr::null(),
                mem::size_of::<u32>() as u32,
                (&mut dev_id as *mut u32).cast::<c_void>(),
            );
            Ok(())
        }
    }

    unsafe fn get_u32_property(object_id: u32, selector: u32, scope: u32) -> Option<u32> {
        let addr = AudioObjectPropertyAddress {
            m_selector: selector,
            m_scope: scope,
            m_element: K_AUDIO_OBJECT_PROPERTY_ELEMENT_MAIN,
        };
        let mut val: u32 = 0;
        let mut size = mem::size_of::<u32>() as u32;
        let status = AudioObjectGetPropertyData(
            object_id,
            &addr,
            0,
            ptr::null(),
            &mut size,
            (&mut val as *mut u32).cast::<c_void>(),
        );
        if status == 0 {
            Some(val)
        } else {
            None
        }
    }

    unsafe fn get_f64_property(object_id: u32, selector: u32, scope: u32) -> Option<f64> {
        let addr = AudioObjectPropertyAddress {
            m_selector: selector,
            m_scope: scope,
            m_element: K_AUDIO_OBJECT_PROPERTY_ELEMENT_MAIN,
        };
        let mut val: f64 = 0.0;
        let mut size = mem::size_of::<f64>() as u32;
        let status = AudioObjectGetPropertyData(
            object_id,
            &addr,
            0,
            ptr::null(),
            &mut size,
            (&mut val as *mut f64).cast::<c_void>(),
        );
        if status == 0 && val.is_finite() {
            Some(val)
        } else {
            None
        }
    }

    pub fn get_default_output_latency() -> Result<super::NativeOutputLatencyDto, String> {
        unsafe {
            let device_id = get_u32_property(
                K_AUDIO_OBJECT_SYSTEM_OBJECT,
                K_AUDIO_HARDWARE_PROPERTY_DEFAULT_OUTPUT_DEVICE,
                K_AUDIO_OBJECT_PROPERTY_SCOPE_GLOBAL,
            )
            .ok_or_else(|| "无法获取默认音频输出设备".to_string())?;

            let sample_rate = get_f64_property(
                device_id,
                K_AUDIO_DEVICE_PROPERTY_NOMINAL_SAMPLE_RATE,
                K_AUDIO_OBJECT_PROPERTY_SCOPE_GLOBAL,
            )
            .filter(|&sr| sr > 0.0)
            .unwrap_or(48000.0);

            let device_frames = get_u32_property(
                device_id,
                K_AUDIO_DEVICE_PROPERTY_LATENCY,
                K_AUDIO_DEVICE_PROPERTY_SCOPE_OUTPUT,
            )
            .unwrap_or(0);
            let safety_frames = get_u32_property(
                device_id,
                K_AUDIO_DEVICE_PROPERTY_SAFETY_OFFSET,
                K_AUDIO_DEVICE_PROPERTY_SCOPE_OUTPUT,
            )
            .unwrap_or(0);
            let buffer_frames = get_u32_property(
                device_id,
                K_AUDIO_DEVICE_PROPERTY_BUFFER_FRAME_SIZE,
                K_AUDIO_DEVICE_PROPERTY_SCOPE_OUTPUT,
            )
            .unwrap_or(0);

            let mut stream_frames: u32 = 0;
            let streams_addr = AudioObjectPropertyAddress {
                m_selector: K_AUDIO_DEVICE_PROPERTY_STREAMS,
                m_scope: K_AUDIO_DEVICE_PROPERTY_SCOPE_OUTPUT,
                m_element: K_AUDIO_OBJECT_PROPERTY_ELEMENT_MAIN,
            };
            let mut streams_size = 0u32;
            if AudioObjectGetPropertyDataSize(
                device_id,
                &streams_addr,
                0,
                ptr::null(),
                &mut streams_size,
            ) == 0
                && streams_size >= mem::size_of::<u32>() as u32
            {
                let count = streams_size as usize / mem::size_of::<u32>();
                let mut stream_ids = vec![0u32; count];
                if AudioObjectGetPropertyData(
                    device_id,
                    &streams_addr,
                    0,
                    ptr::null(),
                    &mut streams_size,
                    stream_ids.as_mut_ptr().cast::<c_void>(),
                ) == 0
                {
                    for sid in stream_ids {
                        if let Some(sl) = get_u32_property(
                            sid,
                            K_AUDIO_STREAM_PROPERTY_LATENCY,
                            K_AUDIO_OBJECT_PROPERTY_SCOPE_GLOBAL,
                        ) {
                            if sl > stream_frames {
                                stream_frames = sl;
                            }
                        }
                    }
                }
            }

            let transport_type = get_u32_property(
                device_id,
                K_AUDIO_DEVICE_PROPERTY_TRANSPORT_TYPE,
                K_AUDIO_OBJECT_PROPERTY_SCOPE_GLOBAL,
            )
            .unwrap_or(0);
            let is_wireless = matches!(
                transport_type,
                K_AUDIO_DEVICE_TRANSPORT_TYPE_BLUETOOTH
                    | K_AUDIO_DEVICE_TRANSPORT_TYPE_BLUETOOTH_LE
                    | K_AUDIO_DEVICE_TRANSPORT_TYPE_AIRPLAY
            );
            let device_name = get_device_name(device_id).unwrap_or_default();

            let total_frames = device_frames as u64
                + safety_frames as u64
                + buffer_frames as u64
                + stream_frames as u64;
            let raw_latency_sec = ((total_frames as f64) / sample_rate).clamp(0.0, 0.8);
            let latency_sec = if is_wireless && raw_latency_sec < 0.08 {
                0.12
            } else {
                raw_latency_sec
            };

            Ok(super::NativeOutputLatencyDto {
                latency_sec,
                sample_rate,
                device_frames,
                safety_frames,
                buffer_frames,
                stream_frames,
                is_wireless,
                device_name,
            })
        }
    }

    unsafe fn rebind_data_source_listener(new_device_id: u32) {
        let mut guard = WATCHED_DATA_SOURCE_DEV.lock().unwrap_or_else(|e| e.into_inner());
        if *guard == Some(new_device_id) {
            return;
        }
        let addr = AudioObjectPropertyAddress {
            m_selector: K_AUDIO_DEVICE_PROPERTY_DATA_SOURCE,
            m_scope: K_AUDIO_DEVICE_PROPERTY_SCOPE_OUTPUT,
            m_element: K_AUDIO_OBJECT_PROPERTY_ELEMENT_MAIN,
        };
        if let Some(old_id) = *guard {
            let _ = AudioObjectRemovePropertyListener(
                old_id,
                &addr,
                on_coreaudio_output_changed,
                ptr::null_mut(),
            );
        }
        let _ = AudioObjectAddPropertyListener(
            new_device_id,
            &addr,
            on_coreaudio_output_changed,
            ptr::null_mut(),
        );
        *guard = Some(new_device_id);
    }

    unsafe extern "C" fn on_coreaudio_output_changed(
        _in_object_id: u32,
        _in_number_addresses: u32,
        _in_addresses: *const AudioObjectPropertyAddress,
        _in_client_data: *mut c_void,
    ) -> i32 {
        let seq = MONITOR_SEQ.fetch_add(1, Ordering::Relaxed) + 1;
        std::thread::spawn(move || {
            std::thread::sleep(Duration::from_millis(150));
            if MONITOR_SEQ.load(Ordering::Relaxed) != seq {
                return;
            }
            let Some(app) = MONITOR_APP.get() else {
                return;
            };
            unsafe {
                let Some(device_id) = get_u32_property(
                    K_AUDIO_OBJECT_SYSTEM_OBJECT,
                    K_AUDIO_HARDWARE_PROPERTY_DEFAULT_OUTPUT_DEVICE,
                    K_AUDIO_OBJECT_PROPERTY_SCOPE_GLOBAL,
                ) else {
                    return;
                };
                rebind_data_source_listener(device_id);
                let data_source = get_u32_property(
                    device_id,
                    K_AUDIO_DEVICE_PROPERTY_DATA_SOURCE,
                    K_AUDIO_DEVICE_PROPERTY_SCOPE_OUTPUT,
                )
                .unwrap_or(0);
                if let Ok(dto) = get_default_output_latency() {
                    let sig = (
                        device_id,
                        data_source,
                        (dto.latency_sec * 1000.0).round() as u32,
                    );
                    let mut last_guard =
                        LAST_EMITTED_SIG.lock().unwrap_or_else(|e| e.into_inner());
                    if *last_guard != Some(sig) {
                        *last_guard = Some(sig);
                        drop(last_guard);
                        let _ = app.emit("native-audio-output-device-changed", &dto);
                    }
                }
            }
        });
        0
    }

    pub fn start_output_device_monitor(app: AppHandle) {
        if MONITOR_APP.set(app).is_err() {
            return;
        }
        unsafe {
            let addr = AudioObjectPropertyAddress {
                m_selector: K_AUDIO_HARDWARE_PROPERTY_DEFAULT_OUTPUT_DEVICE,
                m_scope: K_AUDIO_OBJECT_PROPERTY_SCOPE_GLOBAL,
                m_element: K_AUDIO_OBJECT_PROPERTY_ELEMENT_MAIN,
            };
            let _ = AudioObjectAddPropertyListener(
                K_AUDIO_OBJECT_SYSTEM_OBJECT,
                &addr,
                on_coreaudio_output_changed,
                ptr::null_mut(),
            );
            if let Some(device_id) = get_u32_property(
                K_AUDIO_OBJECT_SYSTEM_OBJECT,
                K_AUDIO_HARDWARE_PROPERTY_DEFAULT_OUTPUT_DEVICE,
                K_AUDIO_OBJECT_PROPERTY_SCOPE_GLOBAL,
            ) {
                rebind_data_source_listener(device_id);
                let data_source = get_u32_property(
                    device_id,
                    K_AUDIO_DEVICE_PROPERTY_DATA_SOURCE,
                    K_AUDIO_DEVICE_PROPERTY_SCOPE_OUTPUT,
                )
                .unwrap_or(0);
                if let Ok(dto) = get_default_output_latency() {
                    let mut last_guard =
                        LAST_EMITTED_SIG.lock().unwrap_or_else(|e| e.into_inner());
                    *last_guard = Some((
                        device_id,
                        data_source,
                        (dto.latency_sec * 1000.0).round() as u32,
                    ));
                }
            }
        }
    }
}

pub fn start_output_device_monitor(app: AppHandle) {
    #[cfg(target_os = "macos")]
    {
        macos_output_switch::start_output_device_monitor(app);
    }
    #[cfg(not(target_os = "macos"))]
    {
        let _ = app;
    }
}

#[tauri::command]
pub async fn native_audio_get_output_latency_sec() -> Result<NativeOutputLatencyDto, String> {
    tauri::async_runtime::spawn_blocking(|| {
        #[cfg(target_os = "macos")]
        {
            macos_output_switch::get_default_output_latency()
        }
        #[cfg(not(target_os = "macos"))]
        {
            Ok(NativeOutputLatencyDto {
                latency_sec: 0.0,
                sample_rate: 48000.0,
                device_frames: 0,
                safety_frames: 0,
                buffer_frames: 0,
                stream_frames: 0,
                is_wireless: false,
                device_name: String::new(),
            })
        }
    })
    .await
    .map_err(|e| format!("查询音频输出延迟失败: {}", e))?
}

#[tauri::command]
pub async fn native_audio_set_default_output_device(device_name: String) -> Result<(), String> {
    let trimmed = device_name.trim().to_string();
    if trimmed.is_empty() {
        return Err("设备名称不能为空".to_string());
    }
    tauri::async_runtime::spawn_blocking(move || {
        #[cfg(target_os = "macos")]
        {
            macos_output_switch::set_default_output_by_name(&trimmed)
        }
        #[cfg(not(target_os = "macos"))]
        {
            let _ = trimmed;
            Err("当前操作系统暂不支持原生切换默认输出设备，请使用系统音频设置".to_string())
        }
    })
    .await
    .map_err(|e| format!("切换音频输出设备失败: {}", e))?
}

struct MultiChannelDownsampler {
    channel_count: usize,
    ratio: f64,
    pos: f64,
    carries: Vec<Vec<f32>>,
    out_bufs: Vec<Vec<i16>>,
    rms_sums: Vec<f64>,
    rms_cnt: usize,
    active_channels: Vec<usize>,
    seq: u64,
    recorded_chunks_100ms: u64,
}

impl MultiChannelDownsampler {
    fn new(in_rate: u32, channel_count: usize, active_channels: Vec<usize>) -> Self {
        let safe_in = (in_rate as f64).max(8000.0);
        let ch_count = channel_count.max(1);
        let mut filtered: Vec<usize> = active_channels
            .into_iter()
            .filter(|&c| c < ch_count)
            .collect();
        if filtered.is_empty() {
            filtered = (0..ch_count).collect();
        }
        Self {
            channel_count: ch_count,
            ratio: safe_in / 16000.0,
            pos: 0.0,
            carries: vec![Vec::new(); ch_count],
            out_bufs: vec![Vec::with_capacity(1600); ch_count],
            rms_sums: vec![0.0; ch_count],
            rms_cnt: 0,
            active_channels: filtered,
            seq: 0,
            recorded_chunks_100ms: 0,
        }
    }

    fn push_interleaved_f32(
        &mut self,
        interleaved: &[f32],
        app: &AppHandle,
        line_tx: Option<&mpsc::SyncSender<String>>,
        paused: &AtomicBool,
    ) {
        let ch_count = self.channel_count;
        let frames = interleaved.len() / ch_count;
        if frames == 0 {
            return;
        }

        for c in 0..ch_count {
            self.carries[c].reserve(frames);
        }
        for frame in interleaved.chunks_exact(ch_count) {
            for c in 0..ch_count {
                self.carries[c].push(frame[c]);
            }
        }

        let total_len = self.carries[0].len();
        let mut cursor = self.pos;
        while cursor + self.ratio <= total_len as f64 {
            let next = cursor + self.ratio;
            let s0 = cursor.floor() as usize;
            let s1 = total_len.min((s0 + 1).max(next.floor() as usize));
            let span = (s1 - s0) as f32;

            for c in 0..ch_count {
                let mut sum = 0.0f32;
                let buf = &self.carries[c];
                for k in s0..s1 {
                    sum += buf[k];
                }
                let v = (sum / span).clamp(-1.0, 1.0);
                self.rms_sums[c] += (v as f64) * (v as f64);
                let pcm = f32_to_i16(v);
                self.out_bufs[c].push(pcm);
            }
            self.rms_cnt += 1;

            if self.out_bufs[0].len() >= 1600 {
                let mut levels = Vec::with_capacity(ch_count);
                let cnt = self.rms_cnt.max(1) as f64;
                for c in 0..ch_count {
                    levels.push((self.rms_sums[c] / cnt).sqrt() as f32);
                    self.rms_sums[c] = 0.0;
                }
                self.rms_cnt = 0;

                if !paused.load(Ordering::Relaxed) {
                    self.recorded_chunks_100ms += 1;
                    let recorded_ms = self.recorded_chunks_100ms * 100;
                    let _ = app.emit(
                        "native-audio-levels",
                        NativeLevelsPayload {
                            levels,
                            recorded_ms,
                        },
                    );

                    if let Some(tx) = line_tx {
                        let mut ch_json = Vec::with_capacity(self.active_channels.len());
                        for &c in &self.active_channels {
                            let samples = &self.out_bufs[c];
                            let mut bytes = Vec::with_capacity(samples.len() * 2);
                            for &s in samples {
                                bytes.extend_from_slice(&s.to_le_bytes());
                            }
                            let b64 = BASE64.encode(&bytes);
                            ch_json.push(serde_json::json!({
                                "channelIndex": c,
                                "pcm": b64,
                            }));
                        }
                        let seq = self.seq;
                        self.seq += 1;
                        let cmd = serde_json::json!({
                            "type": "audio_multitrack",
                            "seq": seq,
                            "channels": ch_json,
                        });
                        if let Ok(line) = serde_json::to_string(&cmd) {
                            let _ = tx.try_send(line);
                        }
                    }
                }

                for c in 0..ch_count {
                    self.out_bufs[c].clear();
                }
            }

            cursor = next;
        }

        let consumed = cursor.floor() as usize;
        self.pos = cursor - (consumed as f64);
        if consumed > 0 {
            for c in 0..ch_count {
                self.carries[c].drain(..consumed);
            }
        }
    }
}

fn spawn_async_sender_thread(
    session_id: Option<String>,
    stopping: Arc<AtomicBool>,
) -> Option<mpsc::SyncSender<String>> {
    let sid = session_id.filter(|s| !s.trim().is_empty())?;
    let (tx, rx) = mpsc::sync_channel::<String>(128);
    let _ = thread::Builder::new()
        .name("native-audio-sender".to_string())
        .spawn(move || {
            for line in rx {
                if stopping.load(Ordering::Relaxed) {
                    break;
                }
                let _ = crate::live_session::send_lines_sync(&sid, &line);
            }
        });
    Some(tx)
}

fn build_f32_input_stream<F>(
    dev: &cpal::Device,
    config: &StreamConfig,
    sample_format: SampleFormat,
    mut on_data: F,
) -> Result<cpal::Stream, String>
where
    F: FnMut(&[f32]) + Send + 'static,
{
    let err_fn = |err| {
        eprintln!("[native_audio] stream error: {}", err);
    };
    let res = match sample_format {
        SampleFormat::F32 => dev.build_input_stream(config, move |data: &[f32], _| on_data(data), err_fn, None),
        SampleFormat::I16 => dev.build_input_stream(
            config,
            move |data: &[i16], _| {
                let floats: Vec<f32> = data.iter().map(|&s| (s as f32) / 32768.0).collect();
                on_data(&floats);
            },
            err_fn,
            None,
        ),
        SampleFormat::U16 => dev.build_input_stream(
            config,
            move |data: &[u16], _| {
                let floats: Vec<f32> = data.iter().map(|&s| ((s as f32) - 32768.0) / 32768.0).collect();
                on_data(&floats);
            },
            err_fn,
            None,
        ),
        SampleFormat::I32 => dev.build_input_stream(
            config,
            move |data: &[i32], _| {
                let floats: Vec<f32> = data.iter().map(|&s| (s as f32) / 2147483648.0).collect();
                on_data(&floats);
            },
            err_fn,
            None,
        ),
        SampleFormat::F64 => dev.build_input_stream(
            config,
            move |data: &[f64], _| {
                let floats: Vec<f32> = data.iter().map(|&s| s as f32).collect();
                on_data(&floats);
            },
            err_fn,
            None,
        ),
        other => return Err(format!("不支持的音频采样格式: {:?}", other)),
    };
    res.map_err(|e| format!("创建 CoreAudio 输入流失败: {}", e))
}

pub fn stop_all() {
    let prev = {
        let Ok(mut guard) = capture_lock().lock() else {
            return;
        };
        guard.take()
    };
    if let Some(mut st) = prev {
        st.stopping.store(true, Ordering::Relaxed);
        let _ = st.stop_tx.send(());
        if let Some(jh) = st.join_handle.take() {
            let _ = jh.join();
        }
    }
}

#[tauri::command]
pub async fn native_audio_start_capture(
    app: AppHandle,
    device_name: String,
    active_channels: Vec<usize>,
    session_id: Option<String>,
    track_recordings: Option<Vec<NativeTrackRecordingSpec>>,
    audio_format: Option<String>,
) -> Result<NativeCaptureInfo, String> {
    tauri::async_runtime::spawn_blocking(move || {
        native_audio_start_capture_sync(
            app,
            device_name,
            active_channels,
            session_id,
            track_recordings,
            audio_format,
        )
    })
    .await
    .map_err(|e| format!("启动音频采集失败: {}", e))?
}

fn native_audio_start_capture_sync(
    app: AppHandle,
    device_name: String,
    active_channels: Vec<usize>,
    session_id: Option<String>,
    track_recordings: Option<Vec<NativeTrackRecordingSpec>>,
    audio_format: Option<String>,
) -> Result<NativeCaptureInfo, String> {
    stop_all();

    let norm_format = normalize_audio_format(audio_format.as_deref()).to_string();
    let (ready_tx, ready_rx) = mpsc::channel::<Result<NativeCaptureInfo, String>>();
    let (stop_tx, stop_rx) = mpsc::channel::<()>();
    let paused = Arc::new(AtomicBool::new(false));
    let paused_bg = Arc::clone(&paused);
    let stopping = Arc::new(AtomicBool::new(false));
    let stopping_bg = Arc::clone(&stopping);

    let jh = thread::Builder::new()
        .name("native-audio-capture".to_string())
        .spawn(move || {
            let host = cpal::default_host();
            let (dev, actual_name) = match find_input_device(&host, &device_name) {
                Ok(v) => v,
                Err(e) => {
                    let _ = ready_tx.send(Err(e));
                    return;
                }
            };

            let (max_ch, default_rate, sample_format) = match resolve_device_best_config(&dev, false) {
                Ok(v) => v,
                Err(e) => {
                    let _ = ready_tx.send(Err(e));
                    return;
                }
            };
            let config = StreamConfig {
                channels: max_ch as u16,
                sample_rate: cpal::SampleRate(default_rate),
                buffer_size: cpal::BufferSize::Default,
            };

            let rec_specs: Vec<NativeTrackRecordingSpec> = track_recordings
                .unwrap_or_default()
                .into_iter()
                .filter(|s| s.channel_index < max_ch && !s.file_path.trim().is_empty())
                .collect();
            let rec_channels: Vec<usize> = rec_specs.iter().map(|s| s.channel_index).collect();

            let (wav_tx, wav_jh, track_files) =
                match spawn_audio_writer_thread(rec_specs, default_rate, &norm_format) {
                    Ok(v) => v,
                    Err(e) => {
                        let _ = ready_tx.send(Err(e));
                        return;
                    }
                };

            let processor = Arc::new(Mutex::new(MultiChannelDownsampler::new(
                default_rate,
                max_ch,
                active_channels,
            )));
            let line_tx = spawn_async_sender_thread(session_id, Arc::clone(&stopping_bg));

            let proc_c = Arc::clone(&processor);
            let app_c = app.clone();
            let cb_sinks = Arc::new(Mutex::new(Some((wav_tx.clone(), line_tx.clone()))));
            let cb_sinks_c = Arc::clone(&cb_sinks);
            let paused_c = Arc::clone(&paused_bg);
            let stopping_c = Arc::clone(&stopping_bg);
            let stream = match build_f32_input_stream(&dev, &config, sample_format, move |data| {
                if stopping_c.load(Ordering::Relaxed) {
                    return;
                }
                let Ok(sinks_guard) = cb_sinks_c.try_lock() else {
                    return;
                };
                let Some((wtx_opt, tx_opt)) = sinks_guard.as_ref() else {
                    return;
                };
                if !paused_c.load(Ordering::Relaxed) {
                    if let Some(wtx) = wtx_opt.as_ref() {
                        let frames = data.len() / max_ch;
                        if frames > 0 {
                            let mut batch = Vec::with_capacity(rec_channels.len());
                            for &c in &rec_channels {
                                let mut buf = Vec::with_capacity(frames);
                                for frame in data.chunks_exact(max_ch) {
                                    buf.push(f32_to_i16(frame[c]));
                                }
                                batch.push((c, buf));
                            }
                            let _ = wtx.try_send(AudioWriterCmd::Batch(batch));
                        }
                    }
                }
                if let Ok(mut p) = proc_c.lock() {
                    p.push_interleaved_f32(data, &app_c, tx_opt.as_ref(), &paused_c);
                }
            }) {
                Ok(s) => s,
                Err(e) => {
                    if let Ok(mut g) = cb_sinks.lock() {
                        *g = None;
                    }
                    finish_audio_writer(wav_tx, wav_jh);
                    let _ = ready_tx.send(Err(e));
                    return;
                }
            };

            if let Err(e) = stream.play() {
                let _ = stream.pause();
                if let Ok(mut g) = cb_sinks.lock() {
                    *g = None;
                }
                drop(stream);
                finish_audio_writer(wav_tx, wav_jh);
                let _ = ready_tx.send(Err(format!("启动 CoreAudio 采集失败: {}", e)));
                return;
            }

            let _ = ready_tx.send(Ok(NativeCaptureInfo {
                device_name: actual_name,
                channel_count: max_ch,
                sample_rate: default_rate,
                track_files,
            }));

            let _ = stop_rx.recv();
            stopping_bg.store(true, Ordering::Relaxed);
            // Explicitly pause CoreAudio AudioUnit & clear callback senders because cpal 0.15's
            // macOS disconnect listener holds a cyclic Arc<Mutex<StreamInner>> leak.
            let _ = stream.pause();
            if let Ok(mut g) = cb_sinks.lock() {
                *g = None;
            }
            drop(stream);
            finish_audio_writer(wav_tx, wav_jh);
            // Detach line_tx without blocking on sender thread so CoreAudio stop never stalls on Python stdin
            drop(line_tx);
        })
        .map_err(|e| format!("创建采集线程失败: {}", e))?;

    let info = ready_rx
        .recv()
        .map_err(|_| "原生音频采集线程意外退出".to_string())??;

    if let Ok(mut guard) = capture_lock().lock() {
        *guard = Some(ActiveCaptureState {
            stop_tx,
            paused,
            stopping,
            join_handle: Some(jh),
        });
    }

    Ok(info)
}

struct MonoDeviceResampler {
    ch_count: usize,
    ratio: f64,
    pos: f64,
    carry: Vec<f32>,
}

impl MonoDeviceResampler {
    fn new(in_rate: u32, target_rate: u32, ch_count: usize) -> Self {
        Self {
            ch_count: ch_count.max(1),
            ratio: (in_rate as f64).max(8000.0) / (target_rate as f64).max(8000.0),
            pos: 0.0,
            carry: Vec::new(),
        }
    }

    fn push_interleaved_to_vec(&mut self, interleaved: &[f32]) -> Vec<i16> {
        let frames = interleaved.len() / self.ch_count;
        if frames == 0 {
            return Vec::new();
        }
        self.carry.reserve(frames);
        for frame in interleaved.chunks_exact(self.ch_count) {
            self.carry.push(frame[0]);
        }
        let total = self.carry.len();
        let mut cursor = self.pos;
        let mut out = Vec::new();
        while cursor + self.ratio <= total as f64 {
            let next = cursor + self.ratio;
            let s0 = cursor.floor() as usize;
            let s1 = total.min((s0 + 1).max(next.floor() as usize));
            let mut sum = 0.0f32;
            for k in s0..s1 {
                sum += self.carry[k];
            }
            let v = (sum / (s1 - s0) as f32).clamp(-1.0, 1.0);
            out.push(f32_to_i16(v));
            cursor = next;
        }
        let consumed = cursor.floor() as usize;
        self.pos = cursor - (consumed as f64);
        if consumed > 0 {
            self.carry.drain(..consumed);
        }
        out
    }

    fn push_interleaved(&mut self, interleaved: &[f32], queue: &Arc<Mutex<VecDeque<i16>>>) {
        let out = self.push_interleaved_to_vec(interleaved);
        if !out.is_empty() {
            if let Ok(mut q) = queue.lock() {
                q.extend(out);
                // Keep at most 2 seconds of 48kHz audio (96000 samples)
                if q.len() > 96_000 {
                    let excess = q.len() - 48_000;
                    q.drain(..excess);
                }
            }
        }
    }
}

/// 3:1 decimation from 48kHz PCM16 to 16kHz PCM16 for ASR streaming.
fn decimate_48k_to_16k(samples_48k: &[i16]) -> Vec<i16> {
    let out_len = samples_48k.len() / 3;
    let mut out = Vec::with_capacity(out_len);
    for chunk in samples_48k.chunks_exact(3) {
        let avg = ((chunk[0] as i32) + (chunk[1] as i32) + (chunk[2] as i32)) / 3;
        out.push(avg.clamp(-32768, 32767) as i16);
    }
    out
}

#[tauri::command]
pub async fn native_audio_start_multi_device_capture(
    app: AppHandle,
    device_names: Vec<String>,
    session_id: Option<String>,
    track_recordings: Option<Vec<NativeTrackRecordingSpec>>,
    audio_format: Option<String>,
) -> Result<NativeCaptureInfo, String> {
    tauri::async_runtime::spawn_blocking(move || {
        native_audio_start_multi_device_capture_sync(
            app,
            device_names,
            session_id,
            track_recordings,
            audio_format,
        )
    })
    .await
    .map_err(|e| format!("启动多麦采集失败: {}", e))?
}

fn native_audio_start_multi_device_capture_sync(
    app: AppHandle,
    device_names: Vec<String>,
    session_id: Option<String>,
    track_recordings: Option<Vec<NativeTrackRecordingSpec>>,
    audio_format: Option<String>,
) -> Result<NativeCaptureInfo, String> {
    stop_all();
    if device_names.is_empty() {
        return Err("请至少选择一个音频输入设备".to_string());
    }

    let norm_format = normalize_audio_format(audio_format.as_deref()).to_string();
    let target_wav_rate: u32 = 48_000;
    let dev_count = device_names.len();
    let (ready_tx, ready_rx) = mpsc::channel::<Result<NativeCaptureInfo, String>>();
    let (stop_tx, stop_rx) = mpsc::channel::<()>();
    let paused = Arc::new(AtomicBool::new(false));
    let paused_bg = Arc::clone(&paused);
    let stopping = Arc::new(AtomicBool::new(false));
    let stopping_bg = Arc::clone(&stopping);

    let jh = thread::Builder::new()
        .name("native-multi-device-capture".to_string())
        .spawn(move || {
            let host = cpal::default_host();
            let queues: Vec<Arc<Mutex<VecDeque<i16>>>> = (0..dev_count)
                .map(|_| Arc::new(Mutex::new(VecDeque::with_capacity(24_000))))
                .collect();

            let rec_specs: Vec<NativeTrackRecordingSpec> = track_recordings
                .unwrap_or_default()
                .into_iter()
                .filter(|s| s.channel_index < dev_count && !s.file_path.trim().is_empty())
                .collect();
            let rec_channel_set: Vec<usize> = rec_specs.iter().map(|s| s.channel_index).collect();

            let (wav_tx, wav_jh, track_files) =
                match spawn_audio_writer_thread(rec_specs, target_wav_rate, &norm_format) {
                    Ok(v) => v,
                    Err(e) => {
                        let _ = ready_tx.send(Err(e));
                        return;
                    }
                };

            let mut dev_stop_txs: Vec<mpsc::Sender<()>> = Vec::with_capacity(dev_count);
            let mut dev_jhs: Vec<JoinHandle<()>> = Vec::with_capacity(dev_count);
            let mut actual_names: Vec<String> = Vec::with_capacity(dev_count);

            for (idx, dname) in device_names.iter().enumerate() {
                let (d_ready_tx, d_ready_rx) = mpsc::channel::<Result<String, String>>();
                let (d_stop_tx, d_stop_rx) = mpsc::channel::<()>();
                let q_c = Arc::clone(&queues[idx]);
                let name_c = dname.clone();
                let d_stopping = Arc::clone(&stopping_bg);
                let h = thread::Builder::new()
                    .name(format!("native-mic-{}", idx))
                    .spawn(move || {
                        let host_local = cpal::default_host();
                        let (dev, actual) = match find_input_device(&host_local, &name_c) {
                            Ok(v) => v,
                            Err(e) => {
                                let _ = d_ready_tx.send(Err(e));
                                return;
                            }
                        };
                        let (ch, rate, fmt) = match resolve_device_best_config(&dev, true) {
                            Ok(v) => v,
                            Err(e) => {
                                let _ = d_ready_tx.send(Err(e));
                                return;
                            }
                        };
                        let cfg = StreamConfig {
                            channels: ch as u16,
                            sample_rate: cpal::SampleRate(rate),
                            buffer_size: cpal::BufferSize::Default,
                        };
                        let mut ds = MonoDeviceResampler::new(rate, target_wav_rate, ch);
                        let stream = match build_f32_input_stream(&dev, &cfg, fmt, move |data| {
                            if d_stopping.load(Ordering::Relaxed) {
                                return;
                            }
                            ds.push_interleaved(data, &q_c);
                        }) {
                            Ok(s) => s,
                            Err(e) => {
                                let _ = d_ready_tx.send(Err(e));
                                return;
                            }
                        };
                        if let Err(e) = stream.play() {
                            let _ = d_ready_tx.send(Err(format!("启动设备 {} 失败: {}", actual, e)));
                            return;
                        }
                        let _ = d_ready_tx.send(Ok(actual));
                        let _ = d_stop_rx.recv();
                        let _ = stream.pause();
                        drop(stream);
                    })
                    .map_err(|e| format!("创建设备采集线程失败: {}", e));

                match h {
                    Ok(handle) => {
                        match d_ready_rx.recv() {
                            Ok(Ok(act)) => {
                                actual_names.push(act);
                                dev_stop_txs.push(d_stop_tx);
                                dev_jhs.push(handle);
                            }
                            Ok(Err(e)) => {
                                for tx in dev_stop_txs {
                                    let _ = tx.send(());
                                }
                                let _ = handle.join();
                                for j in dev_jhs {
                                    let _ = j.join();
                                }
                                finish_audio_writer(wav_tx, wav_jh);
                                let _ = ready_tx.send(Err(e));
                                return;
                            }
                            Err(_) => {
                                for tx in dev_stop_txs {
                                    let _ = tx.send(());
                                }
                                for j in dev_jhs {
                                    let _ = j.join();
                                }
                                finish_audio_writer(wav_tx, wav_jh);
                                let _ = ready_tx.send(Err("设备采集线程初始化失败".to_string()));
                                return;
                            }
                        }
                    }
                    Err(e) => {
                        for tx in dev_stop_txs {
                            let _ = tx.send(());
                        }
                        for j in dev_jhs {
                            let _ = j.join();
                        }
                        finish_audio_writer(wav_tx, wav_jh);
                        let _ = ready_tx.send(Err(e));
                        return;
                    }
                }
            }
            drop(host);

            let line_tx = spawn_async_sender_thread(session_id, Arc::clone(&stopping_bg));
            let _ = ready_tx.send(Ok(NativeCaptureInfo {
                device_name: actual_names.join(" + "),
                channel_count: dev_count,
                sample_rate: target_wav_rate,
                track_files,
            }));

            let mut seq: u64 = 0;
            let mut recorded_chunks_100ms: u64 = 0;
            loop {
                if stopping_bg.load(Ordering::Relaxed) || stop_rx.try_recv().is_ok() {
                    break;
                }
                let ref_ready = queues[0].lock().map(|q| q.len() >= 4800).unwrap_or(false);
                if !ref_ready {
                    thread::sleep(Duration::from_millis(12));
                    continue;
                }

                let mut frames_48k: Vec<Vec<i16>> = Vec::with_capacity(dev_count);
                let mut frames_16k: Vec<Vec<i16>> = Vec::with_capacity(dev_count);
                let mut levels: Vec<f32> = Vec::with_capacity(dev_count);

                for q_arc in &queues {
                    let mut chunk = Vec::with_capacity(4800);
                    if let Ok(mut q) = q_arc.lock() {
                        // Clock-drift compensation: if a secondary device drifts >120ms (5760 samples @ 48kHz) ahead, trim oldest tail
                        if q.len() > 5760 {
                            let drop_n = q.len() - 5760;
                            q.drain(..drop_n);
                        }
                        let take_n = q.len().min(4800);
                        for _ in 0..take_n {
                            if let Some(s) = q.pop_front() {
                                chunk.push(s);
                            }
                        }
                    }
                    let last_s = *chunk.last().unwrap_or(&0);
                    while chunk.len() < 4800 {
                        chunk.push(last_s);
                    }
                    let mut sum_sq = 0.0f64;
                    for &s in &chunk {
                        let f = (s as f64) / 32768.0;
                        sum_sq += f * f;
                    }
                    levels.push((sum_sq / 4800.0).sqrt() as f32);
                    frames_16k.push(decimate_48k_to_16k(&chunk));
                    frames_48k.push(chunk);
                }

                if !paused_bg.load(Ordering::Relaxed) && !stopping_bg.load(Ordering::Relaxed) {
                    recorded_chunks_100ms += 1;
                    let recorded_ms = recorded_chunks_100ms * 100;
                    let _ = app.emit(
                        "native-audio-levels",
                        NativeLevelsPayload {
                            levels,
                            recorded_ms,
                        },
                    );

                    if let Some(wtx) = wav_tx.as_ref() {
                        let mut batch = Vec::with_capacity(rec_channel_set.len());
                        for &c in &rec_channel_set {
                            if let Some(ch_buf) = frames_48k.get(c) {
                                batch.push((c, ch_buf.clone()));
                            }
                        }
                        if !batch.is_empty() {
                            let _ = wtx.try_send(AudioWriterCmd::Batch(batch));
                        }
                    }

                    if let Some(tx) = &line_tx {
                        let mut ch_json = Vec::with_capacity(dev_count);
                        for (c, samples) in frames_16k.iter().enumerate() {
                            let mut bytes = Vec::with_capacity(samples.len() * 2);
                            for &s in samples {
                                bytes.extend_from_slice(&s.to_le_bytes());
                            }
                            ch_json.push(serde_json::json!({
                                "channelIndex": c,
                                "pcm": BASE64.encode(&bytes),
                            }));
                        }
                        let cmd = serde_json::json!({
                            "type": "audio_multitrack",
                            "seq": seq,
                            "channels": ch_json,
                        });
                        seq += 1;
                        if let Ok(line) = serde_json::to_string(&cmd) {
                            let _ = tx.try_send(line);
                        }
                    }
                }
            }

            stopping_bg.store(true, Ordering::Relaxed);
            for tx in dev_stop_txs {
                let _ = tx.send(());
            }
            for j in dev_jhs {
                let _ = j.join();
            }
            finish_audio_writer(wav_tx, wav_jh);
            drop(line_tx);
        })
        .map_err(|e| format!("创建多麦采集线程失败: {}", e))?;

    let info = ready_rx
        .recv()
        .map_err(|_| "多麦采集线程意外退出".to_string())??;

    if let Ok(mut guard) = capture_lock().lock() {
        *guard = Some(ActiveCaptureState {
            stop_tx,
            paused,
            stopping,
            join_handle: Some(jh),
        });
    }

    Ok(info)
}

#[tauri::command]
pub fn native_audio_pause_capture() {
    if let Ok(guard) = capture_lock().lock() {
        if let Some(st) = guard.as_ref() {
            st.paused.store(true, Ordering::Relaxed);
        }
    }
}

#[tauri::command]
pub fn native_audio_resume_capture() {
    if let Ok(guard) = capture_lock().lock() {
        if let Some(st) = guard.as_ref() {
            st.paused.store(false, Ordering::Relaxed);
        }
    }
}

#[tauri::command]
pub async fn native_audio_stop_capture() -> Result<(), String> {
    tauri::async_runtime::spawn_blocking(|| {
        stop_all();
    })
    .await
    .map_err(|e| format!("停止音频采集失败: {}", e))?;
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::audio_dsp::probe_duration_ms;
    use crate::live_mix_stream::PcmWavHeader;

    #[test]
    fn track_wav_sink_writes_valid_48k_mono_wav() {
        let tmp_dir = std::env::temp_dir().join(format!(
            "tapwave_native_wav_test_{}",
            std::process::id()
        ));
        let wav_path = tmp_dir.join("tracks").join("01_test_mic.wav");
        let path_str = wav_path.to_string_lossy().to_string();

        let mut sink = TrackAudioSink::open(0, &path_str, 48_000, "wav").expect("open sink");
        let samples: Vec<i16> = (0..48_000)
            .map(|i| ((i as f32 * 0.05).sin() * 12000.0) as i16)
            .collect();
        sink.write_i16_slice(&samples);
        sink.close_input();
        sink.finish(Instant::now() + Duration::from_secs(5));

        let hdr = PcmWavHeader::probe(&path_str).expect("probe wav header");
        assert_eq!(hdr.sample_rate, 48_000);
        assert_eq!(hdr.channels, 1);
        assert_eq!(hdr.bits_per_sample, 16);
        assert_eq!(hdr.total_frames, 48_000);

        let reader = hound::WavReader::open(&path_str).expect("read with hound");
        assert_eq!(reader.len(), 48_000);

        let _ = fs::remove_dir_all(&tmp_dir);
    }

    #[test]
    fn track_audio_sink_writes_valid_48k_mono_m4a_and_mp3() {
        let ffmpeg_bin = crate::audio_dsp::find_ffmpeg_bin();
        if Command::new(&ffmpeg_bin)
            .arg("-version")
            .stdout(Stdio::null())
            .stderr(Stdio::null())
            .status()
            .is_err()
        {
            return;
        }

        let tmp_dir = std::env::temp_dir().join(format!(
            "tapwave_native_compressed_test_{}",
            std::process::id()
        ));
        let _ = fs::remove_dir_all(&tmp_dir);
        let samples: Vec<i16> = (0..48_000)
            .map(|i| ((i as f32 * 0.05).sin() * 12000.0) as i16)
            .collect();
        let raw_wav_size = 44 + samples.len() * 2;

        for fmt in ["m4a", "mp3"] {
            let target = tmp_dir.join("tracks").join(format!("01_test_mic.{}", fmt));
            let target_str = target.to_string_lossy().to_string();
            let mut sink =
                TrackAudioSink::open(0, &target_str, 48_000, fmt).expect("open compressed sink");
            assert_eq!(sink.format, fmt);
            sink.write_i16_slice(&samples);
            sink.close_input();
            let out_path = sink.file_path.clone();
            sink.finish(Instant::now() + Duration::from_secs(10));

            let meta = fs::metadata(&out_path).expect("compressed file metadata");
            assert!(meta.len() > 512, "{} file too small", fmt);
            assert!(
                (meta.len() as usize) < raw_wav_size / 3,
                "{} file ({}) should be much smaller than wav ({})",
                fmt,
                meta.len(),
                raw_wav_size
            );
            if let Some(dur_ms) = probe_duration_ms(&out_path) {
                assert!(
                    (dur_ms - 1000).abs() <= 250,
                    "{} duration {}ms unexpected",
                    fmt,
                    dur_ms
                );
            }
        }

        let _ = fs::remove_dir_all(&tmp_dir);
    }

    #[test]
    fn track_audio_sink_handles_zero_bytes_cleanly() {
        let tmp_dir = std::env::temp_dir().join(format!(
            "tapwave_native_zero_test_{}",
            std::process::id()
        ));
        let _ = fs::remove_dir_all(&tmp_dir);
        let target = tmp_dir.join("tracks").join("empty.m4a");
        let target_str = target.to_string_lossy().to_string();

        let mut sink = TrackAudioSink::open(0, &target_str, 48_000, "m4a").expect("open sink");
        let out_path = sink.file_path.clone();
        sink.close_input();
        sink.finish(Instant::now() + Duration::from_secs(10));

        assert!(Path::new(&out_path).exists());
        assert!(fs::metadata(&out_path).map(|m| m.len() > 0).unwrap_or(false));
        let _ = fs::remove_dir_all(&tmp_dir);
    }

    #[test]
    fn audio_writer_finalizes_m4a_even_when_cloned_sender_is_leaked() {
        let ffmpeg_bin = crate::audio_dsp::find_ffmpeg_bin();
        if Command::new(&ffmpeg_bin)
            .arg("-version")
            .stdout(Stdio::null())
            .stderr(Stdio::null())
            .status()
            .is_err()
        {
            return;
        }

        let tmp_dir = std::env::temp_dir().join(format!(
            "tapwave_native_leaked_sender_{}",
            std::process::id()
        ));
        let _ = fs::remove_dir_all(&tmp_dir);
        let target = tmp_dir.join("tracks").join("01_leaked.m4a");
        let spec = NativeTrackRecordingSpec {
            channel_index: 0,
            file_path: target.to_string_lossy().to_string(),
        };

        let (tx_opt, jh_opt, infos) =
            spawn_audio_writer_thread(vec![spec], 48_000, "m4a").expect("spawn writer");
        let tx = tx_opt.expect("writer tx");
        // Simulate cpal 0.15 macOS cyclic Arc leak retaining a cloned SyncSender forever
        let leaked = tx.clone();
        std::mem::forget(leaked);

        let samples: Vec<i16> = (0..48_000)
            .map(|i| ((i as f32 * 0.05).sin() * 12000.0) as i16)
            .collect();
        tx.send(AudioWriterCmd::Batch(vec![(0, samples)]))
            .expect("send batch");

        finish_audio_writer(Some(tx), jh_opt);

        let out_path = &infos[0].file_path;
        let dur_ms = probe_duration_ms(out_path).expect("m4a should have valid moov duration");
        assert!((dur_ms - 1000).abs() <= 250, "unexpected duration: {}ms", dur_ms);

        let _ = fs::remove_dir_all(&tmp_dir);
    }

    #[test]
    fn mono_resampler_and_3to1_decimation_preserve_length() {
        let mut r48 = MonoDeviceResampler::new(48_000, 48_000, 1);
        let in_48k = vec![0.25f32; 4800];
        let out_48k = r48.push_interleaved_to_vec(&in_48k);
        assert_eq!(out_48k.len(), 4800);
        let out_16k = decimate_48k_to_16k(&out_48k);
        assert_eq!(out_16k.len(), 1600);

        let mut r44 = MonoDeviceResampler::new(44_100, 48_000, 2);
        let in_44k = vec![0.1f32; 4410 * 2]; // 100ms stereo 44.1kHz
        let res = r44.push_interleaved_to_vec(&in_44k);
        assert!((res.len() as i32 - 4800).abs() <= 2);
    }
}
