//! Mux the browser's already compressed frames as a silent QuickTime movie.
//! Use capture timestamps (including pauses) and a sample description for
//! each viewport size. No encoder, screen recorder or external player required.
use std::io::{self, Write};

pub(super) const LIMIT_MS: u32 = 300_000;
pub(super) const LIMIT_BYTES: usize = 50 * 1024 * 1024;
const MAX_SAMPLES: usize = 2400;
const MAX_FORMATS: usize = 32;
// At most 28 bytes per sample across stts/stsc/stsz/stco, plus 86 per format.
const INDEX_RESERVE: usize = 96 * 1024;

#[derive(Default)]
pub(super) struct Movie {
    formats: Vec<Format>,
    frames: Vec<Frame>,
    bytes: usize,
    pub truncated: bool,
}

#[derive(PartialEq)]
struct Format {
    codec: [u8; 4],
    width: u16,
    height: u16,
}

struct Frame {
    at: u32,
    format: u32,
    bytes: Vec<u8>,
}

impl Format {
    fn read(bytes: &[u8]) -> Option<Self> {
        if bytes.starts_with(b"\x89PNG\r\n\x1a\n") && bytes.get(12..16)? == b"IHDR" {
            let width = u32::from_be_bytes(bytes.get(16..20)?.try_into().ok()?);
            let height = u32::from_be_bytes(bytes.get(20..24)?.try_into().ok()?);
            return Self::new(*b"png ", width, height);
        }
        #[cfg(all(feature = "chromium", any(target_os = "linux", target_os = "macos")))]
        if bytes.starts_with(&[0xff, 0xd8]) && bytes.ends_with(&[0xff, 0xd9]) {
            let (width, height) = browse_core::image::jpeg_size(bytes)?;
            return Self::new(*b"jpeg", width, height);
        }
        None
    }

    fn new(codec: [u8; 4], width: u32, height: u32) -> Option<Self> {
        ((1..=16384).contains(&width) && (1..=16384).contains(&height)).then_some(Self {
            codec,
            width: width as u16,
            height: height as u16,
        })
    }
}

impl Movie {
    pub fn len(&self) -> usize {
        self.frames.len()
    }

    pub fn push(&mut self, at: u32, bytes: Vec<u8>) -> bool {
        if self.truncated || at >= LIMIT_MS {
            return false;
        }
        if self.frames.last().is_some_and(|f| f.bytes == bytes) {
            return true;
        }
        let Some(format) = Format::read(&bytes) else { return false };
        let index = self.formats.iter().position(|f| *f == format).unwrap_or(self.formats.len());
        if self.frames.len() == MAX_SAMPLES
            || index == MAX_FORMATS
            || self.bytes + bytes.len() > LIMIT_BYTES - INDEX_RESERVE
        {
            self.truncated = true;
            return false;
        }
        if index == self.formats.len() {
            self.formats.push(format);
        }
        let at = self.frames.last().map_or(0, |f| at.max(f.at + 1));
        if at >= LIMIT_MS {
            return false;
        }
        self.bytes += bytes.len();
        self.frames.push(Frame { at, format: index as u32 + 1, bytes });
        true
    }

    pub fn write(&self, output: &mut impl Write, elapsed: u32) -> io::Result<(u32, usize)> {
        let Some(last) = self.frames.last() else {
            return Err(io::ErrorKind::UnexpectedEof.into());
        };
        let duration = elapsed.clamp(last.at + 1, LIMIT_MS);
        let mut header = Boxes::default();
        header.atom(b"ftyp", |b| b.0.extend(b"qt  \0\0\0\0qt  "));
        header.words(&[self.bytes as u32 + 8]);
        header.0.extend(b"mdat");
        let mut index = Boxes::default();
        index.atom(b"moov", |b| {
            b.atom(b"mvhd", |b| {
                b.words(&[0, 0, 0, 1000, duration, 0x10000, 0x01000000, 0, 0]);
                b.matrix();
                b.words(&[0, 0, 0, 0, 0, 0, 2]);
            });
            b.atom(b"trak", |b| {
                b.atom(b"tkhd", |b| {
                    b.words(&[7, 0, 0, 1, 0, duration, 0, 0, 0, 0]);
                    b.matrix();
                    let f = &self.formats[0];
                    b.words(&[u32::from(f.width) << 16, u32::from(f.height) << 16]);
                });
                b.atom(b"mdia", |b| {
                    b.atom(b"mdhd", |b| b.words(&[0, 0, 0, 1000, duration, 0]));
                    b.atom(b"hdlr", |b| {
                        b.words(&[0]);
                        b.0.extend(b"mhlrvide");
                        b.words(&[0, 0, 0]);
                        b.0.extend(b"\x03Tot");
                    });
                    b.atom(b"minf", |b| {
                        b.atom(b"vmhd", |b| b.words(&[1, 0, 0]));
                        b.atom(b"dinf", |b| {
                            b.atom(b"dref", |b| {
                                b.words(&[0, 1]);
                                b.atom(b"url ", |b| b.words(&[1]));
                            })
                        });
                        b.atom(b"stbl", |b| self.sample_table(b, header.0.len() as u32, duration));
                    });
                });
            });
        });
        let size = header.0.len() + self.bytes + index.0.len();
        if size > LIMIT_BYTES {
            return Err(io::ErrorKind::InvalidData.into());
        }
        output.write_all(&header.0)?;
        for frame in &self.frames {
            output.write_all(&frame.bytes)?;
        }
        output.write_all(&index.0)?;
        output.flush()?;
        Ok((duration, size))
    }

    fn sample_table(&self, b: &mut Boxes, mut offset: u32, duration: u32) {
        let count = self.frames.len() as u32;
        b.atom(b"stsd", |b| {
            b.words(&[0, self.formats.len() as u32]);
            for f in &self.formats {
                b.atom(&f.codec, |b| {
                    b.words(&[
                        0,
                        1,
                        0,
                        0,
                        0,
                        0,
                        u32::from(f.width) << 16 | u32::from(f.height),
                        72 << 16,
                        72 << 16,
                        0,
                    ]);
                    b.0.extend(1u16.to_be_bytes());
                    b.0.extend([0; 32]);
                    b.words(&[0x0018ffff]);
                });
            }
        });
        b.atom(b"stts", |b| {
            b.words(&[0, count]);
            for (i, f) in self.frames.iter().enumerate() {
                b.words(&[1, self.frames.get(i + 1).map_or(duration, |next| next.at) - f.at]);
            }
        });
        b.atom(b"stsc", |b| {
            b.words(&[0, count]);
            for (i, f) in self.frames.iter().enumerate() {
                b.words(&[i as u32 + 1, 1, f.format]);
            }
        });
        b.atom(b"stsz", |b| {
            b.words(&[0, 0, count]);
            for f in &self.frames {
                b.words(&[f.bytes.len() as u32]);
            }
        });
        b.atom(b"stco", |b| {
            b.words(&[0, count]);
            for f in &self.frames {
                b.words(&[offset]);
                offset += f.bytes.len() as u32;
            }
        });
    }
}

#[derive(Default)]
struct Boxes(Vec<u8>);

impl Boxes {
    fn atom(&mut self, tag: &[u8; 4], contents: impl FnOnce(&mut Self)) {
        let start = self.0.len();
        self.words(&[0]);
        self.0.extend(tag);
        contents(self);
        let size = (self.0.len() - start) as u32;
        self.0[start..start + 4].copy_from_slice(&size.to_be_bytes());
    }

    fn words(&mut self, words: &[u32]) {
        for w in words {
            self.0.extend(w.to_be_bytes());
        }
    }

    fn matrix(&mut self) {
        self.words(&[0x10000, 0, 0, 0, 0x10000, 0, 0, 0, 0x40000000]);
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    // Only the dimensions are read. Real encoded frames are covered by the
    // Chromium recording fixture and don't need a codec in this unit test.
    fn header(width: u32, height: u32) -> Vec<u8> {
        let mut bytes = b"\x89PNG\r\n\x1a\n\0\0\0\rIHDR".to_vec();
        bytes.extend(width.to_be_bytes());
        bytes.extend(height.to_be_bytes());
        bytes
    }

    #[test]
    fn tab_movie_keeps_idle_time_and_separate_viewport_descriptions() {
        let mut movie = Movie::default();
        let mut bytes = Vec::new();
        assert!(!movie.push(0, Vec::new()));
        assert!(!movie.push(1, header(0, 10)));
        assert!(movie.write(&mut bytes, 1).is_err());
        assert!(movie.push(0, header(390, 844)));
        assert!(movie.push(300, header(390, 844)));
        assert!(movie.push(600, header(844, 390)));
        assert!(movie.push(900, header(390, 844)));
        assert_eq!(movie.len(), 3);
        assert_eq!(movie.formats.len(), 2);
        let (duration, size) = movie.write(&mut bytes, 1200).unwrap();
        assert_eq!(duration, 1200);
        assert_eq!(size, bytes.len());
        assert_eq!(bytes.windows(4).filter(|tag| *tag == b"png ").count(), 2);
        assert_eq!(movie.frames[1].at, 600);
        assert_eq!(movie.frames[2].format, 1);
    }

    #[test]
    fn tab_movie_reserves_room_for_index_and_enforces_duration_cap() {
        let mut movie = Movie::default();
        assert!(movie.push(0, header(640, 480)));
        assert!(!movie.push(LIMIT_MS, header(800, 600)));
        assert_eq!(movie.write(&mut Vec::new(), u32::MAX).unwrap().0, LIMIT_MS);
        movie.bytes = LIMIT_BYTES - INDEX_RESERVE - 1;
        assert!(!movie.push(1, header(480, 640)));
        assert!(movie.truncated);
        assert_eq!(movie.len(), 1);
    }
}
