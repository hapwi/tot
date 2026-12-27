//! Desktop microphone authorization, capture, resampling and level metering for dictation and
//! audio recording.

use cpal::traits::{DeviceTrait, HostTrait};
use cpal::{FromSample, SampleFormat, SizedSample};

#[cfg(target_os = "macos")]
const MAC_MIC_ACCESS: &str =
    "Allow microphone access for Tot in System Settings › Privacy & Security › Microphone, then try again.";

/// Core Audio can play a stream of silence when macOS has not granted recording access.
#[cfg(target_os = "macos")]
pub(crate) fn authorize_microphone(cancelled: impl Fn() -> bool) -> Result<bool, String> {
    use objc2::{class, msg_send, rc::Retained, runtime::{AnyObject, Bool}};
    use objc2_foundation::NSString;
    use std::{sync::mpsc::channel, time::Duration};

    #[link(name = "AVFoundation", kind = "framework")]
    unsafe extern "C" {
        static AVMediaTypeAudio: *const NSString;
    }
    objc2::rc::autoreleasepool(|_| {
        let audio = unsafe { &*AVMediaTypeAudio };
        let status: isize = unsafe { msg_send![class!(AVCaptureDevice), authorizationStatusForMediaType: audio] };
        match status {
            3 => return Ok(true), // AVAuthorizationStatusAuthorized
            0 => {} // AVAuthorizationStatusNotDetermined
            _ => return Err(MAC_MIC_ACCESS.into()),
        }

        // A bare development binary may not have a bundle usage string. Calling the
        // permission API without one raises an Obj-C exception, so report it in the UI.
        let bundle: Retained<AnyObject> = unsafe { msg_send![class!(NSBundle), mainBundle] };
        let usage: Option<Retained<AnyObject>> = unsafe {
            msg_send![&*bundle, objectForInfoDictionaryKey: &*NSString::from_str("NSMicrophoneUsageDescription")]
        };
        if usage.is_none() {
            return Err("This build cannot request microphone access. Open the packaged Tot app.".into());
        }
        let (send, reply) = channel();
        let completion = block2::RcBlock::new(move |granted: Bool| {
            let _ = send.send(granted.as_bool());
        });
        let _: () = unsafe {
            msg_send![class!(AVCaptureDevice), requestAccessForMediaType: audio, completionHandler: &*completion]
        };
        loop {
            if cancelled() {
                return Ok(false);
            }
            match reply.recv_timeout(Duration::from_millis(100)) {
                Ok(true) => return Ok(true),
                Ok(false) | Err(std::sync::mpsc::RecvTimeoutError::Disconnected) => return Err(MAC_MIC_ACCESS.into()),
                Err(std::sync::mpsc::RecvTimeoutError::Timeout) => {}
            }
        }
    })
}

pub(crate) fn microphone_error(error: cpal::Error) -> String {
    match error.kind() {
        #[cfg(target_os = "macos")]
        cpal::ErrorKind::PermissionDenied => MAC_MIC_ACCESS.into(),
        #[cfg(not(target_os = "macos"))]
        cpal::ErrorKind::PermissionDenied =>
            "Tot isn’t allowed to use the microphone. Check your system’s audio permissions, then try again.".into(),
        cpal::ErrorKind::DeviceBusy => "Another app is using the microphone. Close it, then try again.".into(),
        _ => "Tot couldn’t open the microphone. Check your audio input, then try again.".into(),
    }
}

fn stream_config(device: &cpal::SupportedStreamConfig, host: cpal::HostId) -> cpal::StreamConfig {
    let buffer_size = match host {
        // The server default can queue seconds of silence ahead of the first audio frames.
        #[cfg(target_os = "linux")]
        cpal::HostId::PulseAudio => cpal::BufferSize::Fixed((device.sample_rate() / 50).max(1)),
        _ => cpal::BufferSize::Default,
    };
    cpal::StreamConfig { buffer_size, ..device.config() }
}

pub(crate) fn open_microphone<F>(
    system: &cpal::Host,
    capture: impl FnOnce(u32) -> F,
    failed: impl FnMut(cpal::Error) + Send + 'static,
) -> Result<cpal::Stream, String>
where
    F: FnMut(&mut [f32]) + Send + 'static,
{
    let device = system.default_input_device().ok_or("No microphone is available.")?;
    let supported = device.default_input_config().map_err(microphone_error)?;
    let config = stream_config(&supported, system.id());
    let channels = supported.channels().max(1) as usize;
    let capture = capture(supported.sample_rate());
    match supported.sample_format() {
        SampleFormat::F32 => build_input::<f32>(&device, config, channels, capture, failed),
        SampleFormat::U8 => build_input::<u8>(&device, config, channels, capture, failed),
        SampleFormat::I16 => build_input::<i16>(&device, config, channels, capture, failed),
        SampleFormat::I24 => build_input::<cpal::I24>(&device, config, channels, capture, failed),
        SampleFormat::U16 => build_input::<u16>(&device, config, channels, capture, failed),
        SampleFormat::I32 => build_input::<i32>(&device, config, channels, capture, failed),
        _ => Err("This microphone’s audio format isn’t supported.".into()),
    }
}

fn build_input<T>(
    device: &cpal::Device,
    config: cpal::StreamConfig,
    channels: usize,
    mut capture: impl FnMut(&mut [f32]) + Send + 'static,
    failed: impl FnMut(cpal::Error) + Send + 'static,
) -> Result<cpal::Stream, String>
where
    T: SizedSample + Send + 'static,
    f32: FromSample<T>,
{
    let mut mono = Vec::new();
    device
        .build_input_stream::<T, _, _>(
            config,
            move |data: &[T], _| {
                mono.clear();
                mono.extend(data.chunks(channels).map(|frame| {
                    frame.iter().map(|s| f32::from_sample_(*s)).sum::<f32>() / frame.len() as f32
                }));
                capture(&mut mono);
            },
            failed,
            None,
        )
        .map_err(microphone_error)
}

pub(crate) fn peak_level(peak: f32) -> u8 {
    ((peak - 0.008).max(0.).sqrt() * 165.).min(100.) as u8
}

/// Streaming linear-interpolation resampler for mono audio.
pub(crate) struct Resampler {
    step: f64,
    pos: f64,
    last: f32,
}

impl Resampler {
    pub(crate) fn new(from: u32, to: u32) -> Self {
        Self {
            step: from.max(1) as f64 / to.max(1) as f64,
            pos: 0.0,
            last: 0.0,
        }
    }

    pub(crate) fn process(&mut self, input: &[f32], out: &mut Vec<f32>) {
        let n = input.len();
        if n == 0 {
            return;
        }
        let at = |i: isize| if i < 0 { self.last } else { input[i as usize] };
        while self.pos < (n - 1) as f64 {
            let i = self.pos.floor() as isize;
            let (a, b) = (at(i), at(i + 1));
            out.push(a + (b - a) * (self.pos - i as f64) as f32);
            self.pos += self.step;
        }
        self.pos -= n as f64;
        self.last = input[n - 1];
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[cfg(target_os = "linux")]
    #[test]
    fn pulse_microphone_uses_short_device_buffers() {
        let device = cpal::SupportedStreamConfig::new(
            2,
            48_000,
            cpal::SupportedBufferSize::Unknown,
            SampleFormat::I24,
        );
        assert_eq!(
            stream_config(&device, cpal::HostId::PulseAudio).buffer_size,
            cpal::BufferSize::Fixed(960)
        );
        assert_eq!(
            stream_config(&device, cpal::HostId::Alsa).buffer_size,
            cpal::BufferSize::Default
        );
    }

    #[test]
    fn resampler_keeps_duration_across_chunks() {
        let mut down = Resampler::new(48_000, 16_000);
        let mut out = Vec::new();
        for _ in 0..100 {
            down.process(&[0.5; 480], &mut out);
        }
        assert!((out.len() as i64 - 16_000).abs() <= 2, "{}", out.len());
        assert!(out.iter().skip(1).all(|v| (v - 0.5).abs() < 1e-6));

        let mut up = Resampler::new(16_000, 44_100);
        let mut out = Vec::new();
        for _ in 0..50 {
            up.process(&[0.25; 320], &mut out);
        }
        assert!((out.len() as i64 - 44_100).abs() <= 2, "{}", out.len());
    }

    #[test]
    fn peak_level_ignores_noise_floor_and_responds_to_speech() {
        assert_eq!(peak_level(0.0), 0);
        assert_eq!(peak_level(0.005), 0);
        let soft = peak_level(0.02);
        let normal = peak_level(0.08);
        assert!(soft >= 15 && normal > soft, "soft={soft}, normal={normal}");
        assert_eq!(peak_level(0.8), 100);
    }
}
